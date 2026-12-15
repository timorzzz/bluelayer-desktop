param([ValidateSet('prepare', 'verify')][string]$Stage)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$version = '133.0.3065.92'
$folder = "Microsoft.WebView2.FixedVersionRuntime.$version.x64"
$target = $env:BLUELAYER_BUILD_TARGET
function Test-Runtime($directory) {
    foreach ($file in 'msedgewebview2.exe', 'msedge.dll') {
        $path = Join-Path $directory $file
        $signature = Get-AuthenticodeSignature -FilePath $path
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation,') {
            throw "Unexpected signature: $path $($signature.Status)"
        }
        if ((Get-Item $path).VersionInfo.FileVersion -notlike "$version*") { throw "Incorrect version: $path" }
        $reader = [IO.BinaryReader]::new([IO.File]::OpenRead((Resolve-Path $path).Path))
        try {
            $reader.BaseStream.Position = 60
            $reader.BaseStream.Position = $reader.ReadInt32() + 4
            if ($reader.ReadUInt16() -ne 0x8664) { throw "Expected AMD64 $file" }
        } finally { $reader.Dispose() }
        Write-Host "Verified Microsoft $version x64 $file"
    }
}

if ($Stage -eq 'prepare') {
    7z x -y -ooriginal Bluelayer_1.0.7-beta.4_x64-setup.exe
    New-Item -Force -ItemType Directory src-tauri/sidecar | Out-Null
    foreach ($name in 'bluelayer-mihomo', 'bluelayer-mihomo-alpha') {
        Copy-Item "original/$name.exe" "src-tauri/sidecar/$name-$target.exe"
    }
    New-Item -Force -ItemType Directory src-tauri/resources | Out-Null
    Copy-Item original/resources/* src-tauri/resources -Recurse -Force
    # Reuse the NSIS plugin that shipped in the verified setup.
    $plugin = Get-ChildItem original -Filter SimpleSC.dll -Recurse | Select-Object -First 1
    $pluginDir = Join-Path $env:APPDATA 'Local/NSIS'
    New-Item -Force -ItemType Directory $pluginDir | Out-Null
    if (!$plugin) {
        curl.exe -fL --retry 3 'https://nsis.sourceforge.io/mediawiki/images/e/ef/NSIS_Simple_Service_Plugin_Unicode_1.30.zip' -o SimpleSC.zip
        Expand-Archive SimpleSC.zip -DestinationPath SimpleSC
        $plugin = Get-ChildItem SimpleSC -Recurse -Filter SimpleSC.dll | Select-Object -First 1
    }
    if (!$plugin) { throw 'NSIS service plugin unavailable' }
    Copy-Item $plugin.FullName $pluginDir
    curl.exe -fL --retry 4 "https://github.com/westinyang/WebView2RuntimeArchive/releases/download/$version/$folder.cab" -o webview2.cab
    Get-FileHash webview2.cab
    expand.exe webview2.cab '-F:*' src-tauri | Out-Null
    Test-Runtime "src-tauri/$folder"
    $configPath = 'src-tauri/tauri.windows.conf.json'
    $config = Get-Content -Raw $configPath | ConvertFrom-Json
    $config.bundle.windows.webviewInstallMode = @{type='fixedRuntime'; path="./$folder/"}
    $config.bundle.windows.nsis | Add-Member -NotePropertyName installerHooks -NotePropertyValue '../packaging/webview2-beta4.nsh'
    $config | ConvertTo-Json -Depth 20 | Set-Content -Encoding utf8NoBOM $configPath
    return
}

$installer = @(Get-ChildItem "target/$target/release/bundle/nsis/*.exe")
if ($installer.Count -ne 1) { throw 'Expected one Windows installer' }
7z x -y -ochecked $installer[0].FullName
Test-Runtime "checked/$folder"
function Compare-Payload($source, $dest) {
    $sourcePath = (Resolve-Path $source).Path
    $files = @(Get-ChildItem $sourcePath -Recurse -File)
    foreach ($file in $files) {
        $relative = [IO.Path]::GetRelativePath($sourcePath, $file.FullName)
        if ((Get-FileHash $file.FullName).Hash -ne (Get-FileHash (Join-Path $dest $relative)).Hash) {
            throw "Installer payload differs: $relative"
        }
    }
    Write-Host "Checked $($files.Count) files from $source"
}
Compare-Payload "src-tauri/$folder" "checked/$folder"
Compare-Payload original/resources checked/resources
foreach ($core in 'bluelayer-mihomo.exe','bluelayer-mihomo-alpha.exe') {
    if ((Get-FileHash "original/$core").Hash -ne (Get-FileHash "checked/$core").Hash) { throw "Core changed: $core" }
}
if (!(Test-Path checked/bluelayer.exe)) { throw 'Client executable missing' }
if (Get-ChildItem checked -Recurse -Filter MicrosoftEdgeWebview2Setup.exe) { throw 'Unexpected bootstrapper' }
New-Item -ItemType Directory -Force verified | Out-Null
Copy-Item $installer[0].FullName "verified/$env:INSTALLER"
$hash = (Get-FileHash "verified/$env:INSTALLER").Hash.ToLowerInvariant()
"$hash  $env:INSTALLER" | Tee-Object -FilePath "verified/$env:INSTALLER.sha256"
