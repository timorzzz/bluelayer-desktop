# Disposable Windows runner only. Exercise the shipped service and both uninstall helpers.
$Variant = 'x64'
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or $env:BLUELAYER_TUN_TEST_RUNNER -cne 'github-hosted' -or
    $env:GITHUB_REPOSITORY -cne 'timorzzz/bluelayer-desktop') {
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

# The observer holds only SERVICE_QUERY_STATUS. It never sends a control or deletes a service.
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class ServiceObserver {
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern IntPtr OpenSCManager(string host, string database, uint access);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    private static extern IntPtr OpenService(IntPtr manager, string name, uint access);
    [DllImport("advapi32.dll", SetLastError=true)]
    public static extern bool CloseServiceHandle(IntPtr handle);
    [DllImport("advapi32.dll", SetLastError=true)]
    private static extern bool QueryServiceStatus(IntPtr service, out Status status);
    [StructLayout(LayoutKind.Sequential)]
    private struct Status {
        public uint type, state, controls, code, serviceCode, checkpoint, waitHint;
    }
    public static IntPtr Hold(string name) {
        IntPtr scm = OpenSCManager(null, null, 1); // SC_MANAGER_CONNECT
        if (scm == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        try {
            IntPtr svc = OpenService(scm, name, 4); // SERVICE_QUERY_STATUS
            if (svc == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
            return svc;
        } finally {
            CloseServiceHandle(scm);
        }
    }
    public static int Probe(string name) {
        try { CloseServiceHandle(Hold(name)); return 0; }
        catch (Win32Exception e) { return e.NativeErrorCode; }
    }
    public static uint State(IntPtr svc) {
        Status status;
        if (!QueryServiceStatus(svc, out status)) throw new Win32Exception(Marshal.GetLastWin32Error());
        return status.state;
    }
}
'@

function Assert-Preference([int]$expected) {
    $value = Get-ItemPropertyValue -LiteralPath $preference -Name RestoreService
    if ($value -ne $expected) { throw "Expected RestoreService=$expected, got $value" }
}

function Install-TestService {
    Invoke-CheckedProgram "$serviceDir\$enable"
    Assert-ServiceRunning "$serviceDir\$daemon"
    Assert-Preference 1
}

function Assert-Removed([string]$phase) {
    $deadline = [DateTime]::UtcNow.AddSeconds(12)
    do {
        $code = [ServiceObserver]::Probe($serviceName)
        if ($code -eq 1060 -and !(Test-Path -LiteralPath $serviceKey) -and !(Get-DesktopService)) {
            Assert-Preference 0
            Write-Host "PASS $phase SCM=1060 RestoreService=0"
            return
        }
        if ($code -notin @(0, 1060, 1072)) { throw "Unexpected SCM query error $code" }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "$phase service still registered, last SCM result=$code"
}

function Test-DelayedClose([string]$phase, [string]$helper, [bool]$requireSuccess) {
    Install-TestService
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $handle = [ServiceObserver]::Hold($serviceName)
    try {
        if ([ServiceObserver]::State($handle) -ne 4) { throw 'Expected SERVICE_RUNNING before removal' }
        $info = [Diagnostics.ProcessStartInfo]::new($helper)
        $info.UseShellExecute = $false
        $info.RedirectStandardError = $true
        $child = [Diagnostics.Process]::Start($info)
        $stderr = $child.StandardError.ReadToEndAsync()
        # A delete-pending service can still be opened on some Windows versions.
        # The held handle reports SERVICE_STOPPED before the helper issues DeleteService.
        while ([ServiceObserver]::State($handle) -ne 1) {
            if ($watch.Elapsed.TotalSeconds -gt 20) {
                throw "$phase service never reached SERVICE_STOPPED with the observer open"
            }
            Start-Sleep -Milliseconds 20
        }
        Start-Sleep -Milliseconds 800
        $pending = [ServiceObserver]::Probe($serviceName)
        $exited = $child.HasExited
    } finally {
        if (![ServiceObserver]::CloseServiceHandle($handle)) { throw 'Closing query handle failed' }
    }
    $releasedAt = $watch.ElapsedMilliseconds
    if (!$child.WaitForExit(22000)) { throw "$phase timed out after closing the observer" }
    $exitCode = $child.ExitCode
    $detail = $stderr.GetAwaiter().GetResult().Trim()
    $child.Dispose()
    Write-Host "$phase heldScm=$pending exitedBeforeRelease=$exited releaseMs=$releasedAt exitCode=$exitCode elapsedMs=$($watch.ElapsedMilliseconds) stderr=[$detail]"
    if ($pending -notin @(0, 1060, 1072)) { throw "Unexpected SCM result while holding handle: $pending" }
    Assert-Removed $phase
    if ($requireSuccess -and $exitCode -ne 0) { throw 'Patched helper returned failure despite successful deletion' }
    if (!$requireSuccess) {
        if ($exitCode -eq 1) { Write-Host 'REPRODUCED beta.12 returned status 1 despite SCM=1060' }
        elseif ($exitCode -eq 0) { Write-Host 'Original helper completed successfully on this runner' }
        else { throw "Unexpected original uninstall exit code $exitCode" }
    }
}

$patched = Join-Path $env:GITHUB_WORKSPACE "target\debug\$disable"
if (!(Test-Path -LiteralPath $patched -PathType Leaf)) { throw 'Build the patched standalone uninstall helper first' }
if (Get-DesktopService) { throw 'Unexpected existing service' }
foreach ($path in @($root, $common, $profileDir, $serviceKey, $preference, $uninstallKey)) {
    if (Test-Path -LiteralPath $path) { throw "Refusing to change existing installation or profile $path" }
}
$version = '1.0.7-beta.12'
$setup = Get-VerifiedSetup $version
Invoke-CheckedProgram $setup '/S'
Assert-InstalledClient $version
Assert-Removed 'fresh install'
Test-DelayedClose 'beta.12' "$serviceDir\$disable" $false
Test-DelayedClose 'patched' $patched $true
Install-TestService
Invoke-CheckedProgram $patched
Assert-Removed 'patched normal removal'
Invoke-CheckedProgram $patched
Assert-Removed 'patched repeat removal'
