param([ValidateSet('prepare', 'standard', 'runtime', 'verify')][string]$Stage)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$version = '133.0.3065.92'
$folder = "Microsoft.WebView2.FixedVersionRuntime.$version.x64"
$target = $env:BLUELAYER_BUILD_TARGET
if ($target -ne 'x86_64-pc-windows-msvc') { throw 'Unexpected Windows target' }
$serviceNames = @('bluelayer-mihomo-service', 'bluelayer-mihomo-service-install', 'bluelayer-mihomo-service-uninstall')

function Test-PreviousInstaller($name) {
    $checksums = Get-Content docs/SHA256SUMS-1.0.7-beta.5.txt
    $line = @($checksums | Where-Object { (($_ -split '\s+')[1]) -eq $name })
    if ($line.Count -ne 1 -or (Get-FileHash -LiteralPath $name).Hash -ne ($line[0] -split '\s+')[0]) {
        throw "Previous installer checksum mismatch: $name"
    }
}

function Test-Services($directory) {
    foreach ($name in $serviceNames) {
        $source = "target/$target/release/$name.exe"
        $bundled = Join-Path $directory "$name.exe"
        $builtHash = (Get-FileHash -LiteralPath $source).Hash
        if ((Get-FileHash -LiteralPath $bundled).Hash -ne $builtHash) {
            throw "Service is not the freshly built one: $name"
        }
        if ($name -eq 'bluelayer-mihomo-service' -and (Get-FileHash "original/resources/$name.exe").Hash -eq $builtHash) {
            throw 'Previous service cannot be used with memory-only configuration'
        }
        Write-Host "Verified $bundled with SHA256 $builtHash"
    }
}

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
if ($Stage -eq 'prepare') {
    Test-PreviousInstaller 'Bluelayer_1.0.7-beta.5_x64-setup.exe'
    Test-PreviousInstaller 'Bluelayer_1.0.7-beta.5_x64_fixed_webview2-setup.exe'
    7z x -y -ooriginal Bluelayer_1.0.7-beta.5_x64-setup.exe
    New-Item -Force -ItemType Directory src-tauri/sidecar | Out-Null
    foreach ($name in 'bluelayer-mihomo', 'bluelayer-mihomo-alpha') {
        Copy-Item "original/$name.exe" "src-tauri/sidecar/$name-$target.exe"
    }
    New-Item -Force -ItemType Directory src-tauri/resources | Out-Null
    # Keep geo resources and other support files. All service executables come from this checkout.
    $serviceFiles = @($serviceNames | ForEach-Object { "$_.exe" })
    Get-ChildItem -LiteralPath original/resources -Force | Where-Object {
        $_.Name -notin $serviceFiles
    } | Copy-Item -Destination src-tauri/resources -Recurse -Force
    cargo build --locked --release --target $target -p clash_verge_service_ipc --features standalone --bin bluelayer-mihomo-service --bin bluelayer-mihomo-service-install --bin bluelayer-mihomo-service-uninstall
    foreach ($name in $serviceNames) {
        Copy-Item -LiteralPath "target/$target/release/$name.exe" -Destination "src-tauri/resources/$name.exe" -Force
    }
    Test-Services 'src-tauri/resources'
    # Reuse the NSIS plugin that shipped in the verified setup.
    $plugin = Get-ChildItem original -Filter SimpleSC.dll -Recurse | Select-Object -First 1
    $pluginDir = Join-Path $env:APPDATA 'Local/NSIS'
    New-Item -Force -ItemType Directory $pluginDir | Out-Null
    if (!$plugin) { throw 'NSIS service plugin unavailable' }
    Copy-Item $plugin.FullName $pluginDir
    $boot = Get-ChildItem original -Filter MicrosoftEdgeWebview2Setup.exe -Recurse | Select-Object -First 1
    if ($boot) {
        $cache = Join-Path $env:LOCALAPPDATA 'tauri'
        New-Item -Force -ItemType Directory $cache | Out-Null
        Copy-Item $boot.FullName $cache -Force
    }
    return
}
if ($Stage -eq 'standard') {
    Test-Services 'standard/resources'
    Compare-Payload src-tauri/resources standard/resources
    return
}
if ($Stage -eq 'runtime') {
    Test-PreviousInstaller 'Bluelayer_1.0.7-beta.5_x64_fixed_webview2-setup.exe'
    7z x -y -ofixed-source Bluelayer_1.0.7-beta.5_x64_fixed_webview2-setup.exe
    Test-Runtime "fixed-source/$folder"
    Move-Item "fixed-source/$folder" "src-tauri/$folder"
    $configPath = 'src-tauri/tauri.windows.conf.json'
    $config = Get-Content -Raw $configPath | ConvertFrom-Json
    $config.bundle.windows.webviewInstallMode = @{type='fixedRuntime'; path="./$folder/"}
    $config.bundle.windows.nsis | Add-Member -NotePropertyName installerHooks -NotePropertyValue '../packaging/beta10/fixed.nsh'
    $config | ConvertTo-Json -Depth 20 | Set-Content -Encoding utf8NoBOM $configPath
    return
}

$installer = @(Get-ChildItem "target/$target/release/bundle/nsis/*.exe")
if ($installer.Count -ne 1) { throw 'Expected one Windows installer' }
7z x -y -ochecked $installer[0].FullName
Test-Runtime "checked/$folder"
Compare-Payload "src-tauri/$folder" "checked/$folder"
Test-Services 'checked/resources'
Compare-Payload src-tauri/resources checked/resources
foreach ($core in 'bluelayer-mihomo.exe','bluelayer-mihomo-alpha.exe') {
    if ((Get-FileHash "original/$core").Hash -ne (Get-FileHash "checked/$core").Hash) { throw "Core changed: $core" }
}
if ((Get-FileHash 'checked/bluelayer.exe').Hash -eq (Get-FileHash 'original/bluelayer.exe').Hash) { throw 'Old client in bundle' }
if (!(Test-Path checked/bluelayer.exe)) { throw 'Client executable missing' }
if (Get-ChildItem checked -Recurse -Filter MicrosoftEdgeWebview2Setup.exe) { throw 'Unexpected bootstrapper' }
New-Item -ItemType Directory -Force verified | Out-Null
Copy-Item $installer[0].FullName "verified/$env:INSTALLER"
$hash = (Get-FileHash "verified/$env:INSTALLER").Hash.ToLowerInvariant()
"$hash  $env:INSTALLER" | Tee-Object -FilePath "verified/$env:INSTALLER.sha256"
