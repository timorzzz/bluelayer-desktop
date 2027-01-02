import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";

import { useLockFn } from "ahooks";
import * as react from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

function compile(fileName) {
	const source = readFileSync(new URL(`../../src/${fileName}`, import.meta.url), "utf8");
	return ts.transpileModule(source, {
		fileName,
		compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
	}).outputText;
}

const hook = compile("hooks/use-tun-mode.ts");
const uninstaller = compile("hooks/use-service-uninstaller.ts");
const home = compile("pages/home.tsx");
const settings = compile("components/shared/proxy-control-switches.tsx");

async function toggle(page, {
	enabled = false, available = false, failure, platform = "windows",
	remove = false, registered, ready = false, confirm = true, refusal,
} = {}) {
	const calls = [];
	const notices = [];
	const runtime = { tun: { enable: enabled } };
	const notice = (...args) => notices.push(args.map((arg) => arg?.message ?? arg).join(" "));
	const empty = () => null;
	const container = ({ children }) => children;
	let control, trash;
	const systemState = {
		isTunModeAvailable: available, isServiceOk: ready,
		mutateSystemState: async () => { calls.push("refresh"); },
	};
	const modules = {
		react, "react/jsx-runtime": jsx, ahooks: { useLockFn },
		"react-i18next": { useTranslation: () => ({ t: (key) => key }) },
		"@mui/icons-material": new Proxy({}, { get: (_, name) => name === "DeleteForeverRounded" ? name : empty }),
		"@tauri-apps/plugin-dialog": { ask: async () => { calls.push("confirm"); return confirm; } },
		"@tanstack/react-query": {
			useQuery: ({ enabled: active }) => ({
				data: active ? registered : undefined,
				refetch: async () => { calls.push("rescan"); },
			}),
		},
		"@mui/material": {
			Box: (props) => {
				if (props.children === "虚拟网卡") control = props;
				return props.children;
			},
			Button: empty, IconButton: empty, Stack: container, Tooltip: empty, Typography: empty,
			alpha: empty, useTheme: () => ({ palette: { success: { main: "#008800" } } }),
		},
		"@/components/base": { BasePage: container, TooltipIcon: (props) => {
			if (props.icon === "DeleteForeverRounded") trash = props;
			return null;
		}, Switch: (props) => { control = props; return null; } },
		"@/components/setting/mods/sysproxy-viewer": { SysproxyViewer: empty },
		"@/components/setting/mods/tun-viewer": { TunViewer: empty },
		"@/hooks/use-home-routes": { useHomeRoutes: () => ({ routeOptions: [], groupOptions: [] }) },
		"@/hooks/use-traffic-data": { useTrafficData: () => ({ response: {} }) },
		"@/hooks/use-system-proxy-state": { useSystemProxyState: () => ({}) },
		"@/hooks/use-system-state": { useSystemState: () => systemState },
		"./use-system-state": { useSystemState: () => systemState },
		"@/hooks/use-service-installer": { useServiceInstaller: () => ({ installServiceAndRestartCore: () => calls.push("install") }) },
		"@/hooks/use-verge": {
			useVerge: () => ({
				verge: { enable_tun_mode: enabled, enable_system_proxy: true },
				async patchVerge(patch) {
					calls.push({ ...patch });
					if (failure) throw failure;
					runtime.tun.enable = patch.enable_tun_mode;
				},
			}),
		},
		"@/providers/app-data-context": { useAppData: () => ({ clashConfig: runtime, refreshClashConfig: async () => ({ data: runtime }) }) },
		"@/services/api": {}, "@/services/cmds": {
			stopCore: async () => { calls.push("stop"); },
			restartCore: async () => { calls.push("restart"); },
			uninstallService: async () => {
				calls.push("uninstall");
				if (refusal) throw refusal;
			},
		}, "@/services/bluelayer": { useBluelayerState: () => ({}) },
		"@/services/query-client": { queryClient: { invalidateQueries: async () => {} } },
		"@/services/notice-service": { showNotice: { info: notice, error: notice, success: notice } },
		"@/utils/get-system": { __esModule: true, default: () => platform },
		"@/utils/home-route-group": { formatHomeGroupName: () => "" },
	};
	function load(code) {
		const exports = {};
		runInNewContext(code, { exports, require: (name) => modules[name] });
		return exports;
	}
	modules["@/hooks/use-tun-mode"] = load(hook);
	modules["@/hooks/use-service-uninstaller"] = load(uninstaller);
	renderToStaticMarkup(jsx.jsx(load(page).default, { label: "settings.sections.system.toggles.tunMode" }));
	if (remove) {
		trash?.onClick?.();
		trash?.onClick?.(); // A double click must not submit the operation twice.
		await setImmediate();
		return { calls, notices, trash };
	}
	if (!control.disabled) {
		if (page === home) control.onClick();
		else control.onChange({}, !enabled);
		await setImmediate();
	}
	return { calls, notices, disabled: control.disabled };
}

for (const [name, page] of [["home", home], ["settings", settings]]) {
	test(`Windows ${name} gives service and admin instructions without installing or enabling TUN`, async () => {
		const result = await toggle(page);
		assert.deepEqual(result.calls, []);
		assert.equal(result.notices.length, 1);
		assert.match(result.notices[0], /设置.*虚拟网卡模式.*扳手.*安装.*管理员/);
	});

	test(`Windows ${name} can disable TUN after losing privileges`, async () => {
		const result = await toggle(page, { enabled: true });
		assert.deepEqual(result.calls, [{ enable_tun_mode: false }]);
		assert.deepEqual(result.notices, []);
	});
}

test("Windows settings shows the native TUN failure exactly once", async () => {
	const result = await toggle(settings, { available: true, failure: "模拟服务拒绝" });
	assert.deepEqual(result.calls, [{ enable_tun_mode: true }]);
	assert.equal(result.notices.length, 1);
	assert.match(result.notices[0], /模拟服务拒绝/);
});

test("non-Windows settings still disables the switch when TUN is unavailable", async () => {
	const result = await toggle(settings, { platform: "linux" });
	assert.equal(result.disabled, true);
	assert.deepEqual(result.calls, []);
});

test("Windows can remove a registered service even without an IPC listener", async () => {
	const { calls, notices, trash } = await toggle(settings, { remove: true, registered: true });
	assert.match(trash.title, /卸载.*虚拟网卡服务/);
	assert.deepEqual(calls, ["confirm", "uninstall", "refresh", "rescan"]);
	assert.ok(notices.some(text => text.endsWith("uninstallSuccess")));
});

test("Windows closes active TUN before a single native handover, preserving the system proxy", async () => {
	const { calls } = await toggle(settings, { remove: true, enabled: true, ready: true, registered: true, available: true });
	assert.deepEqual(calls, ["confirm", { enable_tun_mode: false }, "uninstall", "refresh", "rescan"]);
});

test("Windows without service explains the inactive icon even for administrators", async () => {
	for (const available of [false, true]) {
		const { calls, trash } = await toggle(settings, { remove: true, registered: false, available });
		assert.equal(trash["aria-disabled"], true);
		assert.match(trash.title, /未安装/);
		assert.deepEqual(calls, []);
	}
});

test("Windows cancellation leaves TUN and service untouched", async () => {
	const { calls } = await toggle(settings, { remove: true, registered: true, confirm: false, enabled: true });
	assert.deepEqual(calls, ["confirm", "refresh", "rescan"]);
});

test("Windows aborts on disable failure and never reports a refused uninstall as successful", async () => {
	for (const error of [{ failure: "关闭失败" }, { refusal: "取消授权" }]) {
		const { calls, notices } = await toggle(settings, { remove: true, registered: true, enabled: true, ...error });
		assert.equal(calls.includes("uninstall"), !!error.refusal);
		assert.deepEqual(calls.slice(-2), ["refresh", "rescan"]);
		assert.equal(notices.filter(text => text === (error.failure || error.refusal)).length, 1);
		assert.ok(!notices.some(text => text.endsWith("Success")));
	}
});

for (const platform of ["linux", "macos"]) {
	test(platform + " retains its existing service visibility and stop/remove/restart sequence", async () => {
		assert.equal((await toggle(settings, { remove: true, platform })).trash, undefined);
		const { calls } = await toggle(settings, { remove: true, platform, ready: true, available: true });
		assert.deepEqual(calls.slice(0, 3), ["stop", "uninstall", "restart"]);
		assert.ok(!calls.includes("rescan"));
	});
}
