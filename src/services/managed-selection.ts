// The virtual profile ID is shared across accounts. Scope each preference to the
// normalized subscription digest, and only ever store digests of route choices.
export const MANAGED_PROFILE_ID = "bluelayer-memory";
let active: { hash: string } | null = null;

export const currentSelectionScope = () => active;

export function setSelectionScope(hash: string | null) {
	if (hash !== active?.hash) active = hash ? { hash } : null;
}

export async function sha256(text: string) {
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

const preferenceKey = (hash: string) => "bluelayer_choices_v1:" + hash;

function readChoices(hash: string): Record<string, string> {
	try {
		const parsed = JSON.parse(localStorage.getItem(preferenceKey(hash)) || "{}");
		const digest = /^[a-f0-9]{64}$/;
		return Object.fromEntries(Object.entries(parsed).filter(([key, value]) =>
			digest.test(key) && typeof value === "string" && digest.test(value))) as Record<string, string>;
	} catch {
		return {};
	}
}

export async function rememberManagedChoice(
	scope: NonNullable<typeof active>, group: string, node: string,
) {
	const key = await sha256(JSON.stringify([scope.hash, group]));
	const value = await sha256(JSON.stringify([key, node]));
	if (scope !== active) return;
	const choices = readChoices(scope.hash);
	choices[key] = value;
	localStorage.setItem(preferenceKey(scope.hash), JSON.stringify(choices));
}

// Match only the *current* selector members. Do not reconstruct old nodes,
// redirect a removed choice or persist a provider response.
type Snapshot = Record<string, { type?: string; all?: string[]; now?: string } | undefined>;
export async function restoreManagedChoices(
	read: () => Promise<{ proxies: Snapshot }>,
	select: (group: string, node: string) => Promise<unknown>,
) {
	const scope = active;
	if (!scope) return;
	const choices = readChoices(scope.hash);
	if (!Object.keys(choices).length) return;
	const { proxies } = await read();
	for (const [group, selector] of Object.entries(proxies)) {
		if (selector?.type !== "Selector" || !Array.isArray(selector.all)) continue;
		const key = await sha256(JSON.stringify([scope.hash, group]));
		if (!choices[key]) continue;
		const nodes = selector.all;
		const digests = await Promise.all(nodes.map(node => sha256(JSON.stringify([key, node]))));
		if (scope !== active) return;
		const node = nodes[digests.indexOf(choices[key])];
		if (node && node !== selector.now) await select(group, node).catch(() => {});
	}
}
