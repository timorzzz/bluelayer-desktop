"""Exercise NSIS macro expansion only. No OutFile, service operations or executable output."""
from pathlib import Path
from subprocess import run

template = Path("src-tauri/packages/windows/installer.nsi").read_text(encoding="utf-8")
start = template.index("!define DESKTOP_SERVICE_DIR ")
fragment = template[start:template.index("Section EarlyChecks", start)]
before, loop = fragment.split("{{#each resources}}")
body, after = loop.split("{{/each}}")
preamble = """!include LogicLib.nsh
!define PRODUCTNAME Bluelayer
!define BUNDLEID uk.bluelayer.client
Var UpgradeService
Var PassiveMode
Var UpdateMode
Var DeleteAppDataCheckboxState
"""
calls = """
Section Install
!insertmacro PrepareDesktopService
!insertmacro RestoreDesktopService
SectionEnd
Section Uninstall
!insertmacro UninstallDesktopService
SectionEnd
"""
files = ["bluelayer-mihomo-service" + suffix + ".exe" for suffix in ("", "-install", "-uninstall")]
for fixed in (False, True):
    targets = files + (["WebView2Runtime\\msedgewebview2.exe"] if fixed else [])
    resources = "".join(
        body.replace("{{this.[1]}}", "resources\\" + filename)
        .replace("{{no-escape @key}}", "C:\\Build Files\\resources\\" + filename)
        for filename in targets
    )
    result = run(
        ["makensis", "-SAFEPPO", "-INPUTCHARSET", "UTF8", "-"],
        input=preamble + before + resources + after + calls,
        text=True,
        stdout=-1,
        check=True,
    )
    for flag in ("--prepare", "--restore", "--purge", "--preserve"):
        assert any(flag in line and "nsExec::Exec" in line for line in result.stdout.splitlines()), flag
    print("PASS NSIS preprocessing", "fixed WebView2" if fixed else "standard")
