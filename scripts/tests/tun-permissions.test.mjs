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
const installer = compile("hooks/use-service-installer.ts");
const uninstaller = compile("hooks/use-service-uninstaller.ts");
const home = compile("pages/home.tsx");
const settings = compile("components/shared/proxy-control-switches.tsx");

async function toggle(page, {
	enabled = false, admin = false, ready = false, serviceMode = false, platform = "windows",
	remove = false, install = false, registered, freshRegistration = registered, probeFailure = false,
	confirm = true, failure, refusal, installFailure, stopFailure, restartFailure,
	liveMode = serviceMode ? "Service" : "Sidecar", snapshot,
} = {}) {
	const calls = [];
	const notices = [];
	const invalidated = [];
	const runtime = { tun: { enable: enabled } };
	const notice = (...args) => notices.push(args.map((arg) => arg?.message ?? arg).join(" "));
	const empty = () => null;
	const container = ({ children }) => children;
	let control, trash, wrench, registrationQuery;
	const systemState = {
		isTunModeAvailable: admin || ready, isServiceOk: ready, isAdminMode: admin, isServiceMode: serviceMode,
		mutateSystemState: async () => { calls.push("refresh"); },
	};
	const modules = {
		react, "react/jsx-runtime": jsx, ahooks: { useLockFn },
		"react-i18next": { useTranslation: () => ({ t: (key) => key }) },
		"@mui/icons-material": new Proxy({}, { get: (_, name) => ["DeleteForeverRounded", "BuildRounded"].includes(name) ? name : empty }),
		"@tauri-apps/plugin-dialog": { ask: async () => { calls.push("confirm"); return confirm; } },
		"@tanstack/react-query": {
			useQuery: (options) => {
				registrationQuery = options;
				return {
					data: options.enabled ? registered : undefined,
					refetch: async () => {
						try {
							return { data: await options.queryFn(), isError: false };
						} catch {
							// React Query can retain stale data when a refetch fails.
							return { data: registered, isError: true };
						}
					},
				};
			},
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
			if (props.icon === "BuildRounded") wrench = props;
			return null;
		}, Switch: (props) => { control = props; return null; } },
		"@/components/setting/mods/sysproxy-viewer": { SysproxyViewer: empty },
		"@/components/setting/mods/tun-viewer": { TunViewer: empty },
		"@/hooks/use-home-routes": { useHomeRoutes: () => ({ routeOptions: [], groupOptions: [] }) },
		"@/hooks/use-traffic-data": { useTrafficData: () => ({ response: {} }) },
		"@/hooks/use-system-proxy-state": { useSystemProxyState: () => ({}) },
		"@/hooks/use-system-state": { useSystemState: () => systemState },
		"./use-system-state": { useSystemState: () => systemState },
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
		"@/providers/app-data-context": { useAppData: () => ({ clashConfig: runtime, refreshClashConfig: async () => snapshot ?? { data: runtime } }) },
		"@/services/api": {}, "@/services/cmds": {
			getRunningMode: async () => { calls.push("owner"); return liveMode; },
			serviceRegistered: async () => {
				calls.push("rescan");
				if (probeFailure) throw new Error("Service registration unavailable");
				return freshRegistration;
			},
			installService: async () => {
				calls.push("install");
				if (installFailure) throw installFailure;
				freshRegistration = true;
			},
			stopCore: async () => {
				calls.push("stop");
				if (stopFailure) throw stopFailure;
			},
			restartCore: async () => {
				calls.push("restart");
				if (restartFailure) throw restartFailure;
			},
			uninstallService: async () => {
				calls.push("uninstall");
				if (refusal) throw refusal;
				freshRegistration = false;
			},
		}, "@/services/bluelayer": { useBluelayerState: () => ({}) },
		"@/services/query-client": { queryClient: { invalidateQueries: async ({ queryKey }) => {
			invalidated.push([...queryKey]);
		} } },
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
	modules["@/hooks/use-service-installer"] = load(installer);
	modules["@/hooks/use-service-uninstaller"] = load(uninstaller);
	renderToStaticMarkup(jsx.jsx(load(page).default, { label: "settings.sections.system.toggles.tunMode" }));
	if (remove || install) {
		const button = remove ? trash : wrench;
		button?.onClick?.();
		button?.onClick?.(); // A double click must not submit the operation twice.
	} else if (!control.disabled) {
		if (page === home) control.onClick();
		else control.onChange({}, !enabled);
	}
	await setImmediate();
	return { calls, notices, trash, wrench, invalidated, registrationQuery, disabled: control.disabled };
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
	const result = await toggle(settings, { admin: true, failure: "模拟服务拒绝" });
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
	assert.deepEqual(calls, ["confirm", "rescan", "uninstall", "refresh", "rescan"]);
	assert.ok(notices.some(text => text.endsWith("uninstallSuccess")));
});

test("Windows closes active TUN before a single native handover, preserving the system proxy", async () => {
	const { calls } = await toggle(settings, { remove: true, enabled: true, ready: true, registered: true });
	assert.deepEqual(calls, ["confirm", "rescan", { enable_tun_mode: false }, "uninstall", "refresh", "rescan"]);
});

test("Windows without admin rights offers installation but cannot remove a missing service", async () => {
	const { calls, trash, wrench } = await toggle(settings, { remove: true, registered: false });
	assert.equal(trash["aria-disabled"], true);
	assert.match(trash.title, /未安装/);
	assert.equal(typeof wrench.onClick, "function");
	assert.deepEqual(calls, []);
});

test("Windows admin without a service can install from the wrench instead of a disabled trash icon", async () => {
	const { calls, trash, wrench } = await toggle(settings, { admin: true, registered: false, install: true });
	assert.equal(trash, undefined);
	assert.match(wrench.title, /管理员.*未安装.*安装/);
	assert.equal(wrench.disabled, false);
	assert.deepEqual(calls, ["install", "restart", "refresh", "refresh", "rescan"]);
});

test("Windows admin running TUN must confirm before service installation restarts the core", async () => {
	const running = { admin: true, registered: false, enabled: true, install: true };
	const cancelled = await toggle(settings, { ...running, confirm: false });
	assert.equal(cancelled.trash, undefined);
	assert.equal(cancelled.wrench.disabled, false);
	assert.deepEqual(cancelled.calls, ["confirm", "refresh", "rescan"]);
	const confirmed = await toggle(settings, running);
	assert.deepEqual(confirmed.calls, ["confirm", "install", "restart", "refresh", "refresh", "rescan"]);
});

test("Windows rechecks registration after confirmation and preserves TUN on disappearance or query failure", async () => {
	for (const [probe, expected] of [
		[{ freshRegistration: false }, /未检测到.*无需卸载/],
		[{ probeFailure: true }, /无法确认.*取消卸载/],
	]) {
		const result = await toggle(settings, {
			remove: true, registered: true, ready: true, enabled: true, ...probe,
		});
		assert.deepEqual(result.calls, ["confirm", "rescan", "refresh", "rescan"]);
		assert.equal(result.notices.length, 1);
		assert.match(result.notices[0], expected);
	}
});

test("Windows IPC or service launch overrides stale negative registration only after a fresh SCM check", async () => {
	for (const state of [{ ready: true }, { serviceMode: true }]) {
		const { calls, trash, wrench } = await toggle(settings, {
			remove: true, registered: false, freshRegistration: true, enabled: true, admin: true, ...state,
		});
		assert.equal(wrench, undefined);
		assert.equal(trash["aria-disabled"], false);
		assert.deepEqual(calls, ["confirm", "rescan", { enable_tun_mode: false }, "uninstall", "refresh", "rescan"]);
	}
});

test("Desktop settings revalidate service registration on focus and when IPC or the running mode changes", async () => {
	for (const platform of ["windows", "linux", "macos"]) {
		const query = async (state) => (await toggle(settings, { platform, remove: true, confirm: false, ...state })).registrationQuery;
		const missing = await query({});
		assert.equal(missing.enabled, true);
		assert.equal(missing.refetchOnWindowFocus, "always");
		assert.equal(missing.queryKey[0], "serviceRegistered");
		assert.notDeepEqual((await query({ ready: true })).queryKey, missing.queryKey);
		assert.notDeepEqual((await query({ serviceMode: true })).queryKey, missing.queryKey);
	}
});

test("Desktop TUN changes and failures invalidate service availability and registration", async () => {
	for (const platform of ["windows", "linux", "macos"]) {
		for (const state of [{}, { enabled: true }, { failure: "模拟服务拒绝" }]) {
			const { invalidated } = await toggle(settings, { platform, admin: true, ...state });
			assert.deepEqual(invalidated, [["getSystemProxy"], ["getAutotemProxy"], ["getSystemState"], ["serviceRegistered"]]);
		}
	}
});

test("Desktop settings report an installation error only once and refresh both states", async () => {
	for (const platform of ["windows", "linux", "macos"]) {
		const result = await toggle(settings, { platform, install: true, registered: false, installFailure: "安装失败" });
		assert.deepEqual(result.calls, ["install", "refresh", "rescan"]);
		assert.equal(result.notices.filter(text => text === "安装失败").length, 1);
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
	const remove = (options = {}) => toggle(settings, { platform, remove: true, registered: true, ...options });

	test(platform + " exposes a stopped service for removal without granting TUN privileges", async () => {
		const { calls, trash, disabled } = await remove();
		assert.equal(disabled, true);
		assert.equal(trash["aria-disabled"], false);
		assert.deepEqual(calls, ["rescan", "owner", "uninstall", "refresh", "rescan"]);
	});

	test(platform + " shows the install action for administrators with no registered service", async () => {
		const result = await remove({ registered: false, admin: true });
		assert.equal(result.trash, undefined);
		assert.equal(result.wrench.disabled, false);
		assert.equal(typeof result.wrench.onClick, "function");
		assert.deepEqual(result.calls, []);
	});

	test(platform + " preserves active TUN on a failed registration check or a disappeared service", async () => {
		for (const probe of [{ freshRegistration: false }, { probeFailure: true }]) {
			const result = await remove({ enabled: true, serviceMode: true, ...probe });
			assert.deepEqual(result.calls, ["rescan", "refresh", "rescan"]);
			assert.equal(result.notices.length, 1);
			assert.ok(!result.notices[0].endsWith("Success"));
		}
	});

	test(platform + " uses fresh registration and live ownership when cached service information is stale", async () => {
		for (const cached of [{ ready: true }, { serviceMode: true }]) {
			const result = await remove({
				...cached, admin: true, enabled: true, registered: false, freshRegistration: true, liveMode: "Sidecar",
			});
			assert.equal(result.trash["aria-disabled"], false);
			assert.equal(result.wrench, undefined);
			assert.deepEqual(result.calls, ["rescan", "owner", "uninstall", "refresh", "rescan"]);
		}
	});

	test(platform + " closes TUN and confirms the service-owned core was stopped before removal", async () => {
		const result = await remove({ enabled: true, ready: true, liveMode: "Service" });
		assert.deepEqual(result.calls, [
			"rescan", "owner", { enable_tun_mode: false }, "stop", "uninstall", "restart", "refresh", "rescan",
		]);
		assert.equal(result.notices.filter(text => text.endsWith("uninstallSuccess")).length, 1);
	});

	test(platform + " never stops or removes a service when the core does not confirm TUN is off", async () => {
		for (const snapshot of [{ data: { tun: { enable: true } } }, { data: { mode: "rule" } }, { data: { tun: {} } }]) {
			const result = await remove({ enabled: true, serviceMode: true, snapshot });
			assert.deepEqual(result.calls, ["rescan", "owner", { enable_tun_mode: false }, "refresh", "rescan"]);
			assert.match(result.notices.at(-1), /未确认.*关闭/);
		}
	});

	test(platform + " allows unconfigured TUN only with a valid current snapshot and no pending disable", async () => {
		for (const data of [{ mode: "rule" }, { mode: "rule", tun: {} }, { mode: "rule", tun: null }]) {
			const result = await remove({ serviceMode: true, snapshot: { data } });
			assert.deepEqual(result.calls, ["rescan", "owner", "stop", "uninstall", "restart", "refresh", "rescan"]);
		}
		for (const snapshot of [{}, { isError: true, data: { mode: "rule" } }, { data: { tun: { enable: true } } }]) {
			const result = await remove({ serviceMode: true, snapshot });
			assert.deepEqual(result.calls, ["rescan", "owner", "refresh", "rescan"]);
			assert.match(result.notices.at(-1), /未确认.*关闭/);
		}
	});

	test(platform + " recovers only after an acknowledged stop and reports failures without a false success", async () => {
		for (const [errors, steps, message] of [
			[{ stopFailure: "stop failed" }, ["stop"], "stop failed"],
			[{ refusal: "denied" }, ["stop", "uninstall", "restart"], "denied"],
			[{ restartFailure: "restart failed" }, ["stop", "uninstall", "restart"], "restart failed"],
			[{ refusal: "denied", restartFailure: "restart failed" }, ["stop", "uninstall", "restart"], "denied\nrestart failed"],
		]) {
			const result = await remove({ serviceMode: true, ...errors });
			assert.deepEqual(result.calls, ["rescan", "owner", ...steps, "refresh", "rescan"]);
			assert.deepEqual(result.notices.filter(text => !text.startsWith("settings.statuses.")), [message]);
		}
	});
}
