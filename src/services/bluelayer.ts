import { useSyncExternalStore } from "react";

import {
	bluelayerHttpText,
	createProfile,
	decryptLocalData,
	deleteProfile,
	encryptLocalData,
	getProfiles,
	getMihomoProxies,
	openBluelayerPanelWindow,
	patchVergeConfig,
	patchProfilesConfig,
	patchProfile,
	saveProfileFile,
	writeBluelayerDiagnostic,
} from "@/services/cmds";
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
import { version as appVersion } from "@root/package.json";

export const BLUELAYER_LOGIN_CONFIG_URL =
	"https://blue-1417110065.cos.ap-guangzhou.myqcloud.com/config/loginconfig/login.json";
export const BLUELAYER_LOGIN_CONFIG_BACKUP_URL =
	"https://blue111link.oss-cn-beijing.aliyuncs.com/config/url/login.json";
export const BLUELAYER_FALLBACK_PANEL_URL =
	"https://client.aerospacebiology.net";
export const BLUELAYER_UPDATE_BASE_URL = "https://bluelayer.uk";
export const BLUELAYER_PROFILE_NAME = "Bluelayer";
const BLUELAYER_PROFILE_DESC = "bluelayer-managed-profile";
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

type BluelayerState = {
	ready: boolean;
	checking: boolean;
	authenticated: boolean;
	session: StoredSession | null;
	restoreWarning?: string;
	loginUi?: LoginUiConfig | null;
	nav?: NavItemConfig[] | null;
	connection: PanelConnectionState;
};

const defaultState: BluelayerState = {
	ready: false,
	checking: false,
	authenticated: false,
	session: null,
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

async function readStoredSession(): Promise<StoredSession | null> {
	const raw = localStorage.getItem(BLUELAYER_SESSION_KEY);
	if (!raw) return null;
	const json = raw.startsWith("{") ? raw : await decryptLocalData(raw);
	return JSON.parse(json) as StoredSession;
}

async function saveStoredSession(session: StoredSession | null, generation: number) {
	checkSession(generation);
	if (!session) {
		localStorage.removeItem(BLUELAYER_SESSION_KEY);
		return;
	}
	const encrypted = await encryptLocalData(JSON.stringify(session));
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

async function readUserInfo(baseUrl: string, session: StoredSession) {
	const result = await v1Get(baseUrl, "/v1/userinfo", session.cookie);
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
		if (!cache.subscriptionHash) {
			localStorage.removeItem(BLUELAYER_SUBSCRIPTION_CACHE_KEY);
			return null;
		}
		return cache;
	} catch {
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
	saveManagedSubscriptionCache(null);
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
		[safeBase]: data,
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

async function v1Get(baseUrl: string, path: string, cookie?: string) {
	const { text } = await httpText(`${normalizeBaseUrl(baseUrl)}${path}`, {
		headers: cookie ? { Cookie: cookie } : undefined,
		timeout: 15000,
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
	const safeBase = normalizeBaseUrl(baseUrl);
	if (!subscriptionUrl) return subscriptionUrl;

	try {
		const source = new URL(subscriptionUrl, `${safeBase}/`);
		const panel = new URL(safeBase);
		source.protocol = panel.protocol;
		source.host = panel.host;
		return source.toString();
	} catch {
		return toAbsoluteUrl(safeBase, subscriptionUrl);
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

const noticeName = /提示线路|套餐.{0,6}(?:已过期|已到期)|订阅.{0,6}(?:已过期|已到期)/;
class NoticeOnlySubscription extends Error {}

async function fetchSubscriptionText(baseUrl: string, subscriptionUrl: string) {
	const managedSubscriptionUrl = resolveManagedSubscriptionUrl(
		baseUrl,
		subscriptionUrl,
	);
	const cacheBustingUrl = `${managedSubscriptionUrl}${managedSubscriptionUrl.includes("?") ? "&" : "?"}t=${Date.now()}`;
	const { text } = await httpText(cacheBustingUrl, {
		headers: {
			"Cache-Control": "no-cache",
			Pragma: "no-cache",
		},
		timeout: 30000,
	});

	if (!/proxy-groups:|proxies:/i.test(text)) {
		throw new BluelayerOperationError(
			"\u8ba2\u9605\u5185\u5bb9\u4e0d\u5b8c\u6574",
			"invalid_payload",
		);
	}

	if (noticeName.test(text)) {
		const { load } = await import("js-yaml");
		const document = load(text) as { proxies?: { name?: string }[]; "proxy-providers"?: object };
		if (document?.proxies?.length === 1 && !Object.keys(document["proxy-providers"] || {}).length &&
			noticeName.test(document.proxies[0]?.name || "")) throw new NoticeOnlySubscription();
	}
	return text;
}

async function clearExtraManagedProfiles() {
	const profiles = await getProfiles();
	const managed = (profiles.items || []).filter(
		(item) =>
			item.desc === BLUELAYER_PROFILE_DESC ||
			item.name === BLUELAYER_PROFILE_NAME,
	);
	if (managed.length <= 1) return;
	for (const extra of managed.slice(1)) {
		if (extra.uid) {
			try {
				await patchProfile(extra.uid, { chain: [] } as any);
			} catch {}
		}
	}
}

function findManagedProfile(profiles: IProfilesConfig) {
	const matches = profiles.items?.filter(item =>
		item.desc === BLUELAYER_PROFILE_DESC || item.name === BLUELAYER_PROFILE_NAME);
	return matches?.find(item => item.uid === profiles.current) ?? matches?.[0];
}

async function hashSubscription(url: string) {
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
	return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function matchingSubscriptionCache(baseUrl: string, subscriptionUrl: string) {
	const cache = getManagedSubscriptionCache();
	if (!cache || cache.baseUrl !== normalizeBaseUrl(baseUrl)) return null;
	const url = resolveManagedSubscriptionUrl(baseUrl, subscriptionUrl);
	return cache.subscriptionHash === await hashSubscription(url) ? cache : null;
}

async function refreshRouteQueries() {
	// An empty snapshot started before authentication must not win the first fetch.
	await Promise.all(["getProxies", "getClashConfig", "getProfiles", "getRules"].map(async key => {
		await queryClient.cancelQueries({ queryKey: [key] });
		await queryClient.invalidateQueries({ queryKey: [key] });
	}));
}

async function restoreLocalRoutes(generation: number) {
	const profiles = await getProfiles();
	const uid = findManagedProfile(profiles)?.uid;
	if (!uid) return false;
	if (profiles.current === uid) {
		const live = await waitForProxyReadiness(getMihomoProxies, { timeoutMs: 1200, intervalMs: 250 });
		if (live.ready) {
			checkSession(generation);
			await refreshRouteQueries();
			return true;
		}
	}
	checkSession(generation);
	await activateManagedProfile(uid);
	await refreshRouteQueries();
	return true;
}

async function clearManagedProfiles() {
	const profiles = await getProfiles();
	const managed = (profiles.items || []).filter(
		(item) =>
			item.desc === BLUELAYER_PROFILE_DESC ||
			item.name === BLUELAYER_PROFILE_NAME,
	);

	for (const item of managed) {
		if (!item.uid) continue;
		try {
			await deleteProfile(item.uid);
		} catch {
			// continue deleting remaining managed profiles
		}
	}

	clearManagedSubscriptionCache();

	await Promise.all([
		queryClient.invalidateQueries({ queryKey: ["getProfiles"] }),
		queryClient.invalidateQueries({ queryKey: ["getProxies"] }),
		queryClient.invalidateQueries({ queryKey: ["getClashConfig"] }),
	]);
}

async function ensureManagedProfile(baseUrl: string, subscriptionUrl: string) {
	const text = await diagnoseStage("subscription_download", () =>
		fetchSubscriptionText(baseUrl, subscriptionUrl),
	);
	const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
	const normalizedSubscriptionUrl = resolveManagedSubscriptionUrl(
		baseUrl,
		subscriptionUrl,
	);

	const profileUid = await diagnoseStage("profile_save", async () => {
		const profiles = await getProfiles();
		let managed = findManagedProfile(profiles);

		if (managed?.uid) {
			await saveProfileFile(managed.uid, text);
			await patchProfile(managed.uid, {
				name: BLUELAYER_PROFILE_NAME,
				desc: BLUELAYER_PROFILE_DESC,
				url: "",
				home: "",
			} as any);
		} else {
			await createProfile(
				{
					type: "local",
					name: BLUELAYER_PROFILE_NAME,
					desc: BLUELAYER_PROFILE_DESC,
					option: {
						with_proxy: false,
						self_proxy: false,
						allow_auto_update: false,
					},
				} as any,
				text,
			);
		}

		const profilesAfterCreate = await getProfiles();
		managed = findManagedProfile(profilesAfterCreate);

		if (!managed?.uid) {
			throw new BluelayerOperationError(
				"\u521b\u5efa Bluelayer \u8ba2\u9605\u5931\u8d25",
				"profile_missing",
			);
		}

		await clearExtraManagedProfiles();
		return managed.uid;
	});

	await activateManagedProfile(profileUid);
	await refreshRouteQueries();

	saveManagedSubscriptionCache({
		fetchedAt: Date.now(),
		baseUrl: normalizedBaseUrl,
		subscriptionHash: await hashSubscription(normalizedSubscriptionUrl),
	});

	return profileUid;
}
async function activateManagedProfile(profileUid: string) {
	await diagnoseStage("profile_activate", async () => {
		const accepted = await patchProfilesConfig(
			{ current: profileUid } as any,
			true,
		);
		if (!accepted)
			throw new BluelayerOperationError(
				"\u8ba2\u9605\u914d\u7f6e\u672a\u80fd\u6fc0\u6d3b\uff0c\u8bf7\u67e5\u770b\u65e5\u5fd7\u540e\u91cd\u8bd5",
				"activation_rejected",
			);
	});
	const readiness = await waitForProxyReadiness(getMihomoProxies);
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
				? "\u8ba2\u9605\u5df2\u4fdd\u5b58\uff0c\u4f46\u5185\u6838\u5c1a\u672a\u52a0\u8f7d\u51fa\u53ef\u7528\u7ebf\u8def\uff0c\u8bf7\u67e5\u770b\u65e5\u5fd7\u540e\u91cd\u8bd5\u3002"
				: "\u8ba2\u9605\u5df2\u4fdd\u5b58\uff0c\u4f46\u6682\u65f6\u65e0\u6cd5\u8bfb\u53d6\u5185\u6838\u7ebf\u8def\uff0c\u8bf7\u67e5\u770b\u65e5\u5fd7\u540e\u91cd\u8bd5\u3002",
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

}

async function ensureManagedProfileWithRetry(
	baseUrl: string,
	subscriptionUrl: string,
) {
	let lastError: unknown = null;
	for (let attempt = 0; attempt < 2; attempt += 1) {
		try {
			return await ensureManagedProfile(baseUrl, subscriptionUrl);
		} catch (error) {
			if (error instanceof NoticeOnlySubscription) throw error;
			lastError = error;
			await reportDiagnostic({
				stage: "subscription_sync",
				event: attempt < 1 ? "retry" : "failed",
				reason: classifyBluelayerError(error),
				attempt: attempt + 1,
			});
			if (attempt < 1) {
				await new Promise((resolve) => setTimeout(resolve, 800));
			}
		}
	}
	throw lastError instanceof Error
		? lastError
		: new Error(
				"\u8ba2\u9605\u540c\u6b65\u5931\u8d25\uff0c\u8bf7\u7a0d\u540e\u91cd\u8bd5",
			);
}

async function syncPackage(generation: number, baseUrl: string, user: UserInfo, force: boolean) {
	await withProfiles(generation, async () => {
		if (!hasPackage(user) || !user.pc_sub) {
			await clearManagedProfiles();
			await disableProxyForAuthReset();
			return;
		}
		if (!force) {
			const cache = await matchingSubscriptionCache(baseUrl, user.pc_sub);
			if (cache && Date.now() - cache.fetchedAt < BLUELAYER_SUBSCRIPTION_CACHE_TTL) {
				try {
					if (await restoreLocalRoutes(generation)) return;
				} catch (error) {
					checkSession(generation);
					await reportDiagnostic({ stage: "subscription_sync", event: "retry", reason: classifyBluelayerError(error) });
				}
			}
		}
		checkSession(generation);
		try { await ensureManagedProfileWithRetry(baseUrl, user.pc_sub); }
		catch (error) {
			if (!(error instanceof NoticeOnlySubscription)) throw error;
			user.noticeOnly = true;
			await clearManagedProfiles();
			await disableProxyForAuthReset();
		}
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
	const generation = ++sessionGeneration;
	bootstrapPromise = null;
	subscriptionRefreshPromise = null;
	localStorage.removeItem(BLUELAYER_SESSION_KEY);
	resetState();
	setState({ ready: true, checking: true });
	const cleanup = queueProfiles(async () => {
		await disableProxyForAuthReset();
		await clearManagedProfiles().catch(() => {});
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
			getManagedSubscriptionCache(); // Discard legacy plaintext subscription addresses.
			stored = await readStoredSession();
			checkSession(generation);
			if (!stored) {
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
			await syncPackage(generation, baseUrl, userInfo, false);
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
			if (!checkedAccount && stored?.cookie && stored.panelOrigin && hasPackage(stored.userInfo) &&
				stored.userInfo.pc_sub && Date.now() - stored.createdAt < BLUELAYER_SESSION_MAX_AGE &&
				await matchingSubscriptionCache(stored.panelOrigin, stored.userInfo.pc_sub)) {
				await withProfiles(generation, () => restoreLocalRoutes(generation)).catch(() => {});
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
	const generation = ++sessionGeneration;
	bootstrapPromise = null;
	subscriptionRefreshPromise = null;
	setState({ checking: true });
	try {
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

		const updateLogin = await v1Post(BLUELAYER_UPDATE_BASE_URL, "/v1/login", {
			username,
			password,
		}).catch(() => null);

		const userInfo = result.payload.data as UserInfo;
		await syncPackage(generation, baseUrl, userInfo, true);

		const session: StoredSession = {
			username,
			cookie: result.cookie,
			updateCookie: updateLogin?.cookie || "",
			panelIndex,
			panelOrigin: baseUrl,
			createdAt: Date.now(),
			userInfo,
		};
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
			checkSession(generation);
			const nextSession = { ...current, panelOrigin: baseUrl, userInfo };
			await saveStoredSession(nextSession, generation);
			checkSession(generation);
			setState({ session: nextSession });
			await syncPackage(generation, baseUrl, userInfo, true);
			if (userInfo.noticeOnly) await saveStoredSession(nextSession, generation);
			checkSession(generation);
			setState({ session: { ...nextSession }, restoreWarning: undefined });
			return nextSession;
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

export function startSubscriptionMaintenance() {
	let timer: number;
	let stopped = false;
	let retryAt = 0;
	const schedule = () => {
		window.clearTimeout(timer);
		const current = state.session;
		if (stopped || !current) return;
		const cached = getManagedSubscriptionCache();
		const accountDeadline = current.createdAt + BLUELAYER_SESSION_MAX_AGE;
		const next = Math.min(accountDeadline, Math.max(retryAt,
			(cached?.fetchedAt || current.createdAt) + BLUELAYER_SUBSCRIPTION_CACHE_TTL));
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
				if (!cache || Date.now() - cache.fetchedAt >= BLUELAYER_SUBSCRIPTION_CACHE_TTL) return;
				const restored = await withProfiles(generation, () => restoreLocalRoutes(generation));
				if (!restored) throw new Error("未找到本地线路配置");
			} catch {
				if (!stopped && generation === sessionGeneration) {
					await refreshBluelayerSubscription().catch(() => {
						if (generation === sessionGeneration)
							setState({ restoreWarning: "线路恢复失败，请点击线路旁的刷新按钮重试。" });
					});
				}
			} finally { recovering = false; }
		}, 200);
	};
	schedule();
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

export async function openPurchasePage() {
	const current = state.session;
	const resolved = await (current ? sessionPanel(current) : resolvePanel());
	const loginConfig = await fetchLoginConfig();
	const targetUrl = toAbsoluteUrl(
		resolved.baseUrl,
		loginConfig.purchase_path || "/user/shop",
	);

	await openBluelayerPanelWindow(
		targetUrl,
		"\u0042\u006c\u0075\u0065\u006c\u0061\u0079\u0065\u0072 \u5957\u9910\u4e2d\u5fc3",
		current?.panelOrigin && new URL(targetUrl).origin === new URL(current.panelOrigin).origin ? current.cookie : undefined,
		current?.panelOrigin,
	);
}

export async function openRechargePage() {
	const current = state.session;
	const resolved = await (current ? sessionPanel(current) : resolvePanel());
	const targetUrl = toAbsoluteUrl(resolved.baseUrl, "/user/code");

	await openBluelayerPanelWindow(
		targetUrl,
		"\u0042\u006c\u0075\u0065\u006c\u0061\u0079\u0065\u0072 \u4f59\u989d\u5145\u503c",
		current?.panelOrigin && new URL(targetUrl).origin === new URL(current.panelOrigin).origin ? current.cookie : undefined,
		current?.panelOrigin,
	);
}

export async function openForgotPasswordPage() {
	const current = state.session;
	const resolved = await (current ? sessionPanel(current) : resolvePanel());
	await openBluelayerPanelWindow(
		toAbsoluteUrl(resolved.baseUrl, "/password/reset"),
		"\u0042\u006c\u0075\u0065\u006c\u0061\u0079\u0065\u0072 \u627e\u56de\u5bc6\u7801",
	);
}

export async function openRegisterPage() {
	const current = state.session;
	const resolved = await (current ? sessionPanel(current) : resolvePanel());
	await openBluelayerPanelWindow(
		toAbsoluteUrl(resolved.baseUrl, "/auth/register"),
		"\u0042\u006c\u0075\u0065\u006c\u0061\u0079\u0065\u0072 \u6ce8\u518c",
	);
}

export async function openSupportPage() {
	const current = state.session;
	const { baseUrl } = await (current ? sessionPanel(current) : resolvePanel());
	const nav = await fetchConfigSegment<NavItemConfig[]>(baseUrl, "nav").catch(
		() => [],
	);
	const support = nav.find((item) =>
		(item.desc || "").includes("\u5ba2\u670d"),
	)?.link;
	const fallbackUrl = toAbsoluteUrl(baseUrl, "/user/shop");
	const targetUrl = toAbsoluteUrl(baseUrl, support || fallbackUrl);
	await openBluelayerPanelWindow(
		targetUrl,
		"\u0042\u006c\u0075\u0065\u006c\u0061\u0079\u0065\u0072 \u5ba2\u670d\u4e2d\u5fc3",
		current?.panelOrigin && new URL(targetUrl).origin === new URL(current.panelOrigin).origin ? current.cookie : undefined,
		current?.panelOrigin,
	);
}

export async function openInvitePage() {
	const current = state.session;
	const { baseUrl } = await (current ? sessionPanel(current) : resolvePanel());
	const targetUrl = toAbsoluteUrl(baseUrl, "/user/invite");

	await openBluelayerPanelWindow(
		targetUrl,
		"\u0042\u006c\u0075\u0065\u006c\u0061\u0079\u0065\u0072 \u9080\u8bf7\u8fd4\u5229",
		current?.panelOrigin && new URL(targetUrl).origin === new URL(current.panelOrigin).origin ? current.cookie : undefined,
		current?.panelOrigin,
	);
}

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
