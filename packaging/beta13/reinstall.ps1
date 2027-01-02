# The caller has verified this artifact's SHA-256. Use a fresh hosted VM per variant.
param([Parameter(Mandatory)][string]$Installer)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or $env:BLUELAYER_TUN_TEST_RUNNER -cne 'github-hosted') {
    throw 'A disposable GitHub-hosted Windows runner is required'
}
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (![Environment]::Is64BitProcess -or !$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'An elevated 64-bit PowerShell process is required'
}
if (![IO.Path]::IsPathFullyQualified($Installer) -or !(Test-Path -LiteralPath $Installer -PathType Leaf)) {
    throw 'Installer must be an absolute path to a verified EXE'
}
$setup = Get-Item -LiteralPath $Installer
if ($setup.Extension -ne '.exe' -or ($setup.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Unexpected installer file type'
}
$custom = 'D:\BluelayerCustom'
$standard = Join-Path $env:ProgramFiles 'Bluelayer'
$common = Join-Path $env:CommonProgramFiles 'Bluelayer'
$serviceDir = "$common\DesktopService"
$serviceName = 'bluelayer_mihomo_service'
$daemon = 'bluelayer-mihomo-service.exe'
$enable = 'bluelayer-mihomo-service-install.exe'
$disable = 'bluelayer-mihomo-service-uninstall.exe'
$serviceKey = "HKLM:\SYSTEM\CurrentControlSet\Services\$serviceName"
$preference = 'HKLM:\SOFTWARE\uk.bluelayer.client'
$uninstallKey = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Bluelayer'
$profileDir = Join-Path $env:APPDATA 'uk.bluelayer.client'
$sentinel = "$profileDir\reinstall-test.txt"
$nonce = [Guid]::NewGuid().ToString()

function Get-DesktopService {
    Get-CimInstance -ClassName Win32_Service -Filter "Name='$serviceName'"
}

function Invoke-TestProgram([string]$path, [string]$options = '') {
    $parameters = @{ FilePath = $path; Wait = $true; PassThru = $true }
    if ($options) { $parameters.ArgumentList = $options }
    $process = Start-Process @parameters
    if ($process.ExitCode -ne 0) {
        throw "$(Split-Path -Leaf $path) failed with exit code $($process.ExitCode)"
    }
}

function Assert-InstalledClient([string]$directory) {
    $version = (Get-Item -LiteralPath "$directory\bluelayer.exe").VersionInfo.ProductVersion
    if ($version -ne '1.0.7-beta.13') { throw "Wrong installed desktop version $version" }
    $registered = Get-ItemPropertyValue -LiteralPath $uninstallKey -Name InstallLocation
    if ($registered.Trim('"') -ne $directory) { throw 'Wrong registered installation path' }
    foreach ($file in @($daemon, $enable, $disable)) {
        $source = Get-FileHash -Algorithm SHA256 -LiteralPath "$directory\resources\$file"
        $installed = Get-FileHash -Algorithm SHA256 -LiteralPath "$serviceDir\$file"
        if ($source.Hash -ne $installed.Hash) { throw "Unexpected protected service file $file" }
    }
    $fixed = Test-Path -LiteralPath "$directory\Microsoft.WebView2.FixedVersionRuntime.133.0.3065.92.x64\msedgewebview2.exe"
    if ($setup.Name -like 'Bluelayer_1.0.7-beta.13_x64*-setup.exe' -and $fixed -ne ($setup.Name -like '*fixed_webview2*')) {
        throw 'Unexpected WebView2 variant'
    }
    Write-Host "PASS client version=$version directory=$directory fixedWebView2=$fixed"
}

function Assert-ServiceState([string]$phase, [bool]$running, [int]$expectedPreference) {
    $value = Get-ItemPropertyValue -LiteralPath "$preference\Installer" -Name RestoreService
    if ($value -ne $expectedPreference) { throw "Wrong service preference during $phase" }
    $service = Get-DesktopService
    if (!$running) {
        if ($service -or (Test-Path -LiteralPath $serviceKey)) { throw "Unexpected service during $phase" }
        Write-Host "PASS $phase service=absent RestoreService=$value"
        return
    }
    if (!$service -or $service.State -ne 'Running' -or $service.StartMode -ne 'Auto' -or
        $service.PathName.Trim('"') -ne "$serviceDir\$daemon") {
        throw "Wrong SCM image, start mode or service state during $phase"
    }
    Write-Host "PASS $phase service=Running start=Auto image=$serviceDir\$daemon RestoreService=$value"
}

function Uninstall-TestClient([string]$directory, [int]$expectedPreference) {
    # No data deletion checkbox, no update switch, and no helper call before uninstall.
    Invoke-TestProgram "$directory\uninstall.exe" '/S'
    # NSIS may finish uninstalling from a temporary child process.
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    while ((Test-Path -LiteralPath "$directory\bluelayer.exe") -or (Test-Path -LiteralPath $uninstallKey) -or
           (Test-Path -LiteralPath "$serviceDir\$daemon") -or (Test-Path -LiteralPath $serviceKey)) {
        if ([DateTime]::UtcNow -ge $deadline) { throw 'NSIS did not remove the installed client or service' }
        Start-Sleep -Milliseconds 250
    }
    if ((Get-Content -LiteralPath $sentinel -Raw) -ne $nonce) { throw 'Keep-data uninstall removed the test data' }
    Assert-ServiceState 'keep-data uninstall' $false $expectedPreference
}

if (Get-DesktopService) { throw 'Bluelayer is already registered' }
foreach ($path in @($custom, $standard, $common, $profileDir, "$env:LOCALAPPDATA\uk.bluelayer.client",
        $preference, $serviceKey, $uninstallKey, 'HKLM:\SOFTWARE\Bluelayer', 'HKCU:\SOFTWARE\Bluelayer')) {
    if (Test-Path -LiteralPath $path) { throw 'Refusing to run with an existing Bluelayer installation or profile' }
}

try {
    Invoke-TestProgram $setup.FullName "/S /D=$custom"
    Assert-InstalledClient $custom
    Assert-ServiceState 'fresh custom install' $false 0
    New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
    Set-Content -LiteralPath $sentinel -Value $nonce -NoNewline -Encoding Ascii
    Invoke-TestProgram "$serviceDir\$enable"
    Assert-ServiceState 'manual enable' $true 1
    Uninstall-TestClient $custom 1

    # Let NSIS choose the default directory without overriding the previous location.
    Invoke-TestProgram $setup.FullName '/S'
    Assert-InstalledClient $standard
    Assert-ServiceState 'default directory reinstall' $true 1
    # windows_tun verifies the running SCM daemon's IPC version before starting either core.
    $previousRoot = $env:BLUELAYER_INSTALLED_ROOT
    try {
        $env:BLUELAYER_INSTALLED_ROOT = $standard
        cargo test --locked -p clash_verge_service_ipc --features client --test windows_tun -- --nocapture
        if ($LASTEXITCODE -ne 0) { throw 'Both installed TUN cores must pass using the restored service' }
        Write-Host 'PASS restored service IPC version and both installed TUN cores'
    } finally {
        $env:BLUELAYER_INSTALLED_ROOT = $previousRoot
    }
    Invoke-TestProgram "$serviceDir\$disable"
    Assert-ServiceState 'manual removal' $false 0
    Uninstall-TestClient $standard 0

    Invoke-TestProgram $setup.FullName '/S'
    Assert-InstalledClient $standard
    Assert-ServiceState 'reinstall after manual removal' $false 0
    Uninstall-TestClient $standard 0
} finally {
    # All these locations were absent at entry. Leave unrelated services and files alone.
    $residual = Get-DesktopService
    if ($residual -and $residual.PathName.Trim('"') -ne "$serviceDir\$daemon") {
        throw 'Refusing cleanup of an unexpected service image'
    }
    foreach ($directory in @($custom, $standard)) {
        if (Test-Path -LiteralPath "$directory\uninstall.exe" -PathType Leaf) {
            Invoke-TestProgram "$directory\uninstall.exe" '/S'
        }
    }
    if (Get-DesktopService) { throw 'Service survived cleanup' }
    if (Test-Path -LiteralPath $sentinel) { Remove-Item -LiteralPath $sentinel -Force }
    foreach ($directory in @($profileDir, $serviceDir, $common, $custom, $standard)) {
        if ((Test-Path -LiteralPath $directory) -and !(Get-ChildItem -LiteralPath $directory -Force)) {
            Remove-Item -LiteralPath $directory
        }
    }
    if (Test-Path -LiteralPath $preference) { Remove-Item -LiteralPath $preference -Recurse -Force }
}
