import type { CheckoutRequest, CheckoutWindow } from "@/services/cmds";

type Account = {
	username?: string;
	true_name?: string;
	balance?: number;
	class?: number;
	class_expire?: string;
	traffic?: { total?: number };
};

function asNumber(value: unknown) {
	if (typeof value === "number") return Number.isFinite(value) ? value : null;
	if (typeof value !== "string" || !/^-?\d+(?:\.\d+)?$/.test(value.trim())) return null;
	return Number.isFinite(Number(value)) ? Number(value) : null;
}

export function checkoutBaseline(info: Account): CheckoutRequest["before"] {
	const balance = asNumber(info.balance);
	const cents = balance == null ? null : Math.round(balance * 100);
	const tier = asNumber(info.class);
	return {
		cents: Number.isSafeInteger(cents) ? cents : null,
		tier: tier != null && Number.isSafeInteger(tier) ? tier : null,
		expiry: typeof info.class_expire === "string" ? info.class_expire.trim() || null : null,
		total: asNumber(info.traffic?.total),
	};
}

export function sameCheckoutAccount(login: string, previous: Account, info: Account) {
	const normalize = (s?: string) => typeof s === "string" ? s.trim().toLowerCase() : "";
	const name = normalize(info.username);
	if (name) return name === normalize(previous.username) || name === normalize(login);
	const alternate = normalize(info.true_name);
	return Boolean(alternate && (alternate === normalize(previous.true_name) || alternate === normalize(login)));
}

export function paymentConfirmed(text: string) {
	try {
		const reply = JSON.parse(text);
		return reply?.ret === 1 && reply.result === true;
	} catch {
		return false;
	}
}

// A successful response is only a hint. Wait for the issuing panel to
// reflect the credit or new entitlement, not just an order or traffic usage.
export function checkoutApplied(entry: CheckoutWindow, info: Account, active: boolean, paid: boolean, elapsedMs: number) {
	const { before, receipt } = entry;
	const after = checkoutBaseline(info);
	if (entry.kind === "recharge") {
		return (receipt === "cash" || /^paid:[a-f0-9]{8}$/i.test(receipt ?? "") ||
			(paid && /^order:[a-f0-9]{8}$/i.test(receipt ?? ""))) &&
			before.cents != null && after.cents != null && after.cents > before.cents;
	}
	if (receipt !== "purchase" || !active || !after.tier || after.tier < 1) return false;
	// A repeat purchase may reset the same quota without changing the tier
	// or expiry. Allow the plan data to settle before considering its debit.
	return (before.tier != null && before.tier !== after.tier) ||
		(after.expiry != null && after.expiry !== before.expiry) ||
		(before.total != null && after.total != null && after.total !== before.total) ||
		(elapsedMs >= 30000 && before.cents != null && after.cents != null && after.cents < before.cents);
}
