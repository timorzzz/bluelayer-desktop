# Two independent hosted VMs: no driver reproduces the loss, a test driver checks recovery.
# Driver.exe wraps only the old uninstaller and writes the restore intent before beta.12 runs.
param([string]$Driver = '')
$Variant = $env:VARIANT
$case = $env:UPGRADE
if ($Variant -notin @('x64','x64_fixed_webview2') -or $case -notin @('original','migrated','disabled','purge','removed')) { throw 'Unexpected test inputs' }
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or $env:BLUELAYER_TUN_TEST_RUNNER -cne 'github-hosted' -or
    $env:GITHUB_REPOSITORY -cne 'timorzzz/bluelayer-desktop' -or $env:GITHUB_REF -cne 'refs/heads/development/windows-legacy-upgrade-check') {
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
    $manifest = Get-Content -LiteralPath "$env:GITHUB_WORKSPACE\docs\SHA256SUMS-$version.txt"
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

function Assert-ServiceRunning([string]$imagePath) {
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
        $svc = Get-DesktopService
        if ($svc -and $svc.State -eq 'Running') {
            $image = $svc.PathName.Trim('"')
            if ($image.StartsWith('\\?\')) { $image = $image.Substring(4) }
            if ($image -ne $imagePath -or $svc.StartMode -ne 'Auto') {
                throw "Unexpected service image or start type: $image $($svc.StartMode)"
            }
            Write-Host "PASS registered running service image=$image pid=$($svc.ProcessId)"
            return
        }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'Service did not start'
}

function Assert-ServiceAbsent([string]$phase) {
    # sc.exe returns the native SCM error; a lookup error other than 1060 is not absence.
    $query = Start-Process -FilePath "$env:SystemRoot\System32\sc.exe" -ArgumentList "query $serviceName" -NoNewWindow -PassThru -Wait
    if ($query.ExitCode -ne 1060 -or (Get-DesktopService) -or (Test-Path -LiteralPath $serviceKey)) {
        throw "$phase expected SCM 1060, got $($query.ExitCode)"
    }
    Write-Host "PASS $phase SCM=1060 service absent"
}

function Assert-ProfileRetained {
    if ((Get-Content -LiteralPath $sentinel -Raw) -ne $nonce) { throw 'Old user profile was removed' }
    if (Test-Path -LiteralPath "$profileDir\service-bin") { throw 'Unexpected legacy service-bin migration evidence' }
    Write-Host 'PASS profile retained, no legacy service-bin'
}

function Get-RestorePreference {
    [Microsoft.Win32.Registry]::GetValue('HKEY_LOCAL_MACHINE\SOFTWARE\uk.bluelayer.client\Installer', 'RestoreService', $null)
}

if ($Driver) {
    if (![IO.Path]::IsPathFullyQualified($Driver) -or !(Test-Path -LiteralPath $Driver -PathType Leaf)) {
        throw 'Supply the absolute path to the compiled NSIS test driver'
    }
    $file = Get-Item -LiteralPath $Driver
    if ($file.Extension -ne '.exe' -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid test driver' }
}
if (Get-DesktopService) { throw 'Unexpected existing service' }
foreach ($path in @($root, $common, $profileDir, $serviceKey, $preference, $uninstallKey)) {
    if (Test-Path -LiteralPath $path) { throw "Refusing to change existing installation or profile $path" }
}

$old = Get-VerifiedSetup '1.0.7-beta.10'
$new = Get-VerifiedSetup '1.0.7-beta.12'
Invoke-CheckedProgram $old '/S'
Assert-InstalledClient '1.0.7-beta.10'
New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
$sentinel = "$profileDir\legacy-upgrade-test.txt"
$nonce = [Guid]::NewGuid().ToString()
Set-Content -LiteralPath $sentinel -Value $nonce -NoNewline -Encoding Ascii

# Deliberately model a registered legacy service without the pair in the current profile.
# Use the verified installation's bundled helper directly, not the usual app staging code.
Invoke-CheckedProgram "$root\resources\$enable"
Assert-ServiceRunning "$root\resources\$daemon"
Assert-ProfileRetained
if ($null -ne (Get-RestorePreference)) { throw 'Legacy precondition requires no restore marker' }

if ($case -eq 'disabled') { Set-Service $serviceName -StartupType Disabled }
# Only the driver arm wraps the old uninstaller.
if ($Driver) {
    Invoke-CheckedProgram $Driver
} else {
    Invoke-CheckedProgram "$root\uninstall.exe" '/S'
}

# NSIS may complete the uninstall in a temporary child process.
$deadline = [DateTime]::UtcNow.AddSeconds(45)
while ((Test-Path -LiteralPath "$root\bluelayer.exe") -or (Test-Path -LiteralPath $uninstallKey) -or
       (Test-Path -LiteralPath $serviceKey)) {
    if ([DateTime]::UtcNow -ge $deadline) { throw 'The old uninstaller did not remove the client and service' }
    Start-Sleep -Milliseconds 250
}
Assert-ServiceAbsent 'after original uninstaller'
if ($case -eq 'purge') {
    if (Test-Path -LiteralPath $profileDir) { throw 'Test profile was not removed' }
} else { Assert-ProfileRetained }
$intent = Get-RestorePreference
Write-Host "Before beta.12 installation: RestoreService=[$intent]"
if ($Driver -and $intent -ne [int]($case -eq 'migrated')) { throw 'The NSIS driver failed to preserve the old service selection' }
if (!$Driver -and $null -ne $intent) { throw 'Unexpected migration marker on the unmodified path' }

Invoke-CheckedProgram $new '/S'
Assert-InstalledClient '1.0.7-beta.12'
if ($case -ne 'purge') { Assert-ProfileRetained }
$restored = Get-RestorePreference
if ($case -eq 'migrated') {
    Assert-ServiceRunning "$serviceDir\$daemon"
    if ($restored -ne 1) { throw 'Expected RestoreService=1' }
    Write-Host 'PASS preserved legacy service selection restored by beta.12'
} else {
    Assert-ServiceAbsent 'after original beta.12 setup'
    if ($restored -ne 0) { throw 'Expected RestoreService=0' }
    Write-Host "PASS case=$case SCM=1060 RestoreService=0"
}
