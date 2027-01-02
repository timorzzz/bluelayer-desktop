import { useSyncExternalStore } from "react";
import routeLatency from "@/services/route-latency";
import { selectNodeForGroup } from "tauri-plugin-mihomo-api";

import {
	bluelayerHttpText,
	cancelBluelayerCheckouts,
	type CheckoutRequest,
	type CheckoutWindow,
	clearManagedSubscription,
	decryptLocalData,
	encryptLocalData,
	finishBluelayerCheckout,
	getBluelayerCheckouts,
	getMihomoProxies,
	hasManagedSubscription,
	loadManagedSubscription,
	openBluelayerPanelWindow,
	patchVergeConfig,
	takeLightweightResume,
	writeBluelayerDiagnostic,
} from "@/services/cmds";
import {
	currentSelectionScope,
	restoreManagedChoices,
	setSelectionScope,
	sha256,
} from "@/services/managed-selection";
import { queryClient } from "@/services/query-client";
import {
	BluelayerOperationError,
	classifyBluelayerError,
	classifyPanelConnectionFailure,
	createPanelPreflight,
	panelConnectionMessage,
	waitForProxyReadiness,
	type PanelConnectionState,
} from "@/utils/bluelayer-diagnostics";
import { parseV1Payload } from "@/utils/bluelayer-payload";
import {
	checkoutApplied,
	checkoutBaseline,
	paymentConfirmed,
	sameCheckoutAccount,
} from "@/utils/panel-checkout";
import { version as appVersion } from "@root/package.json";

export const BLUELAYER_LOGIN_CONFIG_URL =
	"https://blue-1417110065.cos.ap-guangzhou.myqcloud.com/config/loginconfig/login.json";
export const BLUELAYER_LOGIN_CONFIG_BACKUP_URL =
	"https://blue111link.oss-cn-beijing.aliyuncs.com/config/url/login.json";
export const BLUELAYER_FALLBACK_PANEL_URL =
	"https://client.aerospacebiology.net";
export const BLUELAYER_UPDATE_BASE_URL = "https://bluelayer.uk";
export const BLUELAYER_PROFILE_NAME = "Bluelayer";
const BLUELAYER_SESSION_KEY = "bluelayer_session_v1";
const BLUELAYER_SESSION_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const BLUELAYER_SUBSCRIPTION_CACHE_KEY = "bluelayer_subscription_cache_v1";
const BLUELAYER_CREDENTIALS_KEY = "bluelayer_credentials_v1";
const BLUELAYER_LOGIN_CONFIG_CACHE_KEY = "bluelayer_login_config_cache_v1";
const BLUELAYER_PANEL_CACHE_KEY = "bluelayer_panel_cache_v1";
const BLUELAYER_FULL_CONFIG_CACHE_KEY = "bluelayer_full_config_cache_v1";
const BLUELAYER_SUBSCRIPTION_CACHE_TTL = 24 * 60 * 60 * 1000;
const BLUELAYER_LOGIN_CONFIG_CACHE_TTL = 30 * 60 * 1000;
const BLUELAYER_PANEL_CACHE_TTL = 30 * 60 * 1000;
const BLUELAYER_FULL_CONFIG_CACHE_TTL = 30 * 60 * 1000;

type LoginConfig = {
	panels: string[];
	purchase_path?: string;
};

type LoginUiConfig = {
	bgImg?: string;
	bgDesc?: string;
};

type NavItemConfig = {
	desc?: string;
	color?: string;
	link?: string;
};

type HeaderSource =
	| Headers
	| Array<[string, string]>
	| Record<string, string>
	| undefined;

export type BluelayerPcUpdateEnvelope = {
	baseUrl: string;
	payload: {
		code: number;
		info: string;
		data?: unknown;
	};
};

type UserInfo = {
	noticeOnly?: boolean;
	username?: string;
	true_name?: string;
	balance?: number;
	class?: number;
	class_expire?: string;
	node_speedlimit?: string;
	node_connector?: string;
	defaultProxy?: string;
	pc_sub?: string;
	android_sub?: string[];
	traffic?: {
		total?: number;
		used?: number;
	};
};

type StoredSession = {
	username: string;
	cookie?: string;
	updateCookie?: string;
	panelIndex: number;
	panelOrigin?: string;
	createdAt: number;
	userInfo: UserInfo;
};

type ManagedSubscriptionCache = {
	fetchedAt: number;
	baseUrl: string;
	subscriptionHash: string;
};

type RememberedCredentials = {
	username: string;
	password: string;
};

type CachedRecord<T> = {
	value: T;
	savedAt: number;
};

type ResolvedPanel = {
	baseUrl: string;
	panelIndex: number;
	purchasePath: string;
};

export const panelTitles = {
	register: "注册账号",
	forgotPassword: "找回密码",
	recharge: "余额充值",
	purchase: "套餐中心",
	support: "客服中心",
	invite: "邀请返利",
} as const;

type PanelPage = keyof typeof panelTitles;
type PanelState =
	| { page: PanelPage; status: "loading" }
	| { page: PanelPage; status: "failed"; message: string };

type BluelayerState = {
	panel: PanelState | null;
	checkoutNotice: "recharged" | "purchased" | "sync-failed" | null;
	ready: boolean;
	checking: boolean;
	authenticated: boolean;
	session: StoredSession | null;
	resumedFromLightweight: boolean;
	restoreWarning?: string;
	loginUi?: LoginUiConfig | null;
	nav?: NavItemConfig[] | null;
	connection: PanelConnectionState;
};

const defaultState: BluelayerState = {
	panel: null,
	checkoutNotice: null,
	ready: false,
	checking: false,
	authenticated: false,
	session: null,
	resumedFromLightweight: false,
	loginUi: null,
	nav: null,
	connection: { status: "idle" },
};

let state: BluelayerState = defaultState;
let bootstrapPromise: Promise<void> | null = null;
let loginConfigPromise: Promise<LoginConfig> | null = null;
let panelResolvePromise: Promise<ResolvedPanel> | null = null;
let subscriptionRefreshPromise: Promise<StoredSession> | null = null;
let sessionGeneration = 0;
let profileWork: Promise<unknown> = Promise.resolve();
let cancelLoad: (() => void) | undefined;

// Only one activation can hold the profile queue. Release it promptly on
// logout; the queued native clear invalidates unfinished downloads before
// a different account is allowed to activate.
async function waitForActivation<T>(start: () => Promise<T>): Promise<T> {
	const cancelled = new Promise<never>((_, reject) => {
		cancelLoad = () => reject(new Error("会话已变更"));
	});
	try {
		return await Promise.race([start(), cancelled]);
	} finally {
		cancelLoad = undefined;
	}
}

function checkSession(generation: number) {
	if (generation !== sessionGeneration) throw new Error("会话已变更");
}

function queueProfiles<T>(run: () => Promise<T>): Promise<T> {
	const work = profileWork.then(run);
	profileWork = work.catch(() => {});
	return work;
}

function withProfiles<T>(generation: number, run: () => Promise<T>) {
	return queueProfiles(async () => {
		checkSession(generation);
		const result = await run();
		checkSession(generation);
		return result;
	});
}

const listeners = new Set<() => void>();

type Diagnostic = Parameters<typeof writeBluelayerDiagnostic>[0];

async function reportDiagnostic(diagnostic: Diagnostic) {
	// Diagnostics must never replace the original error or block a successful login.
	await writeBluelayerDiagnostic(diagnostic).catch(() => {});
}

async function diagnoseStage<T>(
	stage: Diagnostic["stage"],
	task: () => Promise<T>,
): Promise<T> {
	const started = performance.now();
	try {
		return await task();
	} catch (error) {
		await reportDiagnostic({
			stage,
			event: "failed",
			reason: classifyBluelayerError(error),
			elapsedMs: Math.round(performance.now() - started),
		});
		throw error;
	}
}

function emit() {
	listeners.forEach((listener) => listener());
}

function setState(patch: Partial<BluelayerState>) {
	state = { ...state, ...patch };
	emit();
}

function resetState() {
	state = { ...defaultState };
	emit();
}

async function readStoredSession(allowLegacy = true): Promise<StoredSession | null> {
	const raw = localStorage.getItem(BLUELAYER_SESSION_KEY);
	if (!raw || (!allowLegacy && raw.startsWith("{"))) return null;
	const json = raw.startsWith("{") ? raw : await decryptLocalData(raw);
	return JSON.parse(json) as StoredSession;
}

async function saveStoredSession(session: StoredSession | null, generation: number) {
	checkSession(generation);
	if (!session) {
		localStorage.removeItem(BLUELAYER_SESSION_KEY);
		return;
	}
	// A panel may append arbitrary node and provider data to its response.
	// Persist only fields needed for account UI, expiry and automatic login.
	// pc_sub is login-only on some panels and stays inside the encrypted session.
	const { username, cookie, updateCookie, panelIndex, panelOrigin, createdAt, userInfo } = session;
	const { noticeOnly, true_name, balance, class_expire, pc_sub, traffic } = userInfo;
	const saved: StoredSession = {
		username, cookie, updateCookie, panelIndex, panelOrigin, createdAt,
		userInfo: {
			noticeOnly, username: userInfo.username, true_name, balance,
			class: userInfo.class, class_expire,
			pc_sub: typeof pc_sub === "string" && !/[\r\n]/.test(pc_sub) ? pc_sub : undefined,
			traffic: traffic && { total: traffic.total, used: traffic.used },
		},
	};
	const encrypted = await encryptLocalData(JSON.stringify(saved));
	checkSession(generation);
	localStorage.setItem(BLUELAYER_SESSION_KEY, encrypted);
}

async function sessionPanel(session: StoredSession) {
	if (session.panelOrigin) return { baseUrl: session.panelOrigin };
	const config = await fetchLoginConfig();
	const baseUrl = config.panels[session.panelIndex];
	if (!baseUrl || new URL(baseUrl).protocol !== "https:") throw new Error("原登录面板暂不可用");
	return { baseUrl };
}

async function readUserInfo(baseUrl: string, session: StoredSession, freshTimeout?: number) {
	const result = await v1Get(baseUrl, "/v1/userinfo", session.cookie, freshTimeout);
	if (result.code === 200 && result.data && typeof result.data === "object" && !Array.isArray(result.data)) {
		const info = result.data as UserInfo;
		// Some userinfo responses omit the login-only subscription field.
		if (!("pc_sub" in info) && hasPackage(info) &&
			(!info.username || info.username === session.userInfo.username || info.username === session.username)) {
			return { ...info, pc_sub: session.userInfo.pc_sub };
		}
		return info;
	}
	const rejected = [401, 403].includes(Number(result.code)) ||
		/未登录|请先登录|登录已过期|会话已失效|not logged in|unauthori[sz]ed/i.test(result.info || "");
	throw new BluelayerOperationError(result.info || "用户信息暂不可用", rejected ? "auth_rejected" : "http");
}

function getManagedSubscriptionCache(): ManagedSubscriptionCache | null {
	try {
		const raw = localStorage.getItem(BLUELAYER_SUBSCRIPTION_CACHE_KEY);
		if (!raw) return null;
		const cache = JSON.parse(raw) as ManagedSubscriptionCache;
		if (typeof cache.subscriptionHash !== "string" || !/^[a-f0-9]{64}$/.test(cache.subscriptionHash) ||
			!Number.isFinite(cache.fetchedAt) || cache.fetchedAt > Date.now() ||
			typeof cache.baseUrl !== "string") {
			localStorage.removeItem(BLUELAYER_SUBSCRIPTION_CACHE_KEY);
			return null;
		}
		return cache;
	} catch {
		localStorage.removeItem(BLUELAYER_SUBSCRIPTION_CACHE_KEY);
		return null;
	}
}

function saveManagedSubscriptionCache(cache: ManagedSubscriptionCache | null) {
	if (!cache) {
		localStorage.removeItem(BLUELAYER_SUBSCRIPTION_CACHE_KEY);
		return;
	}
	localStorage.setItem(BLUELAYER_SUBSCRIPTION_CACHE_KEY, JSON.stringify(cache));
}

function clearManagedSubscriptionCache() {
	routeLatency.reset();
	setSelectionScope(null);
	saveManagedSubscriptionCache(null);
}

function removeLegacyRouteNames() {
	// beta.5 wrote this key but never used it for restoring a selection.
	for (let i = localStorage.length - 1; i >= 0; i--) {
		const key = localStorage.key(i);
		if (key?.startsWith("clash-verge-selected-proxy:")) localStorage.removeItem(key);
	}
}

async function disableProxyForAuthReset() {
	try {
		await patchVergeConfig({
			enable_system_proxy: false,
			enable_tun_mode: false,
		});
	} catch (error) {
		console.warn("[Bluelayer] failed to disable proxy after auth reset", error);
	} finally {
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: ["getVergeConfig"] }),
			queryClient.invalidateQueries({ queryKey: ["getSystemProxy"] }),
			queryClient.invalidateQueries({ queryKey: ["getAutotemProxy"] }),
		]).catch(() => {});
	}
}

function getCachedRecord<T>(key: string, ttl: number): T | null {
	try {
		const raw = localStorage.getItem(key);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as CachedRecord<T>;
		if (!parsed?.savedAt || Date.now() - parsed.savedAt >= ttl) {
			localStorage.removeItem(key);
			return null;
		}
		return parsed.value ?? null;
	} catch {
		localStorage.removeItem(key);
		return null;
	}
}

function saveCachedRecord<T>(key: string, value: T | null) {
	if (!value) {
		localStorage.removeItem(key);
		return;
	}
	const payload: CachedRecord<T> = {
		value,
		savedAt: Date.now(),
	};
	localStorage.setItem(key, JSON.stringify(payload));
}

export async function getRememberedCredentials(): Promise<RememberedCredentials | null> {
	try {
		const raw = localStorage.getItem(BLUELAYER_CREDENTIALS_KEY);
		if (!raw) return null;
		const decrypted = await decryptLocalData(raw);
		return JSON.parse(decrypted) as RememberedCredentials;
	} catch {
		localStorage.removeItem(BLUELAYER_CREDENTIALS_KEY);
		return null;
	}
}

export async function saveRememberedCredentials(
	credentials: RememberedCredentials | null,
) {
	if (!credentials) {
		localStorage.removeItem(BLUELAYER_CREDENTIALS_KEY);
		return;
	}
	const encrypted = await encryptLocalData(JSON.stringify(credentials));
	localStorage.setItem(BLUELAYER_CREDENTIALS_KEY, encrypted);
}

function normalizeBaseUrl(url: string) {
	return url.replace(/\/+$/, "");
}

function toAbsoluteUrl(baseUrl: string, input?: string) {
	if (!input) return "";
	if (/^https?:\/\//i.test(input)) return input;
	const safeBase = normalizeBaseUrl(baseUrl);
	return `${safeBase}${input.startsWith("/") ? input : `/${input}`}`;
}

function encodeFormBody(body: Record<string, string>) {
	const params = new URLSearchParams();
	Object.entries(body).forEach(([key, value]) => params.append(key, value));
	return params.toString();
}

function readHeader(headers: HeaderSource, name: string) {
	if (!headers) return "";

	if (headers instanceof Headers) {
		return headers.get(name) || "";
	}

	const lowerName = name.toLowerCase();
	const entries = Array.isArray(headers) ? headers : Object.entries(headers);
	return entries
		.filter(([key]) => key.toLowerCase() === lowerName)
		.map(([, value]) => String(value))
		.filter(Boolean)
		.join(",");
}

function extractCookie(headers: HeaderSource) {
	const candidates = [
		readHeader(headers, "set-cookie"),
		readHeader(headers, "cookie"),
	].filter(Boolean);

	if (!candidates.length) return "";

	const parts = candidates
		.join(",")
		.match(/[^=;,\s]+=[^;,\s]+/g)
		?.filter(
			(item) =>
				!/^path=|^expires=|^domain=|^max-age=|^httponly|^secure|^samesite=/i.test(
					item,
				),
		);

	return parts?.join("; ") ?? "";
}

async function httpText(
	url: string,
	init?: {
		method?: string;
		headers?: Record<string, string>;
		body?: string;
		timeout?: number;
	},
) {
	const directResponse = await bluelayerHttpText({
		url,
		method: init?.method ?? "GET",
		headers: init?.headers,
		body: init?.body,
		timeout: init?.timeout ?? 12000,
	});

	const response = {
		ok: directResponse.status >= 200 && directResponse.status < 300,
		status: directResponse.status,
		headers: directResponse.headers,
	};
	const text = directResponse.text;
	if (!response.ok) {
		let info = "";
		try {
			const payload = parseV1Payload(text);
			if (typeof payload?.info === "string") info = payload.info.trim();
		} catch {}
		throw new BluelayerOperationError(
			info ||
				`\u8bf7\u6c42\u5931\u8d25\uff08HTTP ${response.status}\uff09\uff0c\u8bf7\u7a0d\u540e\u91cd\u8bd5\u3002`,
			(/\/v1\/userinfo$/.test(new URL(url).pathname) && [401, 403].includes(response.status)) ||
			(info && /\/v1\/login$/.test(new URL(url).pathname) && [400, 401, 403, 422].includes(response.status))
				? "auth_rejected"
				: "http",
		);
	}
	return { response, text };
}

async function fetchLoginConfig(refresh = false): Promise<LoginConfig> {
	const cached = getCachedRecord<LoginConfig>(
		BLUELAYER_LOGIN_CONFIG_CACHE_KEY,
		BLUELAYER_LOGIN_CONFIG_CACHE_TTL,
	);
	if (!refresh && cached?.panels?.length) return cached;
	if (loginConfigPromise) return loginConfigPromise;

	const parseLoginConfig = (raw: string): LoginConfig => {
		const data = JSON.parse(raw) as LoginConfig;
		const panels = Array.isArray(data.panels)
			? data.panels.filter((item) => {
				try { return new URL(item).protocol === "https:"; } catch { return false; }
			}).map(normalizeBaseUrl)
			: [];

		return {
			panels,
			purchase_path: data.purchase_path || "/user/shop",
		};
	};

	const remoteConfigUrls = [
		BLUELAYER_LOGIN_CONFIG_URL,
		BLUELAYER_LOGIN_CONFIG_BACKUP_URL,
	];

	loginConfigPromise = (async () => {
		try {
			const parsed = await Promise.any(
				remoteConfigUrls.map(async (configUrl) => {
					const { text } = await httpText(configUrl, { timeout: 15000 });
					const next = parseLoginConfig(text);
					if (!next.panels.length) {
						throw new Error("empty login config");
					}
					return next;
				}),
			);
			saveCachedRecord(BLUELAYER_LOGIN_CONFIG_CACHE_KEY, parsed);
			return parsed;
		} catch {
			const fallback = {
				panels: [normalizeBaseUrl(BLUELAYER_FALLBACK_PANEL_URL)],
				purchase_path: "/user/shop",
			};
			// Do not turn a temporary offline fallback into a 30-minute cache.
			return cached?.panels?.length ? cached : fallback;
		} finally {
			loginConfigPromise = null;
		}
	})();

	return loginConfigPromise;
}

type FullConfigResponse = {
	login?: LoginUiConfig;
	nav?: NavItemConfig[];
	levelDesc?: Record<string, string>;
};

const configCache = new Map<string, FullConfigResponse>();

async function fetchFullConfig(
	baseUrl: string,
	verify = false,
): Promise<FullConfigResponse> {
	const safeBase = normalizeBaseUrl(baseUrl);
	if (!verify && configCache.has(safeBase)) return configCache.get(safeBase)!;
	const persistedCache = getCachedRecord<Record<string, FullConfigResponse>>(
		BLUELAYER_FULL_CONFIG_CACHE_KEY,
		BLUELAYER_FULL_CONFIG_CACHE_TTL,
	);
	const persisted = persistedCache?.[safeBase];
	if (!verify && persisted) {
		configCache.set(safeBase, persisted);
		return persisted;
	}
	const { text } = await httpText(`${safeBase}/v1/config`, { timeout: 15000 });
	const data = JSON.parse(text) as FullConfigResponse;
	const isObject = (value: unknown) =>
		value !== null && typeof value === "object" && !Array.isArray(value);
	if (
		!isObject(data) ||
		!(
			Object.keys(data).length === 0 ||
			("login" in data && (data.login === null || isObject(data.login))) ||
			("nav" in data && (data.nav === null || Array.isArray(data.nav))) ||
			("levelDesc" in data &&
				(data.levelDesc === null || isObject(data.levelDesc)))
		)
	) {
		throw new BluelayerOperationError(
			panelConnectionMessage("invalid_payload"),
			"invalid_payload",
		);
	}
	configCache.set(safeBase, data);
	saveCachedRecord(BLUELAYER_FULL_CONFIG_CACHE_KEY, {
		...(persistedCache || {}),
		[safeBase]: {
			login: data.login && { bgImg: data.login.bgImg, bgDesc: data.login.bgDesc },
			nav: Array.isArray(data.nav)
				? data.nav.filter(isObject).map(({ desc, color, link }) => ({ desc, color, link }))
				: undefined,
		},
	});
	return data;
}

async function fetchConfigSegment<T = any>(
	baseUrl: string,
	seg: keyof FullConfigResponse,
): Promise<T> {
	const data = await fetchFullConfig(baseUrl);
	if (seg === "nav" && !Array.isArray(data.nav)) return [] as T;
	return (data?.[seg] ?? null) as T;
}

async function resolvePanel(
	panelIndex?: number,
	{ verify = false, refreshConfig = false } = {},
) {
	const config = await fetchLoginConfig(refreshConfig);
	const panels = config.panels;
	const cached = getCachedRecord<ResolvedPanel>(
		BLUELAYER_PANEL_CACHE_KEY,
		BLUELAYER_PANEL_CACHE_TTL,
	);
	if (
		!verify &&
		cached &&
		panels.includes(cached.baseUrl) &&
		(typeof panelIndex !== "number" || cached.panelIndex === panelIndex)
	) {
		return cached;
	}
	if (panelResolvePromise) return panelResolvePromise;

	panelResolvePromise = (async () => {
		const tryOrder =
			typeof panelIndex === "number"
				? [
						panels[panelIndex],
						...panels.filter((_, index) => index !== panelIndex),
					]
				: panels;

		try {
			const baseUrl = await Promise.any(
				tryOrder.filter(Boolean).map(async (panel) => {
					// A selection probe must contact the service, not reuse UI config.
					await fetchFullConfig(panel, true);
					return panel;
				}),
			);

			const resolved = {
				baseUrl,
				panelIndex: panels.indexOf(baseUrl),
				purchasePath: config.purchase_path || "/user/shop",
			};
			saveCachedRecord(BLUELAYER_PANEL_CACHE_KEY, resolved);
			return resolved;
		} catch (error) {
			const reason = classifyPanelConnectionFailure(error);
			await reportDiagnostic({
				stage: "panel_resolve",
				event: "failed",
				reason,
			});
			throw new BluelayerOperationError(panelConnectionMessage(reason), reason);
		} finally {
			panelResolvePromise = null;
		}
	})();

	return panelResolvePromise;
}

export const checkBluelayerNetwork = createPanelPreflight(
	async (refreshConfig) => {
		const resolved = await resolvePanel(undefined, {
			verify: true,
			refreshConfig,
		});
		const loginUi = configCache.get(resolved.baseUrl)?.login;
		if (!state.authenticated && loginUi) setState({ loginUi });
		return resolved;
	},
	{
		isOnline: () =>
			typeof navigator === "undefined" || navigator.onLine !== false,
		publish: (connection) => {
			if (state.authenticated) return;
			setState({ connection });
			if (
				connection.status === "ready" ||
				connection.status === "unavailable"
			) {
				void reportDiagnostic({
					stage: "network_check",
					event: connection.status === "ready" ? "ready" : "failed",
					reason:
						connection.status === "unavailable" ? connection.reason : undefined,
					elapsedMs: connection.elapsedMs,
				});
			}
		},
	},
);

async function v1Get(baseUrl: string, path: string, cookie?: string, freshTimeout?: number) {
	const { text } = await httpText(`${normalizeBaseUrl(baseUrl)}${path}`, {
		headers: cookie ? { Cookie: cookie, ...(freshTimeout ? { "Cache-Control": "no-cache" } : {}) } : undefined,
		timeout: freshTimeout ?? 15000,
	});
	return parseV1Payload(text);
}

async function v1Post(
	baseUrl: string,
	path: string,
	body: Record<string, string>,
	cookie?: string,
) {
	const { response, text } = await httpText(
		`${normalizeBaseUrl(baseUrl)}${path}`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
				...(cookie ? { Cookie: cookie } : {}),
			},
			body: encodeFormBody(body),
			timeout: 15000,
		},
	);
	return {
		payload: parseV1Payload(text),
		cookie: extractCookie(response.headers),
	};
}

function resolveManagedSubscriptionUrl(
	baseUrl: string,
	subscriptionUrl: string,
) {
	try {
		if (typeof subscriptionUrl !== "string" || /[\r\n]/.test(subscriptionUrl)) throw new Error();
		const panel = new URL(baseUrl);
		const source = new URL(subscriptionUrl, normalizeBaseUrl(baseUrl) + "/");
		if (panel.protocol !== "https:" || !["http:", "https:"].includes(source.protocol)) throw new Error();
		source.protocol = panel.protocol;
		source.hostname = panel.hostname;
		source.port = panel.port;
		source.username = source.password = source.hash = "";
		return source.toString();
	} catch {
		throw new BluelayerOperationError("订阅地址无效", "invalid_payload");
	}
}

function hasPackage(userInfo?: UserInfo | null) {
	if (!userInfo || userInfo.noticeOnly) return false;
	if ((userInfo.class ?? 0) <= 0) return false;
	if (!userInfo.class_expire) return true;
	const expiry = String(userInfo.class_expire).trim();
	// The panel uses China Standard Time for legacy SQL timestamps.
	const sql = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}:\d{2}))?$/.exec(expiry);
	const ts = Date.parse(sql ? sql[1] + "T" + (sql[2] || "00:00:00") + "+08:00" : expiry);
	if (!Number.isFinite(ts)) return false;
	return ts > Date.now();
}

async function matchingSubscriptionCache(baseUrl: string, subscriptionUrl: string) {
	const cache = getManagedSubscriptionCache();
	if (!cache || cache.baseUrl !== normalizeBaseUrl(baseUrl)) return null;
	const url = resolveManagedSubscriptionUrl(baseUrl, subscriptionUrl);
	return cache.subscriptionHash === await sha256(url) ? cache : null;
}

// Only the digest crosses IPC. Never persist it or put a cookie in the window URL.
function sessionBinding(session: StoredSession, subscriptionHash: string) {
	return sha256(JSON.stringify([session.username, session.createdAt, session.cookie, subscriptionHash]));
}

// Run before mounting React. A cold process cannot produce the one-shot binding,
// even if the previous WebView left a valid encrypted session on this device.
export async function resumeLightweightSession(): Promise<boolean> {
	const generation = sessionGeneration;
	try {
		const binding = await takeLightweightResume();
		if (!binding || generation !== sessionGeneration) return false;
		// Older plaintext sessions must pass through normal validation and migration.
		const session = await readStoredSession(false);
		if (!session?.cookie || !session.panelOrigin || !session.userInfo?.pc_sub ||
			!Number.isFinite(session.createdAt) || session.createdAt > Date.now() ||
			Date.now() - session.createdAt >= BLUELAYER_SESSION_MAX_AGE ||
			!hasPackage(session.userInfo)) return false;
		const cache = await matchingSubscriptionCache(session.panelOrigin, session.userInfo.pc_sub);
		if (!cache || binding !== await sessionBinding(session, cache.subscriptionHash)) return false;
		if (generation !== sessionGeneration || state.ready || bootstrapPromise) return false;

		const ui = getCachedRecord<Record<string, FullConfigResponse>>(
			BLUELAYER_FULL_CONFIG_CACHE_KEY, BLUELAYER_FULL_CONFIG_CACHE_TTL,
		)?.[cache.baseUrl];
		setSelectionScope(cache.subscriptionHash);
		setState({
			session, ready: true, authenticated: true, checking: false, resumedFromLightweight: true,
			loginUi: ui?.login ?? null, nav: ui?.nav ?? null,
		});
		// Maintenance uses the original fetchedAt, including a refresh due while asleep.
		return true;
	} catch {
		// Missing native support or unreadable storage uses the normal startup path.
		return false;
	}
}

async function refreshRouteQueries() {
	// An empty snapshot started before authentication must not win the first fetch.
	await Promise.all(["getProxies", "getClashConfig", "getProfiles", "getRules"].map(async key => {
		await queryClient.cancelQueries({ queryKey: [key] });
		await queryClient.invalidateQueries({ queryKey: [key] });
	}));
}

async function restoreMemoryRoutes(generation: number, cache: ManagedSubscriptionCache) {
	// Metadata alone cannot restore a subscription after the native process exits.
	if (!await hasManagedSubscription()) {
		checkSession(generation);
		clearManagedSubscriptionCache();
		return false;
	}
	const live = await waitForProxyReadiness(getMihomoProxies, { timeoutMs: 1200, intervalMs: 250 });
	checkSession(generation);
	if (!live.ready) return false;
	setSelectionScope(cache.subscriptionHash);
	await refreshRouteQueries();
	return true;
}

async function clearManagedRoutes() {
	clearManagedSubscriptionCache();
	try {
		await clearManagedSubscription();
	} finally {
		// Do not expose the previous account while an IPC refetch is pending.
		await Promise.all([
			"getProfiles", "getProxies", "getClashConfig", "getRules",
			"getProxyProviders", "getRuleProviders", "getRuntimeConfig",
		].map(key => queryClient.resetQueries({ queryKey: [key] })));
	}
}

async function loadRoutes(generation: number, baseUrl: string, subscriptionUrl: string, session: StoredSession) {
	const url = resolveManagedSubscriptionUrl(baseUrl, subscriptionUrl);
	const subscriptionHash = await sha256(url);
	const binding = await sessionBinding(session, subscriptionHash);
	checkSession(generation);
	const status = await waitForActivation(() => diagnoseStage("subscription_download", () =>
		loadManagedSubscription(url + (url.includes("?") ? "&" : "?") + "t=" + Date.now(), binding),
	));
	checkSession(generation);
	if (status === "notice" || status === "ready") routeLatency.reset();
	if (status === "notice") return status;
	if (status !== "ready") {
		throw new BluelayerOperationError("订阅加载失败，请重试", "activation_rejected");
	}
	const readiness = await waitForActivation(() => waitForProxyReadiness(getMihomoProxies));
	if (!readiness.ready) {
		await reportDiagnostic({
			stage: "core_ready",
			event: "failed",
			reason: readiness.reason,
			attempt: readiness.attempts,
			elapsedMs: readiness.elapsedMs,
			groupCount: readiness.groupCount,
			nodeCount: readiness.nodeCount,
		});
		throw new BluelayerOperationError(
			readiness.reason === "empty_proxies"
				? "内核尚未加载出可用线路，请稍后重试。"
				: "暂时无法读取内核线路，请稍后重试。",
			readiness.reason ?? "unknown",
		);
	}
	if (readiness.attempts > 1)
		await reportDiagnostic({
			stage: "core_ready",
			event: "ready",
			attempt: readiness.attempts,
			elapsedMs: readiness.elapsedMs,
			groupCount: readiness.groupCount,
			nodeCount: readiness.nodeCount,
		});

	checkSession(generation);
	// The native transaction already transferred live tray, mode and UI choices.
	// An older digest must never overwrite them during a refresh in this session.
	const restoreFromStorage = currentSelectionScope()?.hash !== subscriptionHash;
	setSelectionScope(subscriptionHash);
	if (restoreFromStorage) {
		await restoreManagedChoices(getMihomoProxies, selectNodeForGroup).catch(() => {});
	}
	checkSession(generation);
	await refreshRouteQueries();
	checkSession(generation);
	saveManagedSubscriptionCache({ fetchedAt: Date.now(), baseUrl: normalizeBaseUrl(baseUrl), subscriptionHash });
	return status;
}

async function loadRoutesWithRetry(generation: number, baseUrl: string, subscriptionUrl: string, session: StoredSession) {
	for (let attempt = 1; ; attempt++) {
		checkSession(generation);
		try {
			return await loadRoutes(generation, baseUrl, subscriptionUrl, session);
		} catch (error) {
			checkSession(generation);
			const reason = classifyBluelayerError(error);
			await reportDiagnostic({
				stage: "subscription_sync", event: attempt === 1 ? "retry" : "failed", reason, attempt,
			});
			if (attempt >= 2) {
				// Never forward an IPC exception (which could contain a URL) to the UI.
				throw error instanceof BluelayerOperationError
					? error : new BluelayerOperationError("订阅同步失败，请稍后重试", reason);
			}
			await new Promise(resolve => setTimeout(resolve, 800));
		}
	}
}

async function syncPackage(generation: number, baseUrl: string, session: StoredSession, force: boolean) {
	const user = session.userInfo;
	await withProfiles(generation, async () => {
		if (hasPackage(user) && user.pc_sub) {
			if (!force) {
				const cache = await matchingSubscriptionCache(baseUrl, user.pc_sub);
				if (cache && Date.now() - cache.fetchedAt < BLUELAYER_SUBSCRIPTION_CACHE_TTL) {
					try {
						if (await restoreMemoryRoutes(generation, cache)) return;
					} catch (error) {
						checkSession(generation);
						await reportDiagnostic({
							stage: "subscription_sync", event: "retry", reason: classifyBluelayerError(error),
						});
					}
				}
			}
			if (await loadRoutesWithRetry(generation, baseUrl, user.pc_sub, session) === "ready") return;
			user.noticeOnly = true;
		}
		await disableProxyForAuthReset();
		await clearManagedRoutes();
	});
}

async function buildRuntimeState(session: StoredSession) {
	const { baseUrl } = await sessionPanel(session);
	const { purchase_path: purchasePath } = await fetchLoginConfig();
	const [loginUi, nav] = await Promise.all([
		fetchConfigSegment<LoginUiConfig>(baseUrl, "login").catch(() => null),
		fetchConfigSegment<NavItemConfig[]>(baseUrl, "nav").catch(() => null),
	]);

	return {
		baseUrl,
		purchaseUrl: toAbsoluteUrl(baseUrl, purchasePath),
		supportUrl: nav?.find((item) => (item.desc || "").includes("\u5ba2\u670d"))
			?.link
			? toAbsoluteUrl(
					baseUrl,
					nav?.find((item) => (item.desc || "").includes("\u5ba2\u670d"))?.link,
				)
			: "",
		loginUi,
		nav,
	};
}

function clearLocalAccount() {
	stopCheckoutWatch(state.session);
	const generation = ++sessionGeneration;
	cancelLoad?.();
	bootstrapPromise = null;
	subscriptionRefreshPromise = null;
	localStorage.removeItem(BLUELAYER_SESSION_KEY);
	clearManagedSubscriptionCache();
	resetState();
	setState({ ready: true, checking: true });
	const cleanup = queueProfiles(async () => {
		await disableProxyForAuthReset();
		await clearManagedRoutes().catch(() => {});
	});
	return { generation, cleanup };
}

async function resetAccount(generation: number) {
	checkSession(generation);
	const reset = clearLocalAccount();
	await reset.cleanup;
	if (reset.generation === sessionGeneration) setState({ checking: false, ready: true });
}

export async function bootstrapBluelayer() {
	if (bootstrapPromise) return bootstrapPromise;
	const generation = sessionGeneration;
	bootstrapPromise = (async () => {
		let stored: StoredSession | null = null;
		let checkedAccount = false;
		try {
			setState({ checking: true });
			removeLegacyRouteNames();
			getManagedSubscriptionCache(); // Discard legacy plaintext subscription addresses.
			stored = await readStoredSession();
			checkSession(generation);
			if (!stored) {
				clearManagedSubscriptionCache();
				if (await hasManagedSubscription()) {
					await resetAccount(generation);
					return;
				}
				// An old webview may have started a download before closing.
				await withProfiles(generation, clearManagedSubscription);
				checkSession(generation);
				setState({ ready: true, checking: false });
				return;
			}
			if (!stored.cookie || Date.now() - stored.createdAt >= BLUELAYER_SESSION_MAX_AGE) {
				await resetAccount(generation);
				return;
			}
			await saveStoredSession(stored, generation); // Migrate older plaintext sessions even when offline.
			const { baseUrl } = await sessionPanel(stored);
			const userInfo = await readUserInfo(baseUrl, stored);
			checkedAccount = true;
			checkSession(generation);
			stored = { ...stored, panelOrigin: baseUrl, userInfo };
			await saveStoredSession(stored, generation);
			await syncPackage(generation, baseUrl, stored, false);
			if (userInfo.noticeOnly) await saveStoredSession(stored, generation);
			const ui = await buildRuntimeState(stored);
			checkSession(generation);
			setState({ ready: true, checking: false, authenticated: true, session: stored,
				loginUi: ui.loginUi, nav: ui.nav, restoreWarning: undefined });
		} catch (error) {
			if (generation !== sessionGeneration) return;
			const reason = classifyBluelayerError(error);
			await reportDiagnostic({ stage: "session_restore", event: "failed", reason });
			if (generation !== sessionGeneration) return;
			if (reason === "auth_rejected") {
				await resetAccount(generation);
				return;
			}
			if (!checkedAccount && stored?.cookie && stored.panelOrigin &&
				Date.now() - stored.createdAt < BLUELAYER_SESSION_MAX_AGE) {
				await withProfiles(generation, async () => {
					if (!stored?.panelOrigin) return;
					if (!hasPackage(stored.userInfo) || !stored.userInfo.pc_sub) {
						await disableProxyForAuthReset();
						await clearManagedRoutes();
						return;
					}
					const cache = await matchingSubscriptionCache(stored.panelOrigin, stored.userInfo.pc_sub);
					if (cache) await restoreMemoryRoutes(generation, cache);
				}).catch(() => {});
			}
			if (generation !== sessionGeneration) return;
			setState({ ready: true, checking: false, authenticated: Boolean(stored), session: stored,
				restoreWarning: "暂未完成同步，已保留原会话。请恢复网络后刷新。" });
		} finally {
			if (generation === sessionGeneration) bootstrapPromise = null;
		}
	})();
	return bootstrapPromise;
}

export async function loginBluelayer(username: string, password: string) {
	// A direct account change must drain the previous activation even if its
	// response arrives after the new login has begun.
	const previous = state.session && state.session.username !== username
		? clearLocalAccount().cleanup : null;
	if (state.session) stopCheckoutWatch(state.session);
	const generation = ++sessionGeneration;
	bootstrapPromise = null;
	subscriptionRefreshPromise = null;
	setState({ checking: true, panel: null, checkoutNotice: null, resumedFromLightweight: false });
	try {
		if (previous) await previous;
		checkSession(generation);
		const connection = state.connection;
		if (
			connection.status !== "ready" ||
			Date.now() - connection.checkedAt > 30_000
		) {
			await checkBluelayerNetwork();
		}
		const { baseUrl, panelIndex } = await resolvePanel();
		const [loginUi, nav] = await Promise.all([
			fetchConfigSegment<LoginUiConfig>(baseUrl, "login").catch(() => null),
			fetchConfigSegment<NavItemConfig[]>(baseUrl, "nav").catch(() => null),
		]);

		checkSession(generation);
		const result = await v1Post(baseUrl, "/v1/login", {
			username,
			password,
		}).catch((error: unknown) => {
			if (classifyBluelayerError(error) === "auth_rejected") throw error;
			const reason = classifyPanelConnectionFailure(
				error,
				navigator.onLine !== false,
			);
			setState({
				connection: {
					status: "unavailable",
					reason,
					checkedAt: Date.now(),
					elapsedMs: 0,
				},
			});
			throw new BluelayerOperationError(panelConnectionMessage(reason), reason);
		});
		if (result.payload.code !== 200 || !result.payload.data) {
			throw new BluelayerOperationError(
				result.payload.info ||
					"\u767b\u5f55\u670d\u52a1\u672a\u5b8c\u6210\u9a8c\u8bc1\uff0c\u8bf7\u7a0d\u540e\u91cd\u8bd5\uff1b\u82e5\u6301\u7eed\u51fa\u73b0\uff0c\u8bf7\u8054\u7cfb\u5ba2\u670d\u3002",
				"auth_rejected",
			);
		}

		checkSession(generation);
		const updateLogin = await v1Post(BLUELAYER_UPDATE_BASE_URL, "/v1/login", {
			username,
			password,
		}).catch(() => null);

		const userInfo = result.payload.data as UserInfo;
		const session: StoredSession = {
			username,
			cookie: result.cookie,
			updateCookie: updateLogin?.cookie || "",
			panelIndex,
			panelOrigin: baseUrl,
			createdAt: Date.now(),
			userInfo,
		};
		await syncPackage(generation, baseUrl, session, true);
		await saveStoredSession(session, generation);
		checkSession(generation);
		setState({
			ready: true,
			checking: false,
			authenticated: true,
			session,
			loginUi,
			nav,
		});
		return session;
	} catch (error) {
		if (generation === sessionGeneration) setState({ checking: false, ready: true });
		await reportDiagnostic({
			stage: "login",
			event: "failed",
			reason: classifyBluelayerError(error),
		});
		throw error;
	}
}

async function applyPackageInfo(generation: number, baseUrl: string, current: StoredSession, userInfo: UserInfo) {
	checkSession(generation);
	const nextSession = { ...current, panelOrigin: baseUrl, userInfo };
	await saveStoredSession(nextSession, generation);
	checkSession(generation);
	setState({ session: nextSession });
	await syncPackage(generation, baseUrl, nextSession, true);
	if (userInfo.noticeOnly) await saveStoredSession(nextSession, generation);
	checkSession(generation);
	setState({ session: { ...nextSession }, restoreWarning: undefined });
	return nextSession;
}

export async function refreshBluelayerSubscription() {
	if (subscriptionRefreshPromise) return subscriptionRefreshPromise;
	const generation = sessionGeneration;
	const current = state.session;
	if (!current) throw new Error("未登录");
	subscriptionRefreshPromise = (async () => {
		try {
			if (Date.now() - current.createdAt >= BLUELAYER_SESSION_MAX_AGE)
				throw new BluelayerOperationError("请重新登录", "auth_rejected");
			const { baseUrl } = await sessionPanel(current);
			const userInfo = await readUserInfo(baseUrl, current);
			return await applyPackageInfo(generation, baseUrl, current, userInfo);
		} catch (error) {
			if (generation === sessionGeneration && classifyBluelayerError(error) === "auth_rejected")
				await resetAccount(generation);
			throw error;
		} finally {
			if (generation === sessionGeneration) subscriptionRefreshPromise = null;
		}
	})();
	return subscriptionRefreshPromise;
}

function checkoutOwner(session: StoredSession) {
	return sessionBinding(session, "checkout:" + session.panelOrigin);
}

async function prepareCheckout(session: StoredSession, kind: CheckoutRequest["kind"]): Promise<CheckoutRequest> {
	// An unrelated credit from before the window opened must not look like a
	// new payment. A transient failure here must not block opening the page.
	const owner = await checkoutOwner(session);
	const info = await readUserInfo(session.panelOrigin!, session, 3500).catch(() => null);
	const before = info && sameCheckoutAccount(session.username, session.userInfo, info)
		? info : session.userInfo;
	return { kind, owner, before: checkoutBaseline(before) };
}

type CheckoutWatch = {
	owner: string;
	generation: number;
	timer?: number;
	running: boolean;
	rescan: boolean;
	orders: Map<string, { receipt: string; paid: boolean; since: number }>;
};

let checkoutWatch: CheckoutWatch | undefined;

function stopCheckoutWatch(session: StoredSession | null) {
	if (checkoutWatch) window.clearTimeout(checkoutWatch.timer);
	checkoutWatch = undefined;
	if (session?.panelOrigin && session.cookie) {
		void checkoutOwner(session).then(cancelBluelayerCheckouts).catch(() => {});
	}
}

async function checkOrder(baseUrl: string, cookie: string, pid: string) {
	const { text } = await httpText(`${normalizeBaseUrl(baseUrl)}/payment/status`, {
		method: "POST",
		headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache" },
		body: encodeFormBody({ pid }),
		timeout: 9000,
	});
	return paymentConfirmed(text);
}

async function checkCheckout(watch: CheckoutWatch, entry: CheckoutWindow) {
	const current = state.session;
	const { owner, generation, orders } = watch;
	const { label, receipt } = entry;
	if (!receipt || !current?.cookie || !current.panelOrigin) return;
	const baseUrl = current.panelOrigin;
	const stale = () => checkoutWatch !== watch || generation !== sessionGeneration ||
		current !== state.session || Boolean(subscriptionRefreshPromise) ||
		Date.now() - current.createdAt >= BLUELAYER_SESSION_MAX_AGE;
	if (stale()) return;
	let order = orders.get(label);
	if (order?.receipt !== receipt) {
		order = { receipt, paid: false, since: Date.now() };
		orders.set(label, order);
	}
	if (receipt.startsWith("order:") && !order.paid) {
		const pid = /^order:([a-f0-9]{8})$/i.exec(receipt)?.[1];
		if (!pid || !await checkOrder(baseUrl, current.cookie, pid) || stale()) return;
		order.paid = true;
	}
	const info = await readUserInfo(baseUrl, current, 9000);
	if (stale() || !sameCheckoutAccount(current.username, current.userInfo, info) ||
		!checkoutApplied(entry, info, hasPackage(info), order.paid, Date.now() - order.since)) return;
	// Some new accounts receive their subscription address after their tier.
	if (entry.kind === "purchase" && !info.pc_sub && Date.now() - order.since < 30000) return;

	// Serialize with manual refresh and focus recovery. The native claim checks
	// the exact receipt again, including order changes during an HTTP request.
	const update = (async () => {
		const claimed = await finishBluelayerCheckout(owner, label, receipt);
		checkSession(generation);
		if (!claimed) return current;
		orders.delete(label);
		if (entry.kind === "recharge") {
			const next = { ...current, userInfo: { ...current.userInfo, balance: info.balance } };
			await saveStoredSession(next, generation);
			checkSession(generation);
			setState({ session: next, checkoutNotice: "recharged" });
			return next;
		}
		try {
			if (!info.pc_sub) {
				const next = { ...current, userInfo: info };
				await saveStoredSession(next, generation);
				checkSession(generation);
				setState({ session: next, checkoutNotice: "sync-failed" });
				return next;
			}
			const next = await applyPackageInfo(generation, baseUrl, current, info);
			checkSession(generation);
			setState({ checkoutNotice: info.noticeOnly ? "sync-failed" : "purchased" });
			return next;
		} catch (error) {
			if (generation === sessionGeneration) setState({ checkoutNotice: "sync-failed" });
			throw error;
		}
	})();
	subscriptionRefreshPromise = update;
	try { await update; }
	finally { if (subscriptionRefreshPromise === update) subscriptionRefreshPromise = null; }
}

async function pollCheckouts(watch: CheckoutWatch) {
	if (watch !== checkoutWatch || watch.generation !== sessionGeneration) return;
	watch.running = true;
	watch.rescan = false;
	let delay = 4500;
	try {
		const windows: CheckoutWindow[] = await getBluelayerCheckouts(watch.owner);
		if (!windows.length) delay = 0;
		else if (!windows.some(entry => entry.receipt)) delay = 1000;
		for (const label of watch.orders.keys()) {
			if (!windows.some(entry => entry.label === label)) watch.orders.delete(label);
		}
		for (const entry of windows) {
			if (watch !== checkoutWatch) return;
			await checkCheckout(watch, entry).catch(() => {});
		}
	} catch {
		// A transient local IPC failure must not discard pending payments.
	} finally {
		watch.running = false;
		if (checkoutWatch === watch) {
			if (watch.rescan) delay = 1000;
			if (delay) watch.timer = window.setTimeout(() => pollCheckouts(watch), delay);
			else checkoutWatch = undefined;
		}
	}
}

function startCheckoutWatch(owner: string, generation: number) {
	const watch: CheckoutWatch = checkoutWatch ??= { owner, generation, running: false, rescan: false, orders: new Map() };
	if (watch.running) {
		watch.rescan = true;
		return;
	}
	window.clearTimeout(watch.timer);
	watch.timer = window.setTimeout(() => pollCheckouts(watch), 1000);
}

export function dismissCheckoutNotice() {
	setState({ checkoutNotice: null });
}

export function startSubscriptionMaintenance() {
	// A lightweight wake recreates JS, while external checkout windows survive.
	// One local query reattaches only if the same login still has a checkout.
	if (state.session?.panelOrigin && state.session.cookie) {
		const generation = sessionGeneration;
		void checkoutOwner(state.session).then(owner => {
			if (generation === sessionGeneration) startCheckoutWatch(owner, generation);
		}).catch(() => {});
	}
	let timer: number;
	let stopped = false;
	let retryAt = 0;
	const schedule = () => {
		window.clearTimeout(timer);
		const current = state.session;
		if (stopped || !current) return;
		const cached = getManagedSubscriptionCache();
		const accountDeadline = current.createdAt + BLUELAYER_SESSION_MAX_AGE;
		const needsRoutes = !cached && hasPackage(current.userInfo) && current.userInfo.pc_sub;
		const refreshAt = needsRoutes ? Date.now() + 5 * 60000
			: (cached?.fetchedAt || current.createdAt) + BLUELAYER_SUBSCRIPTION_CACHE_TTL;
		const next = Math.min(accountDeadline, Math.max(retryAt, refreshAt));
		timer = window.setTimeout(async () => {
			if (stopped) return;
			try {
				await refreshBluelayerSubscription();
				retryAt = Date.now() + BLUELAYER_SUBSCRIPTION_CACHE_TTL;
			} catch { retryAt = Date.now() + 5 * 60000; }
			schedule();
		}, Math.max(0, next - Date.now()));
	};
	// A hidden window can survive a core restart without remounting the login gate.
	let wakeTimer: number;
	let recovering = false;
	// A recreated renderer starts with an empty query cache. A slow local
	// snapshot is not evidence that the native profile has been lost. Keep
	// these reads outside the activation queue so logout/refresh can proceed.
	const recheckLocalRoutes = async (current: StoredSession, generation: number) => {
		const stale = () => stopped || generation !== sessionGeneration ||
			current !== state.session || Boolean(subscriptionRefreshPromise);
		const live = await waitForProxyReadiness(getMihomoProxies, {
			timeoutMs: 6000, intervalMs: 300, shouldStop: stale,
		});
		if (stale()) return;
		if (!live.ready) {
			setState({ restoreWarning: "暂时无法读取内核线路，请稍后重试。" });
			return;
		}
		await refreshRouteQueries();
	};
	const wake = () => {
		schedule();
		window.clearTimeout(wakeTimer);
		if (document.visibilityState === "hidden") return;
		wakeTimer = window.setTimeout(async () => {
			const current = state.session;
			if (stopped || recovering || subscriptionRefreshPromise || !current?.panelOrigin ||
				!current.userInfo.pc_sub || !hasPackage(current.userInfo) ||
				Date.now() - current.createdAt >= BLUELAYER_SESSION_MAX_AGE) return;
			const generation = sessionGeneration;
			recovering = true;
			try {
				const cache = await matchingSubscriptionCache(current.panelOrigin, current.userInfo.pc_sub);
				// Expired metadata is handled by the daily timer. A cold offline launch
				// has no in-memory body and must retry on reconnect even within 24 h.
				if (cache && Date.now() - cache.fetchedAt >= BLUELAYER_SUBSCRIPTION_CACHE_TTL) return;
				if (cache && state.resumedFromLightweight) {
					// Only an explicit negative native response can justify a re-download.
					const active = await hasManagedSubscription().catch(() => null);
					if (stopped || generation !== sessionGeneration || current !== state.session) return;
					if (active !== false) {
						await recheckLocalRoutes(current, generation).catch(() => {});
						return;
					}
				}
				if (!cache || !await withProfiles(generation, () => restoreMemoryRoutes(generation, cache))) {
					throw new Error("内存线路尚未就绪");
				}
			} catch {
				if (!stopped && generation === sessionGeneration) {
					try {
						await refreshBluelayerSubscription();
						retryAt = 0;
					} catch {
						if (generation === sessionGeneration)
							setState({ restoreWarning: "线路恢复失败，请点击线路旁的刷新按钮重试。" });
					}
					if (generation === sessionGeneration) schedule();
				}
			} finally { recovering = false; }
		}, 200);
	};
	if (state.resumedFromLightweight) wake();
	else schedule();
	window.addEventListener("online", wake);
	window.addEventListener("focus", wake);
	document.addEventListener("visibilitychange", wake);
	return () => {
		stopped = true;
		window.clearTimeout(timer);
		window.clearTimeout(wakeTimer);
		window.removeEventListener("online", wake);
		window.removeEventListener("focus", wake);
		document.removeEventListener("visibilitychange", wake);
	};
}

export async function logoutBluelayer() {
	const current = state.session;
	const { generation, cleanup } = clearLocalAccount();
	const remote = [];
	if (current?.cookie) remote.push(sessionPanel(current).then(({ baseUrl }) =>
		v1Get(baseUrl, "/v1/logout", current.cookie)));
	if (current?.updateCookie) remote.push(v1Get(BLUELAYER_UPDATE_BASE_URL, "/v1/logout", current.updateCookie));
	await Promise.allSettled([cleanup, ...remote]);
	if (generation === sessionGeneration) setState({ checking: false, ready: true });
}

async function panelPath(page: PanelPage, baseUrl: string) {
	switch (page) {
		case "register": return "/auth/register";
		case "forgotPassword": return "/password/reset";
		case "recharge": return "/user/code";
		case "invite": return "/user/invite";
		case "purchase": return (await fetchLoginConfig()).purchase_path || "/user/shop";
		case "support": {
			const nav = await fetchConfigSegment<NavItemConfig[]>(baseUrl, "nav").catch(() => []);
			return nav.find((item) => item.desc?.includes("客服"))?.link || "/user/shop";
		}
	}
}

export async function openPanelPage(page: PanelPage) {
	if (state.panel?.status === "loading") return;
	const generation = sessionGeneration;
	const current = state.session;
	setState({ panel: { page, status: "loading" } });
	try {
		const { baseUrl } = await (current ? sessionPanel(current) : resolvePanel());
		const targetUrl = toAbsoluteUrl(baseUrl, await panelPath(page, baseUrl));
		checkSession(generation);
		const title = `Bluelayer ${panelTitles[page]}`;
		if (page === "register" || page === "forgotPassword") {
			// Public forms share the loading dialog but never receive session data.
			await openBluelayerPanelWindow(targetUrl, title);
		} else {
			const sameOrigin = current?.panelOrigin &&
				new URL(targetUrl).origin === new URL(current.panelOrigin).origin;
			const checkout = sameOrigin && current?.cookie && current.panelOrigin &&
				new URL(targetUrl).protocol === "https:" && (page === "recharge" || page === "purchase")
				? await prepareCheckout(current, page) : undefined;
			checkSession(generation);
			const label = await openBluelayerPanelWindow(
				targetUrl,
				title,
				sameOrigin ? current?.cookie : undefined,
				current?.panelOrigin,
				page === "support" ? "support" : "account",
				checkout,
			);
			if (label && checkout) {
				if (generation === sessionGeneration) startCheckoutWatch(checkout.owner, generation);
				else await cancelBluelayerCheckouts(checkout.owner);
			}
		}
		if (generation === sessionGeneration) setState({ panel: null });
	} catch (error) {
		if (generation !== sessionGeneration) return;
		const message = error === "panel_auth_required"
			? "网页未能自动登录，请重试或重新登录客户端"
			: error === "panel_timeout"
				? "加载超时，请检查网络后重试"
				: "暂时无法打开页面，请稍后重试";
		setState({ panel: { page, status: "failed", message } });
	}
}

export function dismissPanelError() {
	if (state.panel?.status === "failed") setState({ panel: null });
}

export const openPurchasePage = () => openPanelPage("purchase");
export const openRechargePage = () => openPanelPage("recharge");
export const openInvitePage = () => openPanelPage("invite");
export const openSupportPage = () => openPanelPage("support");

export const openForgotPasswordPage = () => openPanelPage("forgotPassword");
export const openRegisterPage = () => openPanelPage("register");

export async function fetchPcAlert() {
	const current = state.session;
	if (!current?.cookie) return null;
	const { baseUrl } = await sessionPanel(current);
	const payload = await v1Get(baseUrl, "/v1/pc-alert", current.cookie).catch(
		() => null,
	);
	if (!payload || payload.code !== 200 || !payload.data?.show) return null;

	const data = payload.data as {
		title?: string;
		content?: string;
		show?: boolean;
	};
	const hash = `${data.title || ""}::${data.content || ""}`;
	return {
		baseUrl,
		title: data.title || "\u516c\u544a",
		content: data.content || "",
		hash,
	};
}

export async function fetchPcUpdateEnvelope(): Promise<BluelayerPcUpdateEnvelope | null> {
	const current = state.session;
	if (!current) return null;

	const { baseUrl } = await sessionPanel(current);
	const payload = await v1Get(
		baseUrl,
		`/v1/pc-update?curVersion=${encodeURIComponent(appVersion)}`,
		current.cookie,
	);

	const hasExplicitCode = typeof payload.code === "number";
	const hasWrappedData = payload.data !== undefined;
	const normalizedData = hasWrappedData ? payload.data : payload;

	return {
		baseUrl,
		payload: {
			code: hasExplicitCode ? (payload.code ?? 0) : 200,
			info: payload.info ?? "",
			data: normalizedData,
		},
	};
}

export function dismissPcAlert(hash: string) {
	void hash;
}

export function useBluelayerState() {
	return useSyncExternalStore(
		(listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		() => state,
		() => state,
	);
}

export function getBluelayerState() {
	return state;
}

export function getBluelayerUserInfo() {
	return state.session?.userInfo || null;
}

export function canUseBluelayer(session?: StoredSession | null) {
	return hasPackage(session?.userInfo);
}
