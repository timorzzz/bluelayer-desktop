import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { useLockFn } from "ahooks";
import * as react from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const allowed = read("src-tauri/src/config/verge.rs")
	.match(/const VALID_CLASH_CORES\s*:[^=]+=\s*&\[([^\]]+)\]/)?.[1]
	.match(/"[^"]+"/g)?.map((name) => JSON.parse(name));
const stable = "bluelayer-mihomo";
const alpha = "bluelayer-mihomo-alpha";

function compile(path) {
	return ts.transpileModule(read(path), {
		fileName: path,
		compilerOptions: {
			target: ts.ScriptTarget.ES2022,
			jsx: ts.JsxEmit.ReactJSX,
			module: ts.ModuleKind.CommonJS,
		},
	}).outputText;
}

const viewer = compile("src/components/setting/mods/clash-core-viewer.tsx");
const commands = compile("src/services/cmds.ts");
const notifications = compile("src/pages/_layout/utils/notification-handlers.ts");

function fixture(current, failure = null) {
	const rows = [];
	const calls = [];
	const notices = [];
	const refreshed = [];
	const modules = {
		react, "react/jsx-runtime": jsx, ahooks: { useLockFn },
		"react-i18next": { useTranslation: () => ({ t: (key) => key }) },
		"@mui/icons-material": {}, "@mui/lab": {},
		"@/components/base": { BaseDialog: ({ children }) => children },
		"@mui/material": {
			List: ({ children }) => children,
			ListItemButton: (props) => {
				rows.push(props);
				return null;
			},
		},
		"tauri-plugin-mihomo-api": { closeAllConnections: () => calls.push("disconnect") },
		"@/hooks/use-verge": {
			useVerge: () => ({
				verge: { clash_core: current },
				mutateVerge: () => refreshed.push("verge"),
			}),
		},
		"@/hooks/use-clash": {
			useClash: () => ({ mutateVersion: () => refreshed.push("version") }),
			useClashInfo: () => ({ invalidateClashConfig: () => refreshed.push("config") }),
		},
		"@/services/notice-service": { showNotice: {
			error: (...args) => notices.push(["error", ...args]),
			success: (...args) => notices.push(["success", ...args]),
		} },
		dayjs: {}, "@/services/query-client": {}, "@/utils/core-config": {},
	};
	function load(source) {
		const exports = {};
		runInNewContext(source, {
			exports, setTimeout: (fn) => fn(),
			require(name) {
				assert.ok(name in modules, `Unexpected import: ${name}`);
				return modules[name];
			},
		});
		return exports;
	}
	const { handleNoticeMessage } = load(notifications);
	modules["@tauri-apps/api/core"] = {
		async invoke(name, args) {
			calls.push([name, { ...args }]);
			if (failure instanceof Error) throw failure;
			const error = allowed.includes(args.clashCore) ? failure : "Invalid clash core";
			handleNoticeMessage(error ? "config_core::change_error" : "config_core::change_success", error ?? args.clashCore);
			return error;
		},
	};
	modules["@/services/cmds"] = load(commands);
	renderToStaticMarkup(jsx.jsx(load(viewer).ClashCoreViewer, {}));
	return { rows, calls, notices, refreshed };
}

test("release and alpha match the native allowlist, including legacy and default selection", async () => {
	assert.deepEqual(allowed?.toSorted(), [stable, alpha].sort());
	for (const [saved, selected] of [
		[undefined, 0], ["", 0], ["verge-mihomo", 0], ["verge-mihomo-alpha", 1],
		[stable, 0], [alpha, 1],
	]) {
		const f = fixture(saved);
		assert.deepEqual(f.rows.map((row) => row.selected), [selected === 0, selected === 1]);
		await f.rows[selected].onClick();
		assert.deepEqual(f.calls, []);
		assert.deepEqual(f.refreshed, []);
	}
});

for (const [from, to, target] of [[stable, alpha, 1], [alpha, stable, 0]]) {
	test(`switch to ${to} without disconnecting first, then refresh`, async () => {
		const f = fixture(from);
		await Promise.all([f.rows[target].onClick(), f.rows[target].onClick()]);
		assert.deepEqual(f.calls, [["change_clash_core", { clashCore: to }]]);
		assert.deepEqual(f.notices, [["success", "settings.feedback.notifications.clash.changeSuccess", to]]);
		assert.deepEqual(f.refreshed.sort(), ["config", "verge", "version"]);
	});
}

test("a returned error is shown only by the native notification handler", async () => {
	const f = fixture(stable, "restart failed");
	await f.rows[1].onClick();
	assert.deepEqual(f.calls, [["change_clash_core", { clashCore: alpha }]]);
	assert.deepEqual(f.notices, [["error", "settings.feedback.notifications.clash.changeFailed", "restart failed"]]);
	assert.deepEqual(f.refreshed, []);
});

test("a rejected IPC call is reported directly by the viewer", async () => {
	const error = new Error("IPC unavailable");
	const f = fixture(alpha, error);
	await f.rows[0].onClick();
	assert.deepEqual(f.notices, [["error", error]]);
	assert.deepEqual(f.refreshed, []);
});
