# Only run on a fresh, disposable runner without a prior Bluelayer installation.
$ErrorActionPreference = 'Stop'
if ($env:BLUELAYER_TUN_TEST_RUNNER -ne 'github-hosted' -or $env:GITHUB_ACTIONS -ne 'true' -or !$IsWindows) {
    throw 'A disposable GitHub Windows runner is required'
}
$setup = (Resolve-Path $env:INSTALLER).Path
$custom = 'D:\BluelayerCustom'
$standard = Join-Path $env:ProgramFiles 'Bluelayer'
$stage = Join-Path $env:APPDATA 'uk.bluelayer.client\service-bin'
$name = 'bluelayer_mihomo_service'
$helper = 'bluelayer-mihomo-service-install.exe'
$binary = 'bluelayer-mihomo-service.exe'
function Read-BluelayerService {
    Get-CimInstance Win32_Service -Filter "Name='$name'"
}
function Show-InstallState([string]$phase) {
    $svc = Read-BluelayerService
    $state = if ($svc) { $svc.State } else { 'absent' }
    $image = if ($svc) { $svc.PathName.Trim('"').Replace($env:APPDATA, '%APPDATA%') } else { '-' }
    $staged = Test-Path (Join-Path $stage $binary)
    $hasCustom = Test-Path "$custom\bluelayer.exe"
    $hasDefault = Test-Path "$standard\bluelayer.exe"
    Write-Host "STATE phase=$phase registration=$state image=$image staged=$staged custom=$hasCustom default=$hasDefault"
}
function Invoke-TestInstaller([string]$file, [string]$options) {
    $argsForTest = @{ FilePath=$file; PassThru=$true; Wait=$true }
    if ($options) { $argsForTest['ArgumentList'] = $options }
    $process = Start-Process @argsForTest
    if ($process.ExitCode -ne 0) { throw "Installer exit code $($process.ExitCode)" }
}
function Install-TestService([string]$root) {
    # Reproduce the two file copies in prepare_windows_service_binaries.
    New-Item -ItemType Directory -Force -Path $stage | Out-Null
    foreach ($asset in @($binary, $helper)) {
        Copy-Item -LiteralPath "$root\resources\$asset" -Destination "$stage\$asset" -Force
    }
    Invoke-TestInstaller "$stage\$helper" ''
}
function Test-ServiceTun([string]$root) {
    $app = Get-Item "$root\bluelayer.exe"
    if ($app.VersionInfo.ProductVersion -ne '1.0.7-beta.9') { throw 'Unexpected desktop version' }
    $env:BLUELAYER_INSTALLED_ROOT = $root
    cargo test --locked -p clash_verge_service_ipc --features client --test windows_tun -- --nocapture
    if ($LASTEXITCODE -ne 0) { throw 'TUN IPC verification failed' }
}
if ((Read-BluelayerService) -or (Test-Path $stage) -or (Test-Path $custom) -or (Test-Path $standard)) {
    throw 'The runner is not fresh'
}
Show-InstallState 'initial'
Invoke-TestInstaller $setup "/S /D=$custom"
Show-InstallState 'first-install'
Install-TestService $custom
Show-InstallState 'first-service'
Test-ServiceTun $custom
Show-InstallState 'before-uninstall'
# Normal uninstall. Keep app data. Do not stop or remove the service manually.
Invoke-TestInstaller "$custom\uninstall.exe" '/S'
Start-Sleep -Seconds 3
Show-InstallState 'uninstalled'
if (Test-Path "$custom\bluelayer.exe") { throw 'Original client still installed' }
Invoke-TestInstaller $setup "/S /D=$standard"
Show-InstallState 'default-reinstall'
if (!(Test-Path "$standard\bluelayer.exe")) { throw 'Default install path not selected' }
if (!(Read-BluelayerService)) {
    Write-Host 'RESULT service missing after reinstall, repeating the explicit service installation'
    Install-TestService $standard
} else {
    Write-Host 'RESULT service persisted after reinstall, checking it without repair'
}
Show-InstallState 'second-service'
Test-ServiceTun $standard
Show-InstallState 'verified'
Invoke-TestInstaller "$standard\uninstall.exe" '/S'
Show-InstallState 'cleanup'
