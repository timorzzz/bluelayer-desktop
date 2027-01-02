# Each case runs in a new, disposable hosted VM. Never install on a developer machine.
param(
    [Parameter(Mandatory)][ValidateSet('9','10','11')][int]$Beta,
    [Parameter(Mandatory)][ValidateSet('x64','x64_fixed_webview2')][string]$Variant,
    [Parameter(Mandatory)][ValidateSet('enabled','removed','never')][string]$Scenario
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or $env:BLUELAYER_TUN_TEST_RUNNER -cne 'github-hosted' -or
    $env:GITHUB_REPOSITORY -cne 'timorzzz/bluelayer-desktop' -or $env:GITHUB_REF -cne 'refs/heads/development/windows-overinstall-check') {
    throw 'Only run on an isolated GitHub-hosted Windows upgrade test VM'
}
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (![Environment]::Is64BitProcess -or !$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'An elevated 64-bit PowerShell process is required'
}

$root = Join-Path $env:ProgramFiles 'Bluelayer'
$common = Join-Path $env:CommonProgramFiles 'Bluelayer'
$serviceDir = "$common\DesktopService"
$serviceName = 'bluelayer_mihomo_service'
$daemon = 'bluelayer-mihomo-service.exe'
$enable = 'bluelayer-mihomo-service-install.exe'
$disable = 'bluelayer-mihomo-service-uninstall.exe'
$serviceKey = "HKLM:\SYSTEM\CurrentControlSet\Services\$serviceName"
$preference = 'HKLM:\SOFTWARE\uk.bluelayer.client\Installer'
$uninstallKey = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Bluelayer'
$profileDir = Join-Path $env:APPDATA 'uk.bluelayer.client'

function Get-DesktopService {
    Get-CimInstance -ClassName Win32_Service -Filter "Name='$serviceName'"
}

function Get-VerifiedSetup([string]$version) {
    $file = "Bluelayer_${version}_${Variant}-setup.exe"
    $manifest = Get-Content -LiteralPath "$PSScriptRoot\..\..\docs\SHA256SUMS-$version.txt"
    $entries = @($manifest | Where-Object { $_.EndsWith("  $file", [StringComparison]::Ordinal) })
    if ($entries.Count -ne 1 -or $entries[0] -cnotmatch '^[a-f0-9]{64}  \S+$') { throw "Invalid checksum entry for $file" }
    $destination = Join-Path $env:RUNNER_TEMP $file
    $url = "https://github.com/timorzzz/bluelayer-desktop/releases/download/v$version/$file"
    curl.exe --fail --silent --show-error --location --proto '=https' --retry 3 --max-time 160 --output $destination $url
    if ($LASTEXITCODE -ne 0) { throw "Failed to download $file" }
    $digest = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash
    if ($digest -ne $entries[0].Substring(0,64)) { throw "Checksum mismatch for $file" }
    Write-Host "PASS $file SHA256=$digest"
    return $destination
}

function Invoke-CheckedProgram([string]$path, [string]$options = '') {
    $parameters = @{ FilePath = $path; Wait = $true; PassThru = $true }
    if ($options) { $parameters.ArgumentList = $options }
    $process = Start-Process @parameters
    if ($process.ExitCode -ne 0) { throw "$path $options failed with exit code $($process.ExitCode)" }
}

function Assert-InstalledClient([string]$version) {
    $actual = (Get-Item -LiteralPath "$root\bluelayer.exe").VersionInfo.ProductVersion
    $location = Get-ItemPropertyValue -LiteralPath $uninstallKey -Name InstallLocation
    if ($actual -ne $version -or $location.Trim('"') -ne $root) { throw "Unexpected installation $actual at $location" }
    $fixed = Test-Path -LiteralPath "$root\Microsoft.WebView2.FixedVersionRuntime.133.0.3065.92.x64\msedgewebview2.exe"
    if ($fixed -ne ($Variant -eq 'x64_fixed_webview2')) { throw "Wrong WebView2 variant for $version" }
    Write-Host "PASS version=$actual location=$root variant=$Variant"
    if ($version -in @('1.0.7-beta.9','1.0.7-beta.10')) { return }
    foreach ($file in @($enable, $disable, $daemon)) {
        $source = Get-FileHash -LiteralPath "$root\resources\$file" -Algorithm SHA256
        $target = Get-FileHash -LiteralPath "$serviceDir\$file" -Algorithm SHA256
        if ($source.Hash -ne $target.Hash) { throw "Unexpected service payload for $file" }
    }
}

function Assert-ServiceState([string]$phase, [bool]$expected) {
    $service = Get-DesktopService
    $value = Get-ItemPropertyValue -LiteralPath $preference -Name RestoreService
    $registered = Test-Path -LiteralPath $serviceKey
    Write-Host "$phase scenario=$Scenario SCM=$([bool]$service) registered=$registered RestoreService=$value"
    if ([bool]$service -ne $expected -or $registered -ne $expected -or $value -ne [int]$expected) {
        throw "Unexpected registration or preference during $phase"
    }
    if ($expected) {
        if ($service.State -ne 'Running' -or $service.StartMode -ne 'Auto' -or $service.PathName.Trim('"') -ne "$serviceDir\$daemon") {
            throw "Unexpected service image or state during $phase"
        }
        Write-Host "PASS $phase service running pid=$($service.ProcessId) automatic startup"
    }
}

if (Get-DesktopService) { throw 'Unexpected existing service' }
foreach ($path in @($root, $common, $profileDir, $serviceKey, $preference, $uninstallKey)) {
    if (Test-Path -LiteralPath $path) { throw "Refusing to change existing installation or profile $path" }
}
function Set-LegacyFixture {
    # Reproduce the original client's prepare_windows_service_binaries in a clean test profile.
    $legacy = "$profileDir\service-bin"
    if ((Get-DesktopService) -or (Test-Path -LiteralPath $legacy)) { throw 'Unexpected pre-existing legacy service' }
    if ($Scenario -eq 'never') { return }
    if ($Scenario -ne 'enabled') { throw 'Legacy clients did not have an explicit opt-out marker' }
    New-Item -Path $legacy -ItemType Directory -Force | Out-Null
    foreach ($file in @($daemon, $enable)) {
        $src = "$root\resources\$file"
        Copy-Item -LiteralPath $src -Destination "$legacy\$file"
        if ((Get-FileHash -LiteralPath $src).Hash -ne (Get-FileHash -LiteralPath "$legacy\$file").Hash) {
            throw "Incorrect staged legacy file $file"
        }
    }
    Invoke-CheckedProgram "$legacy\$enable"
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
        $service = Get-DesktopService
        if ($service -and $service.State -eq 'Running') {
            $image = $service.PathName.Trim('"')
            if ($image.StartsWith('\\?\')) { $image = $image.Substring(4) }
            if ($image -ne "$legacy\$daemon") { throw "Wrong legacy service path $image" }
            Write-Host "PASS legacy service running pid=$($service.ProcessId) image=$image"
            return
        }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'Legacy service did not start'
}

$previous = "1.0.7-beta.$Beta"
$old = Get-VerifiedSetup $previous
$new = Get-VerifiedSetup '1.0.7-beta.12'
Invoke-CheckedProgram $old '/S'
Assert-InstalledClient $previous
if ($Beta -lt 11) {
    Set-LegacyFixture
} else {
    Assert-ServiceState 'fresh beta.11' $false
    if ($Scenario -ne 'never') {
        Invoke-CheckedProgram "$serviceDir\$enable"
        Assert-ServiceState 'manual enable' $true
    }
    if ($Scenario -eq 'removed') {
        Invoke-CheckedProgram "$serviceDir\$disable"
        Assert-ServiceState 'manual removal' $false
    }
}

# Do not uninstall or alter the prepared service state before /UPDATE.
New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
$sentinel = "$profileDir\overinstall-test.txt"
$nonce = [Guid]::NewGuid().ToString()
Set-Content -LiteralPath $sentinel -Value $nonce -NoNewline -Encoding Ascii
Invoke-CheckedProgram $new '/S /UPDATE'
Assert-InstalledClient '1.0.7-beta.12'
Assert-ServiceState 'beta.12 in-place upgrade' ($Scenario -eq 'enabled')
if ((Get-Content -LiteralPath $sentinel -Raw) -ne $nonce) { throw 'Upgrade removed existing user data' }
Write-Host "PASS in-place upgrade variant=$Variant scenario=$Scenario profile retained"
