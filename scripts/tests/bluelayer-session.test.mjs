import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { test } from "node:test";
import * as diagnostic from "../../src/utils/bluelayer-diagnostics.ts";
import { parseV1Payload } from "../../src/utils/bluelayer-payload.ts";
import * as checkout from "../../src/utils/panel-checkout.ts";

const require = createRequire(new URL("../../package.json", import.meta.url));
const ts = require("typescript");
const serviceSrc = readFileSync(
	new URL("../../src/services/bluelayer.ts", import.meta.url),
	"utf8",
);
const code = ts.transpileModule(serviceSrc, {
	compilerOptions: {
		module: ts.ModuleKind.CommonJS,
		target: ts.ScriptTarget.ES2022,
	},
}).outputText;
const selectionCode = ts.transpileModule(
	readFileSync(new URL("../../src/services/managed-selection.ts", import.meta.url), "utf8"),
	{ compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
const key = "bluelayer_session_v1";
const syncKey = "bluelayer_subscription_cache_v1";
const day = 24 * 60 * 60 * 1000;
const user = {
	class: 1,
	class_expire: "2099-12-31 23:59:59",
	pc_sub: "/subscription/test",
	username: "fixture",
};
const panel = "https://panel.example.test";
const existing = {
	username: "fixture",
	cookie: "session=test",
	panelIndex: 0,
	createdAt: Date.now(),
	userInfo: user,
};
const ok = (v) => ({ status: 200, headers: [], text: JSON.stringify(v) });
const gate = () => Promise.withResolvers();
function boot(stored, storage, native = { active: false }) {
	native.checkouts ??= [];
	native.closed ??= [];
	const map = storage ?? new Map([
		[
			"bluelayer_login_config_cache_v1",
			JSON.stringify({ value: { panels: [panel] }, savedAt: Date.now() }),
		],
	]);
	if (stored) map.set(key, JSON.stringify(stored));
	let resets = 0, fetches = 0, activated = 0, clears = 0, probes = 0;
	const options = {
		onInfo: () => ok({ code: 200, data: user }),
		onLogin: () => user,
		nav: { login: {}, nav: [] },
		loaded: [],
		diagnostics: [],
		selections: [],
		latencyResets: 0,
		resetQueries: [],
		windowArgs: [],
		windowCount: 0,
		queries: [],
		requests: [],
	};
	const cmds = {
		async encryptLocalData(s) {
			return Buffer.from(s).toString("base64");
		},
		async decryptLocalData(s) {
			return Buffer.from(s, "base64").toString();
		},
		async bluelayerHttpText({ url, method, body, headers }) {
			const path = new URL(url).pathname;
			options.requests.push(path);
			if (path === "/payment/status") {
				options.lastStatus = { url, method, body, cookie: headers.Cookie };
				return options.onStatus();
			}
			if (path === "/v1/config") return ok(options.nav);
			if (path === "/v1/login")
				return {
					...ok({ code: 200, data: options.onLogin() }),
					headers: [["Set-Cookie", "session=test; Path=/"]],
				};
			if (path === "/v1/userinfo") return options.onInfo();
			if (path === "/v1/logout") return ok({ code: 200 });
			throw new Error("unexpected fixture request");
		},
		async patchVergeConfig(config) {
			assert.equal(config.enable_tun_mode, false);
			assert.equal(config.enable_system_proxy, false);
			resets++;
		},
		async hasManagedSubscription() {
			probes++;
			await options.onProbe?.();
			return native.active;
		},
		async takeLightweightResume() {
			const pending = native.resumePending;
			native.resumePending = false;
			return pending && native.active ? native.sessionKey : null;
		},
		async clearManagedSubscription() {
			native.sessionKey = null;
			native.resumePending = false;
			native.request = null;
			native.active = false;
			clears++;
		},
		async loadManagedSubscription(url, sessionKey) {
			const request = native.request = Symbol();
			options.loaded.push(url);
			fetches++;
			if (options.rejectLoad) throw new Error("native rejected " + url);
			if (options.notice) return "notice";
			if (options.onActivate) await options.onActivate();
			if (native.request !== request) throw new Error("cancelled");
			native.active = true;
			if (native.sessionKey !== sessionKey) native.resumePending = false;
			native.sessionKey = sessionKey;
			activated++;
			return "ready";
		},
		async getMihomoProxies() {
			if (options.onProxies) return options.onProxies();
			return { proxies: { fixture: { type: "Socks5" } } };
		},
		async writeBluelayerDiagnostic(record) { options.diagnostics.push(record); },
		async openBluelayerPanelWindow(...args) {
			options.windowCount++;
			options.windowArgs = args;
			await options.onOpen?.();
			const request = args[5];
			if (!request) return null;
			const label = "checkout-" + options.windowCount;
			native.checkouts.push({ ...request, label, receipt: null });
			return label;
		},
		async getBluelayerCheckouts(owner) {
			return native.checkouts.filter(c => c.owner === owner).map(c => ({ ...c }));
		},
		async finishBluelayerCheckout(owner, label, receipt) {
			const i = native.checkouts.findIndex(c =>
				c.owner === owner && c.label === label && c.receipt === receipt);
			if (i < 0) return false;
			native.closed.push(...native.checkouts.splice(i, 1));
			return true;
		},
		async cancelBluelayerCheckouts(owner) {
			native.checkouts = native.checkouts.filter(c => c.owner !== owner);
		},
	};
	const localStorage = {
		getItem: (k) => map.get(k) ?? null,
		setItem: (k, v) => map.set(k, v),
		removeItem: (k) => map.delete(k),
		get length() { return map.size; },
		key: (index) => [...map.keys()][index],
	};
	const selection = {};
	runInNewContext(selectionCode, { exports: selection, localStorage, crypto, TextEncoder, JSON });
	const mods = {
		"@/services/managed-selection": selection,
		"tauri-plugin-mihomo-api": {
			selectNodeForGroup: async (group, node) => options.selections.push([group, node]),
		},
		react: {},
		"@/services/cmds": cmds,
		"@/services/route-latency": { __esModule: true, default: { reset() { options.latencyResets++; } } },
		"@/services/query-client": {
			queryClient: {
				cancelQueries: async () => {},
				invalidateQueries: async ({ queryKey }) => options.queries.push(queryKey[0]),
				resetQueries: async ({ queryKey }) => options.resetQueries.push(queryKey[0]),
			},
		},
		"@/utils/bluelayer-diagnostics": diagnostic,
		"@/utils/bluelayer-payload": { parseV1Payload },
		"@/utils/panel-checkout": checkout,
		"@root/package.json": { version: "1.0.6" },
	};
	const events = new Map(), timers = new Map();
	let timerId = 0;
	const window = {
		addEventListener: (event, callback) => events.set(event, callback),
		removeEventListener: (event) => events.delete(event),
		setTimeout(callback, ms) { timers.set(++timerId, { callback, ms }); return timerId; },
		clearTimeout: (id) => timers.delete(id),
	};
	const mod = { exports: {} };
	runInNewContext(code, {
		module: mod,
		exports: mod.exports,
		require: (name) => {
			assert(name in mods);
			return mods[name];
		},
		localStorage,
		window,
		document: { ...window, visibilityState: "visible" },
		Error,
		SyntaxError,
		AggregateError,
		Promise,
		crypto,
		TextEncoder,
		JSON,
		Date,
		Headers,
		URL,
		URLSearchParams,
		navigator: { onLine: true },
		performance,
		setTimeout,
		clearTimeout,
		console,
	});
	return {
		svc: mod.exports,
		native, selection, events, timers, map, options,
		stats: () => ({ fetches, activated, resets, clears, probes, active: native.active }),
	};
}

test("paid login activates exactly once, stores encrypted session and hashes the subscription URL", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	assert.equal(x.stats().fetches, 1);
	assert.equal(x.stats().activated, 1);
	assert.ok(!x.map.get(key).includes("session=test"));
	assert.ok(
		!x.map
			.get("bluelayer_subscription_cache_v1")
			.includes("/subscription/test"),
	);
	await x.svc.refreshBluelayerSubscription();
	assert.equal(x.stats().activated, 2);
});
test("latency snapshots expire on active subscription replacement and logout", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const initial = x.options.latencyResets;
	assert.ok(initial > 0);
	await x.svc.refreshBluelayerSubscription();
	assert.equal(x.options.latencyResets, initial + 1);
	await x.svc.logoutBluelayer();
	assert.ok(x.options.latencyResets > initial + 1);
});
test("startup transport failure preserves the migrated legacy session and running proxy", async () => {
	const x = boot(existing);
	x.options.onInfo = () => {
		throw new Error("bluelayer_http:timeout");
	};
	await x.svc.bootstrapBluelayer();
	assert.ok(x.map.has(key));
	assert.equal(x.stats().resets, 0);
	assert.ok(x.svc.getBluelayerState().authenticated);
	assert.ok(x.svc.getBluelayerState().restoreWarning);
});
test("explicit unauthenticated userinfo during restore signs out and removes the profile", async () => {
	const x = boot(existing);
	x.options.onInfo = () => ok({ code: 401 });
	await x.svc.bootstrapBluelayer();
	assert.ok(!x.map.has(key));
	assert.equal(x.stats().resets, 1);
	assert.ok(!x.svc.getBluelayerState().authenticated);
});
for (const switchAccount of [false, true])
	test(
		"late userinfo cannot overwrite logout, switch=" + switchAccount,
		async () => {
			const x = boot(existing);
			await x.svc.bootstrapBluelayer();
			const started = gate(),
				response = gate();
			x.options.onInfo = () => {
				started.resolve();
				return response.promise;
			};
			const request = x.svc.refreshBluelayerSubscription();
			await started.promise;
			await x.svc.logoutBluelayer();
			if (switchAccount) await x.svc.loginBluelayer("account-B", "fake");
			response.resolve(ok({ code: 200, data: user }));
			await assert.rejects(request);
			assert.equal(
				x.svc.getBluelayerState().session?.username,
				switchAccount ? "account-B" : undefined,
			);
			assert.equal(x.stats().active, switchAccount);
		},
	);
test("missing nav opens the same-site fallback and external navigation receives no panel cookie", async () => {
	const a = boot();
	a.options.nav = { login: {} };
	await a.svc.loginBluelayer("fixture", "fake");
	await a.svc.openSupportPage();
	assert.equal(a.options.windowArgs[0], panel + "/user/shop");
	assert.equal(a.options.windowArgs[2], "session=test");
	const b = boot();
	b.options.nav = {
		nav: [{ desc: "客服", link: "https://help.example.test/" }],
	};
	await b.svc.loginBluelayer("fixture", "fake");
	await b.svc.openSupportPage();
	assert.equal(b.options.windowArgs[0], "https://help.example.test/");
	assert.equal(b.options.windowArgs[2], undefined);
});
for (const [action, page, path] of [
	["openRechargePage", "recharge", "/user/code"],
	["openPurchasePage", "purchase", "/user/shop"],
	["openSupportPage", "support", "/help"],
	["openInvitePage", "invite", "/user/invite"],
]) {
	test(`${page} shows progress before resolution and waits for the native window`, async () => {
		const { svc, options } = boot();
		options.nav = { nav: [{ desc: "联系客服", link: "/help" }] };
		await svc.loginBluelayer("fixture", "fake");
		const started = gate(), shown = gate();
		options.onOpen = () => {
			started.resolve();
			return shown.promise;
		};
		const opening = svc[action]();
		assert.equal(svc.getBluelayerState().panel.page, page);
		assert.equal(svc.getBluelayerState().panel.status, "loading");
		await started.promise;
		await svc.openInvitePage();
		svc.dismissPanelError();
		assert.equal(options.windowCount, 1);
		assert.equal(options.windowArgs[0], panel + path);
		assert.equal(options.windowArgs[2], "session=test");
		assert.equal(options.windowArgs[3], panel);
		assert.equal(options.windowArgs[4], page === "support" ? "support" : "account");
		assert.equal(svc.getBluelayerState().panel.status, "loading");
		shown.resolve();
		await opening;
		assert.equal(svc.getBluelayerState().panel, null);
	});
}

test("a panel failure can be dismissed or retried without exposing the native error", async () => {
	const { svc, options } = boot();
	await svc.loginBluelayer("fixture", "fake");
	options.onOpen = () => { throw new Error("sensitive error details"); };
	await svc.openPurchasePage();
	assert.equal(svc.getBluelayerState().panel.status, "failed");
	assert.doesNotMatch(JSON.stringify(svc.getBluelayerState().panel), /sensitive/);
	svc.dismissPanelError();
	assert.equal(svc.getBluelayerState().panel, null);
	await svc.openSupportPage();
	const failed = svc.getBluelayerState().panel;
	options.onOpen = undefined;
	await svc.openPanelPage(failed.page);
	assert.equal(options.windowCount, 3);
	assert.equal(svc.getBluelayerState().panel, null);
});

test("logout during link resolution cannot open a window for the previous session", async () => {
	const { svc, options } = boot();
	await svc.loginBluelayer("fixture", "fake");
	const pending = svc.openRechargePage();
	await Promise.all([pending, svc.logoutBluelayer()]);
	assert.equal(options.windowCount, 0);
	assert.equal(svc.getBluelayerState().panel, null);
});

for (const [action, page, path] of [
	["openRegisterPage", "register", "/auth/register"],
	["openForgotPasswordPage", "forgotPassword", "/password/reset"],
]) {
	test(`${page} shows progress on the login screen until the public form is ready`, async () => {
		const { svc, options } = boot();
		const started = gate(), shown = gate();
		options.onOpen = () => {
			started.resolve();
			return shown.promise;
		};
		const opening = svc[action]();
		assert.equal(svc.getBluelayerState().panel.page, page);
		assert.equal(svc.getBluelayerState().panel.status, "loading");
		await started.promise;
		await svc[action]();
		assert.equal(options.windowCount, 1);
		assert.deepEqual(options.windowArgs, [panel + path, "Bluelayer " + svc.panelTitles[page]]);
		assert.equal(svc.getBluelayerState().panel.status, "loading");
		shown.resolve();
		await opening;
		assert.equal(svc.getBluelayerState().panel, null);
	});

	test(`${page} retries the public form without sending even an existing session`, async () => {
		const { svc, options } = boot();
		await svc.loginBluelayer("fixture", "fake");
		options.onOpen = () => Promise.reject("panel_timeout");
		await svc[action]();
		const failed = svc.getBluelayerState().panel;
		assert.equal(failed.status, "failed");
		assert.match(failed.message, /超时/);
		assert.equal(options.windowArgs[2], undefined);
		options.onOpen = undefined;
		await svc.openPanelPage(failed.page);
		assert.equal(options.windowCount, 2);
		assert.deepEqual(options.windowArgs, [panel + path, "Bluelayer " + svc.panelTitles[page]]);
		assert.equal(svc.getBluelayerState().panel, null);
	});
}

test("SQL and ISO dates both expire and malformed dates do not admit a paid session", () => {
	const { svc } = boot();
	for (const expiry of [
		"2020-01-01 08:00:00",
		"2020-01-01T08:00:00Z",
		"2020-01-01T08:00:00+08:00",
		"bad",
	])
		assert.equal(
			svc.canUseBluelayer({ userInfo: { class: 1, class_expire: expiry } }),
			false,
		);
	assert.ok(svc.canUseBluelayer({ userInfo: user }));
});
test("notice-only subscription closes the package gate without creating a profile", async () => {
	const x = boot();
	x.options.notice = true;
	const session = await x.svc.loginBluelayer("fixture", "fake");
	assert.ok(!x.svc.canUseBluelayer(session));
	assert.equal(x.stats().active, false);
	assert.equal(x.stats().fetches, 1);
});
test("rejected native update does not reactivate or advance last successful sync", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const previous = x.map.get("bluelayer_subscription_cache_v1");
	x.options.rejectLoad = true;
	await assert.rejects(x.svc.refreshBluelayerSubscription());
	assert.equal(x.stats().activated, 1);
	assert.equal(x.map.get("bluelayer_subscription_cache_v1"), previous);
});

test("logout drains in-flight native activation before clearing the native subscription", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const started = gate(),
		finish = gate();
	x.options.onActivate = () => {
		started.resolve();
		return finish.promise;
	};
	const refresh = x.svc.refreshBluelayerSubscription();
	await started.promise;
	const logout = x.svc.logoutBluelayer();
	assert.equal(x.map.has(key), false);
	finish.resolve();
	await Promise.all([logout, assert.rejects(refresh)]);
	assert.equal(x.stats().active, false);
	assert.equal(x.map.has("bluelayer_subscription_cache_v1"), false);
	assert.equal(x.svc.getBluelayerState().authenticated, false);
});
test("server failure during manual refresh keeps the authenticated account and last good memory subscription", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const oldCache = x.map.get("bluelayer_subscription_cache_v1");
	x.options.onInfo = () => ok({ code: 500, info: "temporary server failure" });
	await assert.rejects(x.svc.refreshBluelayerSubscription());
	assert.equal(x.svc.getBluelayerState().authenticated, true);
	assert.equal(x.stats().resets, 0);
	assert.equal(x.stats().active, true);
	assert.equal(x.map.get("bluelayer_subscription_cache_v1"), oldCache);
});

test("healthy cached restore refreshes visible routes without downloading or resetting the daily clock", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const cache = x.map.get("bluelayer_subscription_cache_v1");
	x.options.queries = [];
	await x.svc.bootstrapBluelayer();
	assert.equal(x.stats().fetches, 1);
	assert.equal(x.stats().activated, 1);
	assert.equal(x.map.get("bluelayer_subscription_cache_v1"), cache);
	assert.ok(x.options.queries.includes("getProxies"));
});

test("cold launch re-downloads even within 24h and with other healthy proxies", async () => {
	const first = boot();
	await first.svc.loginBluelayer("fixture", "fake");
	const cold = boot(null, first.map);
	await cold.svc.bootstrapBluelayer();
	assert.equal(cold.stats().probes, 1);
	assert.equal(cold.stats().fetches, 1);
	assert.equal(cold.stats().activated, 1);
	assert.equal(cold.svc.getBluelayerState().restoreWarning, undefined);
});

test("a warm webview with a live managed core does not need to re-download", async () => {
	const first = boot();
	await first.svc.loginBluelayer("fixture", "fake");
	const before = first.map.get(syncKey);
	const warm = boot(null, first.map, first.native);
	await warm.svc.bootstrapBluelayer();
	assert.equal(warm.stats().probes, 1);
	assert.equal(warm.stats().fetches, 0);
	assert.equal(warm.map.get(syncKey), before);
	assert.ok(warm.options.queries.includes("getProxies"));
});

test("a warm core still serving only built-ins downloads a replacement", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	x.options.onProxies = () => ({ proxies: x.stats().activated < 2
		? { DIRECT: { type: "Direct" } }
		: { node: { type: "Socks5" } } });
	await x.svc.bootstrapBluelayer();
	assert.equal(x.stats().fetches, 2);
	assert.equal(x.stats().activated, 2);
	assert.equal(x.svc.getBluelayerState().restoreWarning, undefined);
});

test("expiry of the daily metadata forces a fresh native request", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const cache = JSON.parse(x.map.get(syncKey));
	cache.fetchedAt = Date.now() - day;
	x.map.set(syncKey, JSON.stringify(cache));
	await x.svc.bootstrapBluelayer();
	assert.equal(x.stats().fetches, 2);
	assert.ok(JSON.parse(x.map.get(syncKey)).fetchedAt > cache.fetchedAt);
});

test("a changed subscription URL must supersede a healthy in-memory subscription", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const old = JSON.parse(x.map.get(syncKey));
	x.options.onInfo = () => ok({ code: 200, data: {
		...user, pc_sub: "http://wrong.example:8080/new?token=ab%2Bcd#not-a-query",
	} });
	await x.svc.bootstrapBluelayer();
	assert.equal(x.stats().fetches, 2);
	assert.match(x.options.loaded[1], /^https:\/\/panel\.example\.test\/new\?token=ab%2Bcd&t=\d+$/);
	assert.notEqual(JSON.parse(x.map.get(syncKey)).subscriptionHash, old.subscriptionHash);
});

test("paid userinfo omitting subscription URL preserves same account login data; explicit removal is honored", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const summary = { ...user };
	delete summary.pc_sub;
	x.options.onInfo = () => ok({code: 200, data: summary});
	await x.svc.bootstrapBluelayer();
	assert.equal(x.stats().active, true);
	assert.equal(x.stats().resets, 0);
	assert.equal(x.svc.getBluelayerState().session.userInfo.pc_sub, user.pc_sub);
	x.options.onInfo = () => ok({ code: 200, data: { ...summary, pc_sub: "" } });
	await x.svc.bootstrapBluelayer();
	assert.equal(x.stats().active, false);
});

test("an expired plan never reactivates a cached profile", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	x.options.onInfo = () => ok({code: 200, data: { ...user, class_expire: "2000-01-01" }});
	await x.svc.bootstrapBluelayer();
	assert.equal(x.stats().activated, 1);
	assert.equal(x.stats().active, false);
});

test("offline restart reuses healthy native memory, never a disk profile", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	x.options.onInfo = () => { throw new Error("network timeout"); };
	await x.svc.bootstrapBluelayer();
	assert.equal(x.stats().activated, 1);
	assert.equal(x.stats().fetches, 1);
	assert.equal(x.stats().probes, 1);
	assert.ok(x.svc.getBluelayerState().authenticated);
	assert.ok(x.svc.getBluelayerState().restoreWarning);
});

test("offline cold start keeps the login but retries on reconnect without waiting a day", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const cold = boot(null, x.map);
	cold.options.onInfo = () => { throw new Error("network timeout"); };
	await cold.svc.bootstrapBluelayer();
	assert.ok(cold.svc.getBluelayerState().authenticated);
	assert.equal(cold.stats().active, false);
	assert.equal(cold.map.has(syncKey), false);
	const stop = cold.svc.startSubscriptionMaintenance();
	assert.ok([...cold.timers.values()][0].ms <= 5 * 60 * 1000);
	cold.options.onInfo = () => ok({ code: 200, data: user });
	cold.events.get("online")();
	await [...cold.timers.values()].find(timer => timer.ms === 200).callback();
	assert.equal(cold.stats().fetches, 1);
	assert.equal(cold.stats().active, true);
	assert.equal(cold.svc.getBluelayerState().restoreWarning, undefined);
	stop();
});

test("logout during a memory probe drains the old session before clearing routes", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const started = gate(), done = gate();
	x.options.onProbe = () => { started.resolve(); return done.promise; };
	const restore = x.svc.bootstrapBluelayer();
	await started.promise;
	const logout = x.svc.logoutBluelayer();
	done.resolve();
	await Promise.all([restore, logout]);
	assert.equal(x.stats().active, false);
	assert.equal(x.stats().fetches, 1);
	assert.equal(x.svc.getBluelayerState().authenticated, false);
	assert.ok(x.options.resetQueries.includes("getProxies"));
	assert.ok(x.options.resetQueries.includes("getProxyProviders"));
	assert.ok(x.options.resetQueries.includes("getRuntimeConfig"));
});

test("native activation never imports YAML into the webview or serializes unsolicited panel fields", async () => {
	const x = boot();
	const marker = "fixture-sensitive-credential";
	const unexpected = {
		"proxy-providers": { provider: { url: marker } }, proxies: [{ password: marker }],
		yaml: "proxies: [" + marker + "]", defaultProxy: marker, android_sub: [marker],
	};
	x.options.onLogin = () => ({ ...user, ...unexpected, traffic: { total: 3, used: 2, ...unexpected } });
	x.options.nav = { login: { ...unexpected, bgDesc: "hello" }, nav: [{ ...unexpected, desc: "ok" }], ...unexpected };
	x.options.onProxies = () => ({ proxies: { [marker]: { type: "Socks5", password: marker } } });
	await x.svc.loginBluelayer("fixture", "fake");
	assert.equal(x.options.loaded.length, 1);
	assert.match(x.options.loaded[0], /^https:\/\/panel\.example\.test\/subscription\/test\?t=\d+$/);
	const stored = Buffer.from(x.map.get(key), "base64").toString();
	assert.ok(!stored.includes(marker));
	assert.equal(JSON.parse(stored).userInfo.pc_sub, user.pc_sub);
	assert.ok(!JSON.stringify([...x.map]).includes(marker));
	assert.ok(!JSON.stringify(x.options.diagnostics).includes(marker));
	assert.doesNotMatch(serviceSrc, /\b(?:saveProfileFile|createProfile|patchProfilesConfig|fetchSubscriptionText|readProfileFile)\b/);
});

test("restore removes obsolete raw node names, not unrelated preferences", async () => {
	const x = boot();
	x.map.set("clash-verge-selected-proxy:uid", "private-node");
	x.map.set("clash-verge-selected-proxy-group:uid", "group");
	await x.svc.bootstrapBluelayer();
	assert.equal(x.map.has("clash-verge-selected-proxy:uid"), false);
	assert.equal(x.map.get("clash-verge-selected-proxy-group:uid"), "group");
});

test("a stale or missing login cannot inherit a live native subscription", async () => {
	for (const stored of [null, { ...existing, createdAt: Date.now() - 7 * day }]) {
		const x = boot(stored);
		x.native.active = true;
		await x.svc.bootstrapBluelayer();
		assert.equal(x.svc.getBluelayerState().authenticated, false);
		assert.equal(x.stats().active, false);
		assert.equal(x.stats().fetches, 0);
		assert.equal(x.stats().resets, 1);
	}
});

test("notice-only or revoked subscriptions clear a running account immediately", async () => {
	for (const outcome of ["notice", "free", "auth"]) {
		const x = boot();
		await x.svc.loginBluelayer("fixture", "fake");
		if (outcome === "notice") x.options.notice = true;
		if (outcome === "free") x.options.onInfo = () => ok({ code: 200, data: { ...user, class: 0 } });
		if (outcome === "auth") {
			x.options.onInfo = () => ok({ code: 403 });
			await assert.rejects(x.svc.refreshBluelayerSubscription());
		} else {
			await x.svc.refreshBluelayerSubscription();
		}
		assert.equal(x.svc.canUseBluelayer(x.svc.getBluelayerState().session), false);
		assert.equal(x.svc.getBluelayerState().authenticated, outcome !== "auth");
		assert.equal(x.stats().active, false);
		assert.equal(x.map.has(syncKey), false);
		assert.equal(x.stats().resets, 1);
		assert.equal(x.selection.currentSelectionScope(), null);
	}
});

test("direct account switch waits for old activation and cannot expose old metadata", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const started = gate(), finish = gate();
	x.options.onActivate = () => { started.resolve(); return finish.promise; };
	const refresh = x.svc.refreshBluelayerSubscription();
	await started.promise;
	x.options.onLogin = () => ({ ...user, username: "other", pc_sub: "/other" });
	const login = x.svc.loginBluelayer("other", "fake");
	assert.equal(x.map.has(syncKey), false);
	finish.resolve();
	await Promise.all([login, assert.rejects(refresh)]);
	assert.equal(x.svc.getBluelayerState().session.username, "other");
	assert.equal(x.stats().clears, 1);
	assert.equal(x.stats().active, true);
	assert.match(x.options.loaded.at(-1), /\/other\?t=/);
});

test("only digests survive a restart and only still-present selectors are restored", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const scope = x.selection.currentSelectionScope();
	for (const group of ["private-group", "GLOBAL", "missing"])
		await x.selection.rememberManagedChoice(scope, group, "private-node");
	assert.doesNotMatch(JSON.stringify([...x.map]), /private-node|private-group/);
	const cold = boot(null, x.map);
	cold.options.onProxies = () => ({ proxies: {
		"private-group": { type: "Selector", all: ["other", "private-node"], now: "other" },
		GLOBAL: { type: "Selector", all: ["other", "private-node"], now: "other" },
		missing: { type: "Selector", all: ["other"], now: "other" },
	} });
	await cold.svc.bootstrapBluelayer();
	assert.deepEqual(cold.options.selections, [["private-group", "private-node"], ["GLOBAL", "private-node"]]);
	cold.options.selections = [];
	cold.options.onInfo = () => ok({ code: 200, data: { ...user, pc_sub: "/changed" } });
	await cold.svc.refreshBluelayerSubscription();
	assert.equal(cold.options.selections.length, 0);
});

test("a same-session refresh leaves newer native tray choices intact", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	await x.selection.rememberManagedChoice(x.selection.currentSelectionScope(), "GLOBAL", "previous");
	x.options.onProxies = () => ({ proxies: {
		GLOBAL: { type: "Selector", all: ["previous", "from-tray"], now: "from-tray" },
		"from-tray": { type: "Socks5" },
	} });
	await x.svc.refreshBluelayerSubscription();
	assert.equal(x.stats().activated, 2);
	assert.deepEqual(x.options.selections, []);
});

test("native rejection never displays its URL or logs it in diagnostics", async () => {
	const x = boot();
	x.options.rejectLoad = true;
	await assert.rejects(x.svc.loginBluelayer("fixture", "fake"), error =>
		!error.message.includes("subscription/test"));
	assert.equal(x.stats().fetches, 2);
	assert.equal(x.map.has(syncKey), false);
	assert.ok(!JSON.stringify(x.options.diagnostics).includes("subscription/test"));
});

test("a blocked download cannot delay logout or replace the next login", { timeout: 2500 }, async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const started = gate(), finish = gate();
	x.options.onActivate = () => { started.resolve(); return finish.promise; };
	const rejected = assert.rejects(x.svc.refreshBluelayerSubscription());
	await started.promise;
	await x.svc.logoutBluelayer();
	await rejected;
	assert.equal(x.native.active, false);
	x.options.onActivate = undefined;
	x.options.onLogin = () => ({ ...user, username: "other", pc_sub: "/other" });
	await x.svc.loginBluelayer("other", "fake");
	finish.resolve();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(x.stats().activated, 2);
	assert.equal(x.svc.getBluelayerState().session.username, "other");
	assert.equal(x.native.active, true);
});

function recreateLightweightWindow(previous) {
	previous.native.resumePending = true;
	return boot(null, previous.map, previous.native);
}

async function paidWindow() {
	const first = boot();
	await first.svc.loginBluelayer("fixture", "fake");
	return first;
}

test("lightweight recreation restores the homepage before any core or panel request, once per window", async () => {
	let x = await paidWindow();
	const initial = new Map(x.map);
	const stamp = x.svc.getBluelayerState().session.createdAt;
	assert.match(x.native.sessionKey, /^[a-f0-9]{64}$/);
	assert.ok(!JSON.stringify([...x.map]).includes(x.native.sessionKey));
	for (let i = 0; i < 10; i++) {
		x = recreateLightweightWindow(x);
		let reads = 0;
		x.options.onProxies = () => { reads++; return { proxies: { node: { type: "Socks5" } } }; };
		assert.ok(await x.svc.resumeLightweightSession());
		const state = x.svc.getBluelayerState();
		assert.ok(state.resumedFromLightweight && state.authenticated && state.ready && !state.checking);
		assert.equal(state.session.createdAt, stamp);
		assert.equal(x.selection.currentSelectionScope().hash, JSON.parse(initial.get(syncKey)).subscriptionHash);
		assert.equal(reads, 0);
		assert.equal(x.native.resumePending, false);
		const stop = x.svc.startSubscriptionMaintenance();
		for (const event of ["focus", "visibilitychange", "online"]) x.events.get(event)();
		const pending = [...x.timers.values()].filter(t => t.ms === 200);
		assert.equal(pending.length, 1);
		await pending[0].callback();
		stop();
		assert.ok(reads > 0);
		assert.deepEqual(x.options.requests, []);
		assert.equal(x.stats().fetches, 0);
		assert.equal(x.stats().clears, 0);
		assert.deepEqual(x.map, initial);
	}
	const ordinary = boot(null, x.map, x.native);
	assert.equal(await ordinary.svc.resumeLightweightSession(), false);
	await ordinary.svc.bootstrapBluelayer();
	assert.deepEqual(ordinary.options.requests, ["/v1/userinfo"]);
});

test("slow local snapshots after lightweight wake never trigger a subscription reload", async () => {
	const x = recreateLightweightWindow(await paidWindow());
	assert.ok(await x.svc.resumeLightweightSession());
	const cache = x.map.get(syncKey);
	let reads = 0;
	x.options.onProxies = () => {
		if (++reads <= 5) throw new Error("IPC temporarily unavailable");
		return { proxies: { node: { type: "Socks5" } } };
	};
	const stop = x.svc.startSubscriptionMaintenance();
	await [...x.timers.values()].find(t => t.ms === 200).callback();
	stop();
	assert.equal(reads, 6);
	assert.ok(x.options.queries.includes("getProxies"));
	assert.equal(x.map.get(syncKey), cache);
	assert.deepEqual(x.options.requests, []);
	assert.equal(x.stats().fetches, 0);
});

test("lightweight wake preserves manual and overdue daily refresh", async () => {
	const x = recreateLightweightWindow(await paidWindow());
	const oldCache = JSON.parse(x.map.get(syncKey));
	x.map.set(syncKey, JSON.stringify({ ...oldCache, fetchedAt: Date.now() - day - 1 }));
	assert.ok(await x.svc.resumeLightweightSession());
	assert.deepEqual(x.options.requests, []);
	const stop = x.svc.startSubscriptionMaintenance();
	const due = [...x.timers.values()].find(t => t.ms === 0);
	assert.ok(due);
	await due.callback();
	assert.equal(x.stats().fetches, 1);
	await x.svc.refreshBluelayerSubscription();
	assert.equal(x.stats().fetches, 2);
	assert.deepEqual(x.options.requests, ["/v1/userinfo", "/v1/userinfo"]);
	stop();
});

test("lightweight wake rejects missing or mismatched session, account, subscription, and expiry", async () => {
	const first = await paidWindow();
	const session = JSON.parse(Buffer.from(first.map.get(key), "base64").toString());
	for (const patch of [
		{ username: "other" }, { cookie: "other" }, { cookie: "" },
		{ createdAt: Date.now() - 8 * day }, { createdAt: Date.now() + day },
		{ userInfo: { ...user, class: 0 } },
		{ userInfo: { ...user, class_expire: "2001-01-01" } },
		{ userInfo: { ...user, pc_sub: "/different" } },
	]) {
		const map = new Map(first.map);
		map.set(key, Buffer.from(JSON.stringify({ ...session, ...patch })).toString("base64"));
		const x = boot(null, map, { ...first.native, resumePending: true });
		assert.equal(await x.svc.resumeLightweightSession(), false);
		assert.equal(x.svc.getBluelayerState().authenticated, false);
		assert.equal(x.selection.currentSelectionScope(), null);
	}
	for (const missing of [key, syncKey]) {
		const map = new Map(first.map);
		map.delete(missing);
		const x = boot(null, map, { ...first.native, resumePending: true });
		assert.equal(await x.svc.resumeLightweightSession(), false);
	}
	const cold = boot(null, first.map);
	assert.equal(await cold.svc.resumeLightweightSession(), false);
	await cold.svc.bootstrapBluelayer();
	assert.equal(cold.stats().fetches, 1);
});

test("legacy plaintext sessions require validation and migration before lightweight recovery", async () => {
	const first = await paidWindow();
	const session = JSON.parse(Buffer.from(first.map.get(key), "base64").toString());
	const legacy = new Map(first.map);
	legacy.set(key, JSON.stringify(session));
	const migrated = boot(null, legacy, { ...first.native, resumePending: true });
	assert.equal(await migrated.svc.resumeLightweightSession(), false);
	await migrated.svc.bootstrapBluelayer();
	assert.deepEqual(migrated.options.requests, ["/v1/userinfo"]);
	assert.ok(!legacy.get(key).startsWith("{"));
});

test("losing the native profile while awake fetches once, logout invalidates further wakes", async () => {
	const x = recreateLightweightWindow(await paidWindow());
	assert.ok(await x.svc.resumeLightweightSession());
	const stop = x.svc.startSubscriptionMaintenance();
	x.native.active = false;
	await [...x.timers.values()].find(t => t.ms === 200).callback();
	stop();
	assert.equal(x.stats().fetches, 1);
	const saved = new Map(x.map);
	await x.svc.logoutBluelayer();
	assert.equal(x.native.sessionKey, null);
	assert.equal(await boot(null, saved, x.native).svc.resumeLightweightSession(), false);
});

test("logout during a local wake read cannot reactivate the previous session", async () => {
	const x = recreateLightweightWindow(await paidWindow());
	assert.ok(await x.svc.resumeLightweightSession());
	const started = gate(), result = gate();
	x.options.onProxies = () => { started.resolve(); return result.promise; };
	const stop = x.svc.startSubscriptionMaintenance();
	const pending = [...x.timers.values()].find(t => t.ms === 200).callback();
	await started.promise;
	await x.svc.logoutBluelayer();
	const afterLogout = [...x.options.queries];
	result.resolve({ proxies: { node: { type: "Socks5" } } });
	await pending;
	stop();
	assert.equal(x.stats().fetches, 0);
	assert.equal(x.svc.getBluelayerState().authenticated, false);
	assert.equal(x.map.has(syncKey), false);
	assert.deepEqual(x.options.queries, afterLogout);
});

async function pollPayment(x) {
	const jobs = [...x.timers].filter(([, t]) => [1000, 4500].includes(t.ms));
	assert.equal(jobs.length, 1, "one checkout timer");
	const [id, task] = jobs[0];
	x.timers.delete(id);
	await task.callback();
}

async function checkoutFixture(account, action) {
	const x = boot();
	x.options.onLogin = () => account;
	x.options.onInfo = () => ok({ code: 200, data: account });
	await x.svc.loginBluelayer("fixture", "fake");
	await x.svc[action]();
	assert.match(x.native.checkouts[0].owner, /^[a-f0-9]{64}$/);
	assert.ok(!JSON.stringify(x.native.checkouts).includes("session=test"));
	return x;
}

test("payment links and QR orders need exact paid status and a credited balance, never a second login or purchase", async () => {
	const start = { ...user, balance: "3.90" };
	const x = await checkoutFixture(start, "openRechargePage");
	const session = () => x.svc.getBluelayerState();
	x.options.requests.length = 0;
	await pollPayment(x);
	assert.deepEqual(x.options.requests, []);
	x.native.checkouts[0].receipt = "order:0123Abcd";
	for (const result of [{ ret: 1, result: false }, { ret: 1, result: 1 }, { ret: 0, result: true }, {}]) {
		x.options.onStatus = () => ok(result);
		await pollPayment(x);
	}
	assert.deepEqual(x.options.lastStatus, {
		url: panel + "/payment/status", method: "POST", body: "pid=0123Abcd", cookie: "session=test",
	});
	assert.deepEqual(x.options.requests, Array(4).fill("/payment/status"));
	x.options.onStatus = () => ok({ ret: 1, result: true });
	await pollPayment(x);
	assert.equal(x.native.closed.length, 0);
	for (const data of [{ ...start, balance: 100, username: "other" }, { ...start, balance: "NaN" }, start]) {
		x.options.onInfo = () => ok({ code: 200, data });
		await pollPayment(x);
		assert.equal(session().checkoutNotice, null);
	}
	x.options.onInfo = () => ok({ code: 200, data: { ...start, balance: 3.91, class: 0 } });
	await pollPayment(x);
	assert.equal(session().checkoutNotice, "recharged");
	assert.equal(session().session.userInfo.balance, 3.91);
	assert.equal(session().session.userInfo.class, start.class);
	assert.equal(x.native.closed.length, 1);
	assert.equal(x.stats().fetches, 1);
	assert.equal(x.options.windowCount, 1);
	assert.equal(x.options.requests.filter(path => path === "/payment/status").length, 5);
	assert.ok(x.options.requests.every(path => ["/payment/status", "/v1/userinfo"].includes(path)));
	x.svc.dismissCheckoutNotice();
	await pollPayment(x);
	assert.equal(session().checkoutNotice, null);
	assert.equal(x.timers.size, 0);
});

test("voucher credit only updates balance, a first package then activates the new routes exactly once", async () => {
	const free = { username: "fixture", balance: 0, class: 0 };
	const x = await checkoutFixture(free, "openRechargePage");
	const funded = { ...free, balance: 30 };
	x.options.onInfo = () => ok({ code: 200, data: funded });
	x.native.checkouts[0].receipt = "cash";
	await pollPayment(x);
	assert.equal(x.svc.getBluelayerState().checkoutNotice, "recharged");
	assert.equal(x.stats().fetches, 0);
	x.svc.dismissCheckoutNotice();
	await x.svc.openPurchasePage();
	x.native.checkouts[0].receipt = "purchase";
	await pollPayment(x);
	assert.equal(x.native.closed.length, 1);
	x.options.onInfo = () => ok({ code: 200, data: { ...user, pc_sub: undefined } });
	await pollPayment(x);
	assert.equal(x.stats().fetches, 0);
	x.options.onInfo = () => ok({ code: 200, data: { ...user, balance: 10, traffic: { total: 100, used: 1 } } });
	await pollPayment(x);
	const state = x.svc.getBluelayerState();
	assert.equal(state.checkoutNotice, "purchased");
	assert.equal(state.session.userInfo.balance, 10);
	assert.equal(state.session.userInfo.traffic.total, 100);
	assert.equal(x.svc.canUseBluelayer(state.session), true);
	assert.equal(x.native.closed.length, 2);
	await pollPayment(x);
	assert.equal(x.stats().fetches, 1);
	assert.ok(!JSON.stringify([...x.map]).includes("checkout-"));
});

test("same-tier renewal waits for entitlement changes and retries reads, ignoring consumption and unrelated accounts", async () => {
	const account = { ...user, balance: 30, traffic: { used: 1, total: 100 } };
	const x = await checkoutFixture(account, "openPurchasePage");
	x.native.checkouts[0].receipt = "purchase";
	x.options.onInfo = () => { throw new Error("offline"); };
	await pollPayment(x);
	for (const data of [
		{ ...account, balance: 0, traffic: { used: 15, total: 100 } },
		{ ...account, username: "other", class: 2 },
		{ ...account, class: 0 },
	]) {
		x.options.onInfo = () => ok({ code: 200, data });
		await pollPayment(x);
	}
	assert.equal(x.native.closed.length, 0);
	assert.equal(x.stats().fetches, 1);
	const renewal = { ...account, balance: 0, class_expire: "2100-01-01 23:59:59" };
	x.options.onInfo = () => ok({ code: 200, data: renewal });
	await pollPayment(x);
	assert.equal(x.stats().fetches, 2);
	assert.equal(x.svc.getBluelayerState().session.userInfo.class_expire, renewal.class_expire);
	assert.equal(x.native.closed.length, 1);
	assert.equal(x.svc.getBluelayerState().checkoutNotice, "purchased");
});

test("an identical active plan with a purchase receipt waits for settlement and a debit", () => {
	const before = checkout.checkoutBaseline({ ...user, balance: 30 });
	const entry = { before, kind: "purchase", receipt: "purchase" };
	const info = { ...user, balance: 10 };
	assert.equal(checkout.checkoutApplied(entry, info, true, false, 2000), false);
	assert.equal(checkout.checkoutApplied(entry, info, true, false, 30000), true);
	assert.equal(checkout.checkoutApplied({ ...entry, receipt: null }, info, true, false, 31000), false);
	assert.equal(checkout.checkoutApplied(entry, { ...user, balance: 30 }, true, false, 31000), false);
});

test("a cancelled checkout stops without requests, a replaced order cannot claim the current window", async () => {
	const x = await checkoutFixture({ ...user, balance: 0 }, "openRechargePage");
	x.native.checkouts[0].receipt = "order:0123abcd";
	x.options.onStatus = () => ok({ ret: 1, result: true });
	x.options.onInfo = () => {
		x.native.checkouts[0].receipt = "order:4567abcd";
		return ok({ code: 200, data: { ...user, balance: 15 } });
	};
	await pollPayment(x);
	assert.equal(x.native.closed.length, 0);
	assert.equal(x.svc.getBluelayerState().checkoutNotice, null);
	x.native.checkouts.length = 0;
	x.options.requests.length = 0;
	await pollPayment(x);
	assert.deepEqual(x.options.requests, []);
	assert.equal(x.timers.size, 0);
});

test("logout during receipt verification prevents late checkout effects", async () => {
	const x = await checkoutFixture({ ...user, balance: 0 }, "openRechargePage");
	x.native.checkouts[0].receipt = "paid:0123abcd";
	const pending = gate(), started = gate();
	x.options.onInfo = () => { started.resolve(); return pending.promise; };
	const busy = pollPayment(x);
	await started.promise;
	await x.svc.logoutBluelayer();
	pending.resolve(ok({ code: 200, data: { ...user, balance: 10 } }));
	await busy;
	assert.equal(x.svc.getBluelayerState().checkoutNotice, null);
	assert.equal(x.native.closed.length, 0);
	assert.equal(x.map.has(key), false);
	assert.equal(x.timers.size, 0);
});

test("pending checkout survives lightweight recreation without repeating login or route loading", async () => {
	const first = await checkoutFixture({ ...user, balance: 1 }, "openRechargePage");
	const x = recreateLightweightWindow(first);
	assert.ok(await x.svc.resumeLightweightSession());
	const stop = x.svc.startSubscriptionMaintenance();
	for (let i = 0; i < 50 && x.timers.size < 3; i++) await new Promise(r => setTimeout(r, 5));
	x.native.checkouts[0].receipt = "cash";
	x.options.onInfo = () => ok({ code: 200, data: { ...user, balance: 2 } });
	await pollPayment(x);
	assert.deepEqual(x.options.requests, ["/v1/userinfo"]);
	assert.equal(x.stats().fetches, 0);
	assert.equal(x.svc.getBluelayerState().checkoutNotice, "recharged");
	stop();
});

test("a route activation failure leaves the confirmed plan visible and offers a manual retry", async () => {
	const x = await checkoutFixture(user, "openPurchasePage");
	x.native.checkouts[0].receipt = "purchase";
	x.options.rejectLoad = true;
	x.options.onInfo = () => ok({ code: 200, data: { ...user, class: 3 } });
	await pollPayment(x);
	assert.equal(x.svc.getBluelayerState().checkoutNotice, "sync-failed");
	assert.equal(x.svc.getBluelayerState().session.userInfo.class, 3);
	assert.equal(x.native.closed.length, 1);
	x.options.rejectLoad = false;
	await x.svc.refreshBluelayerSubscription();
	assert.equal(x.stats().activated, 2);
});
