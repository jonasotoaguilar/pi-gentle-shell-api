// Turning visible text into a row LABEL.
//
// Gentle Shell prints `choice.setting` as a toggle line's name, so anything the bridge puts there is
// read by a human, and an id is not a label: `section: acme.music` is a prefix nobody asked for plus a
// dotted internal key.
//
// What the bridge still owns in v2 is the CARD STYLE label. A section's toggle text — the author's
// `rowLabel`, the derived title, the ordinal disambiguation and the shape check — is the contract's
// (`src/contract/sections.ts` renders `rowLabel`), so this module deliberately does not carry a second
// copy of it; its tests keep the section behaviour as PRESERVE assertions through that renderer.
//
// The rule for a card style, in one place so the two surfaces cannot drift:
// - `rowLabel`, when the author gives one, is used verbatim — the author knows what a user reads. Its
//   shape is checked at registration by the contract.
// - otherwise the bridge derives one from the visible text the author already wrote (`label`):
//   lowercase words joined by single spaces, the id never read, clamped to the same word limit, so a
//   derived name always passes the shape check.
//
// The derivation is exported from `./index.ts`: a host that paints its own panel needs the same rule,
// and a second copy of it is exactly how two labels drift apart.

import { MAX_ROW_NAME_WORDS } from "./row-names.ts";

/** Possessives lose the apostrophe instead of splitting one word in two: `Loon's` → `loons`. */
const APOSTROPHES = /['’]/gu;
/** `XMLHttp` → `XML Http`, before the lower→upper rule below runs on the remainder. */
const ACRONYM_BREAK = /(\p{Lu}+)(\p{Lu}\p{Ll})/gu;
/** `usageCost` → `usage Cost`. */
const CAMEL_BREAK = /(\p{Ll}|\p{N})(\p{Lu})/gu;
/** Everything that is not a letter or a digit: dots, dashes, arrows, runs of spaces. */
const NON_WORD = /[^\p{L}\p{N}]+/gu;

/**
 * The readable form of one piece of visible text: lowercase words joined by single spaces, with every
 * non-word character — a dot above all — turned into a word break.
 *
 * Returns the empty string when the text carries no letters or digits at all (`"···"`); the caller
 * then uses its surface's fallback word rather than inventing an id-shaped label.
 */
export function deriveRowLabel(text: string): string {
	return String(text)
		.replace(APOSTROPHES, "")
		.replace(ACRONYM_BREAK, "$1 $2")
		.replace(CAMEL_BREAK, "$1 $2")
		.replace(NON_WORD, " ")
		.trim()
		.toLowerCase();
}

/** The card-style counterpart, used for a label that carries no words. */
export const CARD_STYLE_LABEL_FALLBACK = "card style";

/**
 * Apply the row-name shape to derived text: the same one-to-three-plain-words limit the shape rule
 * enforces on an author's name. Marks are already gone — `NON_WORD` turned every one of them into a
 * word break — so clamping is what keeps a long label from deriving a name the rule would reject.
 *
 * Clamping is the ONLY transformation performed here, and it is confined to text the bridge derives
 * itself: an author's own `rowLabel` is never rewritten.
 */
function clampWords(text: string): string {
	return text
		.split(" ")
		.filter((word) => word !== "")
		.slice(0, MAX_ROW_NAME_WORDS)
		.join(" ");
}

/** The label a card style's row reads: the author's `rowLabel`, else the style `label`. */
export function cardStyleRowLabelText(style: { readonly label: string; readonly rowLabel?: string }): string {
	if (style.rowLabel !== undefined) return style.rowLabel;
	const derived = clampWords(deriveRowLabel(style.label));
	return derived === "" ? CARD_STYLE_LABEL_FALLBACK : derived;
}
