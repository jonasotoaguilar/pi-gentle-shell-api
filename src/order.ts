// The declared contribution order: `plugins.json` names owners, never ids, and
// every read point applies it at use time.
//
// The package ships only this parser: the host owns the file read, its error
// handling and the decision to fall back to insertion order. Leaf on purpose, so
// any read point may import it: no filesystem, no Pi API, no host internals.

/** The only `plugins.json` shape this parser accepts. Anything else is ignored, never guessed. */
export const PLUGINS_SCHEMA = "gentle-pi.plugins/v1";

/**
 * Why no owner order came out of the text: `none` means it was accepted. Every
 * other value names the check that failed, so a host can tell a maintainer which
 * one instead of printing a generic "malformed".
 */
export type PluginOrderReason = "none" | "not-json" | "wrong-schema" | "wrong-shape";

/** One parse attempt: the owner order when the text is accepted, and why not otherwise. */
export interface PluginOrderParse {
	/** The accepted owner order, `undefined` when the text is not a valid file. */
	order: string[] | undefined;
	reason: PluginOrderReason;
}

/**
 * The explicit owner order and the check that decided it. Two keys exactly,
 * this schema, and no coercion, so a hand edit is accepted or reported, never
 * half-read.
 */
export function parsePluginOrderText(raw: string): PluginOrderParse {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return { order: undefined, reason: "not-json" };
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) return { order: undefined, reason: "wrong-shape" };
	const record = value as Record<string, unknown>;
	if (Object.keys(record).length !== 2 || !("schema" in record) || !("order" in record)) {
		return { order: undefined, reason: "wrong-shape" };
	}
	if (record.schema !== PLUGINS_SCHEMA) return { order: undefined, reason: "wrong-schema" };
	const order = record.order;
	if (!Array.isArray(order) || !order.every((owner) => typeof owner === "string" && owner.length > 0)) {
		return { order: undefined, reason: "wrong-shape" };
	}
	return { order: [...order], reason: "none" };
}

/**
 * The explicit owner order, `undefined` when the text is not a valid file.
 * Mirrors `parsePluginOrderText`: the same two keys, the same schema, no
 * coercion.
 */
export function parsePluginOrderFile(raw: string): string[] | undefined {
	return parsePluginOrderText(raw).order;
}
