$ErrorActionPreference = 'Stop'
$setup = Start-Process -FilePath (Resolve-Path "verified/$env:INSTALLER").Path -ArgumentList '/S' -PassThru
if (!$setup.WaitForExit(180000) -or $setup.ExitCode -ne 0) { throw "Installer failed: $($setup.ExitCode)" }
Write-Host 'Silent installation succeeded'
$root = Join-Path $env:ProgramFiles 'Bluelayer'
$appVersion = (Get-Item -LiteralPath "$root\bluelayer.exe").VersionInfo.ProductVersion
Write-Host "Installed app version $appVersion"
if ($appVersion -ne '1.0.7-beta.10') { throw 'Unexpected installed app version' }
$expected = Join-Path $root 'Microsoft.WebView2.FixedVersionRuntime.133.0.3065.92.x64\msedgewebview2.exe'
if (!(Test-Path -LiteralPath $expected)) { throw 'Installed WebView2 missing' }
foreach ($name in 'bluelayer-mihomo-service', 'bluelayer-mihomo-service-install', 'bluelayer-mihomo-service-uninstall') {
    $installed = Join-Path $root "resources/$name.exe"
    $built = "target/$env:BLUELAYER_BUILD_TARGET/release/$name.exe"
    if ((Get-FileHash -LiteralPath $installed).Hash -ne (Get-FileHash -LiteralPath $built).Hash) {
        throw "Installed helper differs from the current build: $name"
    }
}
$app = Start-Process -FilePath "$root\bluelayer.exe" -WorkingDirectory $root -PassThru
try {
  for ($attempt = 0; $attempt -lt 40; $attempt++) {
    Start-Sleep -Seconds 2
    $app.Refresh()
    if ($app.HasExited) { throw "Application exited: $($app.ExitCode)" }
    $processes = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'"
    $browser = $processes | Where-Object { $_.ExecutablePath -eq $expected -and $_.ParentProcessId -eq $app.Id }
    $renderer = $processes | Where-Object { $_.ExecutablePath -eq $expected -and $_.CommandLine -match '--type=renderer' }
    if ($browser -and $renderer) {
      Write-Host "Browser path: $expected"
      Write-Host "App PID $($app.Id), browser PID $($browser.ProcessId), renderer PID $($renderer.ProcessId)"
      Start-Sleep -Seconds 5
      $app.Refresh()
      if ($app.HasExited -or !$app.Responding) { throw 'Client did not stay responsive' }
      Write-Host 'PASS: installed client and bundled WebView2 renderer running'
      return
    }
  }
  $processes | Select-Object ProcessId, ParentProcessId, ExecutablePath
  throw 'Expected bundled WebView2 processes missing'
} finally {
  if (!$app.HasExited) { Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue }
}
