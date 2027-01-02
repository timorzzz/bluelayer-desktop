# Compile just the production functions for the isolated Windows test, never an installer for distribution.
$ErrorActionPreference = 'Stop'
$nsis = "${env:ProgramFiles(x86)}\NSIS\makensis.exe"
if (!(Test-Path -LiteralPath $nsis)) {
    choco install nsis --yes --no-progress
    if ($LASTEXITCODE) { throw 'Missing NSIS compiler' }
}
$template = Get-Content -Raw src-tauri/packages/windows/installer.nsi
$header = @'
Unicode true
!include "LogicLib.nsh"
!define PRODUCTNAME "Bluelayer"
!define BUNDLEID "uk.bluelayer.client"
Var PassiveMode
Var UpgradeService
SilentInstall silent
RequestExecutionLevel admin
OutFile "Probe.exe"
'@
foreach ($pattern in @('!macro DesktopServiceError DETAIL.*?^!macroend','Function CaptureUpgradeService.*?^FunctionEnd','Function ApplyUpgradeService.*?^FunctionEnd')) {
    $m = [regex]::Match($template, "(?ms)^$pattern")
    if (!$m.Success) { throw "Missing $pattern" }
    $header += "`n" + $m.Value + "`n"
}
$body = @'
Section
  SetShellVarContext all
  SetRegView 64
  StrCpy $INSTDIR "$PROGRAMFILES64\Bluelayer"
  Call CaptureUpgradeService
  ExecWait '"$INSTDIR\uninstall.exe" /S _?=$INSTDIR' $0
  ${If} $0 <> 0
  ${OrIf} ${FileExists} "$INSTDIR\bluelayer.exe"
    SetErrorLevel 9
    Abort
  ${EndIf}
  ReadEnvStr $1 "UPGRADE"
  ${If} $1 == "purge"
    ; Model the old data deletion checkbox by removing only the dedicated test sentinel/profile.
    SetShellVarContext current
    Delete "$APPDATA\${BUNDLEID}\legacy-upgrade-test.txt"
    RMDir "$APPDATA\${BUNDLEID}"
    SetShellVarContext all
  ${ElseIf} $1 == "removed"
    ; A current uninstaller records explicit removal.
    WriteRegDWORD HKLM "SOFTWARE\uk.bluelayer.client\Installer" "RestoreService" 0
  ${EndIf}
  Call ApplyUpgradeService
SectionEnd
'@
Push-Location $env:RUNNER_TEMP
try {
    Set-Content -Path Probe.nsi -Value ($header + $body) -Encoding utf8
    & $nsis /V3 Probe.nsi
    if ($LASTEXITCODE -ne 0) { throw 'Test driver compilation failed' }
} finally { Pop-Location }
