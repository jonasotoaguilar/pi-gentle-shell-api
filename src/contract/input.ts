// Reading a registration a plugin wrote in JavaScript.
//
// The shapes are declared (`./types.ts`), but a plugin is JavaScript at runtime, so every field is
// checked when it arrives. These helpers keep that reading in one place: the page surface and the row
// surface must not disagree about what a field is, and a report must be able to print a bad value the
// same way on both.

/** A plugin-written object, before any of its declared fields are trusted. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One declared field of a registration object, or `undefined` when there is no object at all. */
export function readField(source: unknown, field: string): unknown {
	return isRecord(source) ? source[field] : undefined;
}

/** Non-empty text: an id, a visible name, a setting. */
export function isText(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

/**
 * A function field of the declared shape. The runtime rule is `typeof value === "function"`; the type
 * parameter is the shape the contract declared, and what the function returns is checked where it is
 * called, because a shape cannot be proven by reading a function.
 */
export function readFunction<T>(value: unknown): T | undefined {
	return typeof value === "function" ? (value as T) : undefined;
}

/** One short phrase for a report, so the message stands without the source that produced it. */
export function describeValue(value: unknown): string {
	if (typeof value === "string") return JSON.stringify(value);
	if (typeof value === "object" && value !== null) return Array.isArray(value) ? "an array" : "an object";
	return String(value);
}
