import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Both Windows packages use this NSIS template. Check the wiring without
// running an installer or touching the host's service manager.
const root = new URL("../../src-tauri/", import.meta.url);
const windows = JSON.parse(
	readFileSync(new URL("tauri.windows.conf.json", root), "utf8"),
);
const script = readFileSync(new URL("packages/windows/installer.nsi", root), "utf8")
	.split(/\r?\n/)
	.map((line) => line.trim())
	.filter((line) => line && !line.startsWith(";") && !line.startsWith("#"))
	.join("\n");

function block(header, end = "!macroend") {
	const pattern = new RegExp("^" + header + "$([\\s\\S]*?)^" + end + "$", "im");
	const match = script.match(pattern);
	assert.ok(match, "Missing NSIS block " + header);
	return match[1];
}

function ordered(body, ...steps) {
	for (const step of steps) {
		const match = body.match(step);
		assert.ok(match, "Missing or misplaced NSIS instruction " + step);
		body = body.slice(match.index + match[0].length);
	}
}

test("Windows NSIS uses the shared per-machine template and a fixed service directory", () => {
	const nsis = windows.bundle.windows.nsis;
	assert.equal(nsis.installMode, "perMachine");
	assert.equal(nsis.template, "./packages/windows/installer.nsi");
	assert.match(
		script,
		/^!define DESKTOP_SERVICE_DIR "\$COMMONFILES64\\Bluelayer\\DesktopService"$/m,
	);
	assert.doesNotMatch(
		script,
		/SimpleSC::(?:Start|Stop|Remove)Service|!insertmacro (?:Start|Remove)VergeService/i,
	);
});

test("service helpers run synchronously from the protected directory and fail closed", () => {
	const run = block("!macro RunDesktopServiceHelper NAME ARG");
	ordered(
		run,
		/^nsExec::Exec \/TIMEOUT=\d+ '"\$\{DESKTOP_SERVICE_DIR\}\\\$\{NAME\}" \$\{ARG\}'$/m,
		/^Pop \$0$/m,
		/^\$\{If\} \$0 != "0"$/m,
		/^!insertmacro DesktopServiceError\b/m,
	);
	ordered(
		block("!macro DesktopServiceError DETAIL"),
		/^SetErrorLevel [1-9]\d*$/m,
		/^Abort\b/m,
	);
});

test("service files come from the matching Tauri resources, never from a previous installation", () => {
	const prepare = block("!macro PrepareDesktopService");
	for (const [role, suffix] of [
		["INSTALL", "-install"],
		["UNINSTALL", "-uninstall"],
		["DAEMON", ""],
	]) {
		const file = "bluelayer-mihomo-service" + suffix + ".exe";
		const source = "DESKTOP_SERVICE_" + role + "_SRC";
		assert.ok(
			script.includes(
				'"{{this.[1]}}" == "resources\\' + file + '"\n!define ' + source + ' "{{no-escape @key}}"',
			),
			"Incorrect bundled resource for " + file,
		);
		assert.ok(script.includes("!ifndef " + source + "\n!error "));
		assert.ok(
			prepare.includes('File /a "/oname=' + file + '" "${' + source + '}"'),
			"Incorrect extraction source for " + file,
		);
	}
});

test("preparation extracts both helpers and stops the previous service before replacing its binary", () => {
	const prepare = block("!macro PrepareDesktopService");
	ordered(
		prepare,
		/^!insertmacro CheckDesktopServiceDirectory$/m,
		/^SetOutPath "\$\{DESKTOP_SERVICE_DIR\}"$/m,
		/^AllowSkipFiles off$/m,
		/^File .*\/oname=bluelayer-mihomo-service-install\.exe\b/im,
		/^File .*\/oname=bluelayer-mihomo-service-uninstall\.exe\b/im,
		/^\$\{If\} \$\{Errors\}$/m,
		/^!insertmacro DesktopServiceError\b/m,
		/^!insertmacro RunDesktopServiceHelper "bluelayer-mihomo-service-install\.exe" "--prepare"$/m,
		/^File .*\/oname=bluelayer-mihomo-service\.exe\b/im,
		/^AllowSkipFiles on$/m,
		/^\$\{If\} \$\{Errors\}$/m,
		/^!insertmacro DesktopServiceError\b/m,
		/^SetOutPath "\$INSTDIR"$/m,
	);
	assert.doesNotMatch(prepare, /CopyFiles|service-bin|\$(?:APPDATA|LOCALAPPDATA)\b/i);
});

test("restoration waits for the app, resources, cores and registered uninstaller", () => {
	ordered(
		block("Section Install", "SectionEnd"),
		/^!insertmacro CheckIfAppIsRunning\b/m,
		/^!insertmacro PrepareDesktopService$/m,
		/^!insertmacro CheckAllVergeProcesses$/m,
		/^File "\$\{MAINBINARYSRCPATH\}"$/m,
		/^\{\{#each resources\}\}$/m,
		/^File .*\/oname=\{\{this\.\[1\]\}\}/m,
		/^\{\{#each binaries\}\}$/m,
		/^File .*\/oname=\{\{this\}\}/m,
		/^\{\{\/each\}\}$/m,
		/^WriteUninstaller "\$INSTDIR\\uninstall\.exe"$/m,
		/^WriteRegStr SHCTX "\$\{UNINSTKEY\}" "UninstallString" /m,
		/^!insertmacro RestoreDesktopService$/m,
	);
	ordered(
		block("!macro RestoreDesktopService"),
		/^!insertmacro CheckDesktopServiceDirectory$/m,
		/^SetOutPath "\$\{DESKTOP_SERVICE_DIR\}"$/m,
		/^!insertmacro RunDesktopServiceHelper "bluelayer-mihomo-service-install\.exe" "--restore"$/m,
		/^SetOutPath "\$INSTDIR"$/m,
	);
});

test("only an explicit data deletion outside an update purges the service preference", () => {
	ordered(
		block("Section Uninstall", "SectionEnd"),
		/^!insertmacro CheckIfAppIsRunning\b/m,
		/^!insertmacro UninstallDesktopService$/m,
		/^!insertmacro CheckAllVergeProcesses$/m,
		/^Delete "\$INSTDIR\\\$\{MAINBINARYNAME\}\.exe"$/m,
	);
	ordered(
		block("!macro UninstallDesktopService"),
		/^!insertmacro CheckDesktopServiceDirectory$/m,
		/^\$\{If\} \$DeleteAppDataCheckboxState = 1$/m,
		/^\$\{AndIf\} \$UpdateMode <> 1$/m,
		/^!insertmacro RunDesktopServiceHelper "bluelayer-mihomo-service-uninstall\.exe" "--purge"$/m,
		/^\$\{Else\}$/m,
		/^!insertmacro RunDesktopServiceHelper "bluelayer-mihomo-service-uninstall\.exe" "--preserve"$/m,
		/^\$\{EndIf\}$/m,
		/^Delete "\$\{DESKTOP_SERVICE_DIR\}\\bluelayer-mihomo-service\.exe"$/m,
	);
});

test("a missing uninstall helper permits cleanup only for an absent service", () => {
	ordered(
		block("!macro UninstallDesktopService"),
		/^\$\{If\} \$\{FileExists\} .*\\bluelayer-mihomo-service-uninstall\.exe"$/m,
		/^\$\{EndIf\}\n\$\{Else\}$/m,
		/^\$\{If\} \$DeleteAppDataCheckboxState = 1$/m,
		/^\$\{AndIf\} \$UpdateMode <> 1$/m,
		/^WriteRegDWORD HKLM .* "RestoreService" 0$/m,
		/^nsExec::Exec '"\$SYSDIR\\sc\.exe" query bluelayer_mihomo_service'$/m,
		/^Pop \$0$/m,
		/^\$\{If\} \$0 != "1060"$/m,
		/^!insertmacro DesktopServiceError\b/m,
		/^Delete "\$\{DESKTOP_SERVICE_DIR\}\\bluelayer-mihomo-service\.exe"$/m,
	);
});

test("process cleanup still stops stable and alpha cores but never kills the service", () => {
	const cleanup = block("!macro CheckAllVergeProcesses");
	assert.match(cleanup, /::KillProcess "bluelayer-mihomo\.exe"/);
	assert.match(cleanup, /::KillProcess "bluelayer-mihomo-alpha\.exe"/);
	assert.doesNotMatch(script, /(?:KillProcess\w*|taskkill)\b.*bluelayer-mihomo-service\.exe/i);
});

test("upgrade wizard remembers the previous service before the legacy uninstaller removes it", () => {
	ordered(
		block("Function PageLeaveReinstall", "FunctionEnd"),
		/^StrCpy \$UpgradeService ""$/m,
		/^\$\{If\} \$UpdateMode = 1\nGoto reinst_done$/m,
		/^reinst_uninstall:$/m,
		/^\$\{If\} \$WixMode <> 1\n\$\{AndIf\} \$R0 = 1$/m,
		/^Call CaptureUpgradeService$/m,
		/^ReadRegStr .* "UninstallString"$/m,
		/^ExecWait /m,
		/^\$\{If\} \$0 <> 0$/m,
		/^StrCpy \$UpgradeService ""$/m,
	);
	const capture = block("Function CaptureUpgradeService", "FunctionEnd");
	assert.match(capture, /ReadRegDWORD .*\\Services\\bluelayer_mihomo_service" "Start"/);
	assert.doesNotMatch(capture, /WriteReg|Exec|service-bin/i);
});

test("migration keeps explicit opt-out, disabled service and profile deletion intact", () => {
	ordered(
		block("Function CaptureUpgradeService", "FunctionEnd"),
		/\$0 == "2"/, /\$0 == "3"/, /StrCpy \$UpgradeService 1/,
		/\$0 == "4"/, /StrCpy \$UpgradeService 0/,
	);
	ordered(
		block("Function ApplyUpgradeService", "FunctionEnd"),
		/\$UpgradeService == ""\nReturn/,
		/ReadRegDWORD .* "RestoreService"\n\$\{If\} \$\{Errors\}/,
		/SetShellVarContext current/,
		/\$\{IfNot\} \$\{FileExists\} .*BUNDLEID/,
		/StrCpy \$UpgradeService 0/,
		/WriteRegDWORD HKLM .* "RestoreService" \$UpgradeService/,
	);
	ordered(block("!macro PrepareDesktopService"), /Call ApplyUpgradeService/, /"--prepare"/);
});
