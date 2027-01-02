# Run only on a disposable GitHub-hosted Windows VM. The workflow verifies and
# extracts the original release, then builds the three new service executables.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or $env:BLUELAYER_TUN_TEST_RUNNER -cne 'github-hosted') {
    throw 'A disposable GitHub-hosted Windows runner is required'
}
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (![Environment]::Is64BitProcess -or !$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run in an elevated 64-bit PowerShell process'
}

$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$original = (Resolve-Path -LiteralPath "$repo\original").Path
$build = "$repo\target\debug"
$name = 'bluelayer_mihomo_service'
$binary = 'bluelayer-mihomo-service.exe'
$installer = 'bluelayer-mihomo-service-install.exe'
$uninstaller = 'bluelayer-mihomo-service-uninstall.exe'
$machineRoot = Join-Path ([Environment]::GetFolderPath('CommonProgramFiles')) 'Bluelayer'
$target = "$machineRoot\DesktopService"
$userRoot = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'uk.bluelayer.client'
$legacy = "$userRoot\service-bin"
$registryRoot = 'HKLM:\SOFTWARE\uk.bluelayer.client'
$markerKey = "$registryRoot\Installer"

function Get-RecoveryService {
    Get-CimInstance -ClassName Win32_Service -Filter "Name='$name'"
}

function Get-RecoveryImage($service) {
    $path = $service.PathName.Trim('"')
    if ($path.StartsWith('\\?\')) { return $path.Substring(4) }
    return $path
}

function Assert-RecoveryService([string]$phase, [string]$image = '') {
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
        $service = Get-RecoveryService
        if (!$image -and !$service -and !(Test-Path -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Services\$name")) {
            Write-Host "PASS $phase (no registered service)"
            return
        }
        if ($image -and $service -and $service.State -eq 'Running' -and (Get-RecoveryImage $service) -eq $image) {
            Write-Host "PASS $phase (running from expected path)"
            return
        }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Unexpected service state or executable path during $phase"
}

function Get-RecoveryMarker {
    [Microsoft.Win32.Registry]::GetValue('HKEY_LOCAL_MACHINE\SOFTWARE\uk.bluelayer.client\Installer', 'RestoreService', $null)
}

function Reset-RecoveryMarker {
    # Simulate a separate machine predating this marker. Never remove the user's settings.
    if ($null -ne (Get-RecoveryMarker)) {
        Remove-ItemProperty -LiteralPath $markerKey -Name 'RestoreService'
    }
}

function Invoke-RecoveryHelper([string]$path, [string]$option = '') {
    $parameters = @{ FilePath = $path; Wait = $true; PassThru = $true; NoNewWindow = $true }
    if ($option) { $parameters.ArgumentList = $option }
    $process = Start-Process @parameters
    if ($process.ExitCode -ne 0) {
        throw "Service helper $(Split-Path -Leaf $path) $option failed with exit code $($process.ExitCode)"
    }
}

function Invoke-DesktopServiceUpgrade {
    # Reproduce NSIS file order. An active service can still lock the old binary.
    foreach ($file in @($installer, $uninstaller)) {
        Copy-Item -LiteralPath "$build\$file" -Destination "$target\$file" -Force
    }
    Invoke-RecoveryHelper "$target\$installer" '--prepare'
    Copy-Item -LiteralPath "$build\$binary" -Destination "$target\$binary" -Force
    Invoke-RecoveryHelper "$target\$installer" '--restore'
}

function Copy-LegacyServicePair {
    foreach ($file in @($binary, $installer)) {
        Copy-Item -LiteralPath "$original\resources\$file" -Destination "$legacy\$file" -Force
    }
}

if (Get-RecoveryService) { throw 'The runner already has a Bluelayer service' }
foreach ($path in @($machineRoot, $userRoot, $registryRoot, "HKLM:\SYSTEM\CurrentControlSet\Services\$name")) {
    if (Test-Path -LiteralPath $path) { throw 'Bluelayer files or registry state already exist on this runner' }
}
foreach ($file in @("$build\$binary", "$build\$installer", "$build\$uninstaller",
        "$original\resources\$binary", "$original\resources\$installer",
        "$original\bluelayer-mihomo.exe", "$original\bluelayer-mihomo-alpha.exe")) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing test input: $file" }
}

$previousRegistration = $env:BLUELAYER_EXPECT_REGISTRATION
$previousRoot = $env:BLUELAYER_INSTALLED_ROOT
Push-Location -LiteralPath $repo
try {
    New-Item -ItemType Directory -Path $target | Out-Null
    Invoke-DesktopServiceUpgrade
    Assert-RecoveryService 'fresh install'

    New-Item -ItemType Directory -Path $legacy | Out-Null
    Reset-RecoveryMarker
    foreach ($file in @($binary, $installer)) {
        Set-Content -LiteralPath "$legacy\$file" -Value 'Untrusted test fixture' -Encoding Ascii
    }
    Invoke-DesktopServiceUpgrade
    Assert-RecoveryService 'untrusted legacy files'

    Reset-RecoveryMarker
    Copy-LegacyServicePair
    Invoke-DesktopServiceUpgrade
    Assert-RecoveryService 'verified legacy files without a marker' "$target\$binary"
    $env:BLUELAYER_INSTALLED_ROOT = $original
    cargo test --locked -p clash_verge_service_ipc --features client --test windows_tun -- --nocapture
    if ($LASTEXITCODE -ne 0) { throw 'TUN verification via the registered service failed' }

    Invoke-RecoveryHelper "$target\$uninstaller" '--preserve'
    Assert-RecoveryService 'uninstall keeping data'
    if ((Get-RecoveryMarker) -ne 1) { throw 'RestoreService was not preserved' }
    # This restore must depend on the marker alone.
    if (Test-Path -LiteralPath $legacy) { Remove-Item -LiteralPath $legacy -Recurse -Force }
    Invoke-DesktopServiceUpgrade
    Assert-RecoveryService 'restore from marker' "$target\$binary"
    Invoke-DesktopServiceUpgrade
    Assert-RecoveryService 'repeat in-place upgrade' "$target\$binary"

    Invoke-RecoveryHelper "$target\$uninstaller"
    Assert-RecoveryService 'reset before old service registration'
    Reset-RecoveryMarker
    New-Item -ItemType Directory -Path $legacy | Out-Null
    Copy-LegacyServicePair
    Invoke-RecoveryHelper "$legacy\$installer"
    Assert-RecoveryService 'old service registration' "$legacy\$binary"
    Invoke-DesktopServiceUpgrade
    Assert-RecoveryService 'repair old service path' "$target\$binary"

    # Settings must keep offering removal even when the service has no IPC endpoint.
    Stop-Service -Name $name
    $env:BLUELAYER_EXPECT_REGISTRATION = 'true'
    cargo test --locked -p clash_verge_service_ipc --features client --test windows_tun -- settings_service_registration --exact
    if ($LASTEXITCODE -ne 0) { throw 'Stopped service was not detected by Settings' }
    Invoke-RecoveryHelper "$target\$uninstaller"
    Assert-RecoveryService 'explicit service removal'
    $env:BLUELAYER_EXPECT_REGISTRATION = 'false'
    cargo test --locked -p clash_verge_service_ipc --features client --test windows_tun -- settings_service_registration --exact
    if ($LASTEXITCODE -ne 0) { throw 'Removed service still detected by Settings' }
    if ((Get-RecoveryMarker) -ne 0) { throw 'Explicit removal did not record an opt-out' }
    Invoke-DesktopServiceUpgrade
    Assert-RecoveryService 'explicit opt-out despite verified old files'
    Invoke-RecoveryHelper "$target\$installer"
    Assert-RecoveryService 'manual enable' "$target\$binary"
    Invoke-RecoveryHelper "$target\$uninstaller" '--purge'
    Assert-RecoveryService 'purge'
    Invoke-DesktopServiceUpgrade
    Assert-RecoveryService 'no restoration after purge'
} finally {
    $env:BLUELAYER_EXPECT_REGISTRATION = $previousRegistration
    $env:BLUELAYER_INSTALLED_ROOT = $previousRoot
    Pop-Location
    $service = Get-RecoveryService
    if ($service) {
        if ((Get-RecoveryImage $service) -notin @("$target\$binary", "$legacy\$binary")) {
            throw 'Refusing to clean up an unexpected service'
        }
        if ($service.State -ne 'Stopped') { Stop-Service -Name $name }
        Remove-Service -Name $name
        Assert-RecoveryService 'test cleanup'
    }
    # All three roots were required to be absent before this test.
    foreach ($path in @($machineRoot, $userRoot, $registryRoot)) {
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
    }
}
