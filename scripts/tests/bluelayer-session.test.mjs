import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { test } from "node:test";
import * as diagnostic from "../../src/utils/bluelayer-diagnostics.ts";
import { parseV1Payload } from "../../src/utils/bluelayer-payload.ts";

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
const key = "bluelayer_session_v1";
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
function boot(stored) {
	const map = new Map([
		[
			"bluelayer_login_config_cache_v1",
			JSON.stringify({ value: { panels: [panel] }, savedAt: Date.now() }),
		],
	]);
	if (stored) map.set(key, JSON.stringify(stored));
	let profiles = [],
		resets = 0,
		fetches = 0,
		activated = 0,
		lastSaved = "", currentUid;
	const options = {
		onInfo: () => ok({ code: 200, data: user }),
		nav: { login: {}, nav: [] },
		yaml: "proxies: []",
		windowArgs: [],
		windowCount: 0,
		queries: [],
	};
	const cmds = {
		async encryptLocalData(s) {
			return Buffer.from(s).toString("base64");
		},
		async decryptLocalData(s) {
			return Buffer.from(s, "base64").toString();
		},
		async bluelayerHttpText({ url }) {
			const path = new URL(url).pathname;
			if (path === "/v1/config") return ok(options.nav);
			if (path === "/v1/login")
				return {
					...ok({ code: 200, data: user }),
					headers: [["Set-Cookie", "session=test; Path=/"]],
				};
			if (path === "/v1/userinfo") return options.onInfo();
			if (path === "/v1/logout") return ok({ code: 200 });
			if (path === "/subscription/test") {
				fetches++;
				return { ...ok({}), text: options.yaml };
			}
			throw new Error("unexpected fixture request");
		},
		async patchVergeConfig() {
			resets++;
		},
		async getProfiles() {
			return { items: profiles, current: currentUid };
		},
		async createProfile(meta, content) {
			profiles.push({ ...meta, uid: "fixture-profile" });
			lastSaved = content;
		},
		async deleteProfile(uid) {
			profiles = profiles.filter((p) => p.uid !== uid);
		},
		async saveProfileFile(_, text) {
			if (options.rejectSave) throw new Error("rolled back");
			lastSaved = text;
		},
		async patchProfile() {},
		async patchProfilesConfig({ current }) {
			activated++;
			if (options.rejectLocalOnce) { options.rejectLocalOnce = false; return false; }
			if (options.onActivate) await options.onActivate();
			currentUid = current;
			return true;
		},
		async getMihomoProxies() {
			if (options.onProxies) return options.onProxies();
			return { proxies: { fixture: { type: "Socks5" } } };
		},
		async writeBluelayerDiagnostic() {},
		async openBluelayerPanelWindow(...args) {
			options.windowCount++;
			options.windowArgs = args;
			await options.onOpen?.();
		},
	};
	const mods = {
		"js-yaml": require("js-yaml"),
		react: {},
		"@/services/cmds": cmds,
		"@/services/query-client": {
			queryClient: { cancelQueries: async () => {}, invalidateQueries: async ({ queryKey }) => options.queries.push(queryKey[0]) },
		},
		"@/utils/bluelayer-diagnostics": diagnostic,
		"@/utils/bluelayer-payload": { parseV1Payload },
		"@root/package.json": { version: "1.0.6" },
	};
	const mod = { exports: {} };
	runInNewContext(code, {
		module: mod,
		exports: mod.exports,
		require: (name) => {
			assert(name in mods);
			return mods[name];
		},
		localStorage: {
			getItem: (k) => map.get(k) ?? null,
			setItem: (k, v) => map.set(k, v),
			removeItem: (k) => map.delete(k),
		},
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
		setCurrent(uid) { currentUid = uid; },
		map,
		options,
		stats: () => ({
			fetches,
			activated,
			resets,
			profiles: profiles.length,
			lastSaved,
		}),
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
			assert.equal(x.stats().profiles, switchAccount ? 1 : 0);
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

test("registration and password reset keep their separate public flow", async () => {
	const { svc, options } = boot();
	await svc.loginBluelayer("fixture", "fake");
	for (const open of [svc.openRegisterPage, svc.openForgotPasswordPage]) {
		const pending = open();
		assert.equal(svc.getBluelayerState().panel, null);
		await pending;
		assert.equal(options.windowArgs[2], undefined);
		assert.equal(options.windowArgs[4], undefined);
	}
});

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
	x.options.yaml = "proxies: [{name: 提示线路, type: ss}]";
	const session = await x.svc.loginBluelayer("fixture", "fake");
	assert.ok(!x.svc.canUseBluelayer(session));
	assert.equal(x.stats().profiles, 0);
	assert.equal(x.stats().fetches, 1);
});
test("rejected profile update does not reactivate or advance last successful sync", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const previous = x.map.get("bluelayer_subscription_cache_v1");
	x.options.rejectSave = true;
	await assert.rejects(x.svc.refreshBluelayerSubscription());
	assert.equal(x.stats().activated, 1);
	assert.equal(x.map.get("bluelayer_subscription_cache_v1"), previous);
});

test("logout drains in-flight native activation before removing the managed profile", async () => {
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
	assert.equal(x.stats().profiles, 0);
	assert.equal(x.map.has("bluelayer_subscription_cache_v1"), false);
	assert.equal(x.svc.getBluelayerState().authenticated, false);
});
test("server failure during manual refresh keeps the authenticated account and last good profile", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const oldCache = x.map.get("bluelayer_subscription_cache_v1");
	x.options.onInfo = () => ok({ code: 500, info: "temporary server failure" });
	await assert.rejects(x.svc.refreshBluelayerSubscription());
	assert.equal(x.svc.getBluelayerState().authenticated, true);
	assert.equal(x.stats().resets, 0);
	assert.equal(x.stats().profiles, 1);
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

test("cold start with a default core restores the saved profile locally", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	x.options.onProxies = () => ({ proxies: x.stats().activated < 2
		? { DIRECT: { type: "Direct" } }
		: { node: { type: "Socks5" } } });
	await x.svc.bootstrapBluelayer();
	assert.equal(x.stats().fetches, 1);
	assert.equal(x.stats().activated, 2);
	assert.equal(x.svc.getBluelayerState().restoreWarning, undefined);
});

test("a different active UID is corrected even if the other profile has nodes", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	x.setCurrent("different");
	await x.svc.bootstrapBluelayer();
	assert.equal(x.stats().activated, 2);
	assert.equal(x.stats().fetches, 1);
});

test("failed local activation downloads a replacement once", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	x.setCurrent(undefined);
	x.options.rejectLocalOnce = true;
	await x.svc.bootstrapBluelayer();
	assert.equal(x.stats().activated, 3);
	assert.equal(x.stats().fetches, 2);
	assert.equal(x.svc.getBluelayerState().restoreWarning, undefined);
});

test("paid userinfo omitting subscription URL preserves same account login data; explicit removal is honored", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	const summary = { ...user };
	delete summary.pc_sub;
	x.options.onInfo = () => ok({code: 200, data: summary});
	await x.svc.bootstrapBluelayer();
	assert.equal(x.stats().profiles, 1);
	assert.equal(x.stats().resets, 0);
	assert.equal(x.svc.getBluelayerState().session.userInfo.pc_sub, user.pc_sub);
	x.options.onInfo = () => ok({ code: 200, data: { ...summary, pc_sub: "" } });
	await x.svc.bootstrapBluelayer();
	assert.equal(x.stats().profiles, 0);
});

test("an expired plan never reactivates a cached profile", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	x.options.onInfo = () => ok({code: 200, data: { ...user, class_expire: "2000-01-01" }});
	await x.svc.bootstrapBluelayer();
	assert.equal(x.stats().activated, 1);
	assert.equal(x.stats().profiles, 0);
});

test("offline restart can activate the identified local profile, without re-downloading", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	x.setCurrent(undefined);
	x.options.onInfo = () => { throw new Error("network timeout"); };
	await x.svc.bootstrapBluelayer();
	assert.equal(x.stats().activated, 2);
	assert.equal(x.stats().fetches, 1);
	assert.ok(x.svc.getBluelayerState().authenticated);
});

test("logout during a cached reactivation drains the old session before clearing profiles", async () => {
	const x = boot();
	await x.svc.loginBluelayer("fixture", "fake");
	x.setCurrent(undefined);
	const started = gate(), done = gate();
	x.options.onActivate = () => { started.resolve(); return done.promise; };
	const restore = x.svc.bootstrapBluelayer();
	await started.promise;
	const logout = x.svc.logoutBluelayer();
	done.resolve();
	await Promise.all([restore, logout]);
	assert.equal(x.stats().profiles, 0);
	assert.equal(x.stats().fetches, 1);
	assert.equal(x.svc.getBluelayerState().authenticated, false);
});
