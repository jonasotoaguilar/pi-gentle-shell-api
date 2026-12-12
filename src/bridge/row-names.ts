// The row-name SHAPE: one rule, enforced where the bridge stages a provider's rows.
//
// A row name is what a human reads where a setting line's name goes — a provider's `choice.setting`,
// or the label of a row it contributes. Gentle Shell names its own rows in one to three plain words
// (`Card style`), so `Bash card → Bash rendering` is a breadcrumb with an arrow and a repeated
// qualifier, not a name.
//
// Where the rule lives in v2:
// - a section's and a card style's toggle text is checked by the CONTRACT at registration
//   (`src/contract/sections.ts`, `src/contract/card-styles.ts`), so this module does not repeat it;
// - a provider row exists only when its `rows(ctx)` runs, which happens on the host side, so the
//   shape, the reserved page and their records live here and the capture/staging code applies them;
// - the REQUIRED preview is also the contract's now (`buildRows` refuses a row without one), so it is
//   not re-implemented here.
//
// The rule rejects and reports, never rewrites: the offending string is recorded verbatim so the
// author can find it, and the row simply does not exist. Derivation (`./row-labels.ts`) is the one
// place that transforms text, and it applies the same shape, so a derived name can never be rejected.
//
// The record is process-global on a `Symbol.for` slot: two evaluated copies must report the same
// facts, and it is keyed by surface + id + field so a corrected registration replaces its own record
// instead of accumulating history.

/** A row name is at most this many words. One word is a name (`stats`); four is a sentence. */
export const MAX_ROW_NAME_WORDS = 3;

/**
 * Characters that make a name read as a structure rather than a name: arrows, the colon, the dot, the
 * pipe, both slashes and the bracket family.
 */
export const ROW_NAME_MARKS: readonly string[] = [
	"→",
	"←",
	"↑",
	"↓",
	":",
	".",
	"|",
	"/",
	"\\",
	"[",
	"]",
	"(",
	")",
	"{",
	"}",
];

/** The ways a row can be refused by this module. */
export type RowNameRule = "mark" | "words" | "reserved category";

export interface RowNameProblem {
	rule: RowNameRule;
	/** One sentence naming the offending text and the rule; reported verbatim. */
	reason: string;
}

/** The mark rule, quoted in every rejection it produces so the reason stands on its own. */
const MARK_RULE = "a row name is one to three plain words with no arrow, colon, dot, pipe, slash or bracket";
/** The word rule, likewise. */
const WORD_RULE = "a row name is one to three plain words";

/** Where a rejected name came from: always a provider's staged rows. */
export type RowNameSurface = "rows";

/** Which part of a row carried it. */
export type RowNameField = "line name" | "row label" | "category";

/**
 * The page Gentle Shell owns and works differently: `Keymaps` captures keys and writes
 * `keymaps.json` (`/home/jona/dev/upstream/gentle-shell/lib/keymaps.ts:15`), and its rows promise
 * `Enter assign` both in their own hint (`lib/keymaps-customize.ts:25`) and in the page footer
 * (`lib/visual-customize-view.ts:40`). A plugin row there would be advertised as an assignable binding
 * and could never honour it, so the whole page is closed.
 */
export const RESERVED_CATEGORIES: readonly string[] = ["Keymaps"];

/** Why a reserved page is closed, quoted by every refusal so the reason stands on its own. */
export const RESERVED_CATEGORY_RULE =
	"works differently in the host (its own key capture and footer); not open to plugins yet";

/**
 * The reserved page this value names, or `undefined` when a plugin may use it. Compared trimmed and
 * case-insensitively: `KEYMAPS` would render a second page next to the host's own, so a near match is
 * refused instead of creating a twin.
 */
export function reservedCategory(category: unknown): string | undefined {
	if (typeof category !== "string") return undefined;
	const wanted = category.trim().toLowerCase();
	return RESERVED_CATEGORIES.find((reserved) => reserved.toLowerCase() === wanted);
}

/**
 * Drop one provider row that asked for a reserved page, and record the refusal verbatim. Returns
 * `true` when the row was refused, so the caller drops exactly that row and keeps its siblings.
 */
export function rejectReservedCategory(providerId: string, category: unknown): boolean {
	const reserved = reservedCategory(category);
	if (reserved === undefined) return false;
	const value = typeof category === "string" ? category : String(category);
	recordRowNameRejection({
		surface: "rows",
		id: providerId,
		field: "category",
		value,
		rule: "reserved category",
		reason: `it is the reserved category ${JSON.stringify(reserved)}, which ${RESERVED_CATEGORY_RULE}`,
	});
	return true;
}

/** One rejected name, kept verbatim so the author can find it and fix it. */
export interface RowNameRejection {
	surface: RowNameSurface;
	/** The provider id the name belonged to. */
	id: string;
	field: RowNameField;
	/** The offending string, EXACTLY as the author wrote it. Never rewritten. */
	value: string;
	rule: RowNameRule;
	reason: string;
}

/** The words in a name; the trim means runs of spaces and a padded string are not extra words. */
function wordCount(text: string): number {
	const trimmed = text.trim();
	return trimmed === "" ? 0 : trimmed.split(/\s+/u).length;
}

/**
 * What is wrong with this name, or `undefined` when it is a usable row name.
 *
 * Checks run in a fixed order — marks first, then the word limit — so the reported reason is
 * deterministic: `Bash card → Bash rendering` is a mark violation, and the author is told about the
 * arrow, the defect the user actually saw.
 */
export function rowNameProblem(value: string): RowNameProblem | undefined {
	const text = String(value);
	for (const mark of ROW_NAME_MARKS) {
		if (text.includes(mark)) return { rule: "mark", reason: `it contains ${JSON.stringify(mark)}; ${MARK_RULE}` };
	}
	const count = wordCount(text);
	if (count < 1 || count > MAX_ROW_NAME_WORDS) {
		return { rule: "words", reason: `it has ${count} words; ${WORD_RULE}` };
	}
	return undefined;
}

/** Stable process-global slot, like the registry: two copies must agree. */
const ROW_NAMES_KEY: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/row-names");

interface RowNameState {
	/** One record per surface + id + field, in the order the first rejection appeared. */
	rejections: RowNameRejection[];
}

function rowNamesHost(): Record<symbol, RowNameState | undefined> {
	return globalThis as unknown as Record<symbol, RowNameState | undefined>;
}

function rowNameState(): RowNameState {
	const host = rowNamesHost();
	const existing = host[ROW_NAMES_KEY];
	if (existing !== undefined && Array.isArray(existing.rejections)) return existing;
	const created: RowNameState = { rejections: [] };
	host[ROW_NAMES_KEY] = created;
	return created;
}

function sameSlot(
	a: RowNameRejection,
	b: Pick<RowNameRejection, "surface" | "id" | "field" | "value">,
): boolean {
	return a.surface === b.surface && a.id === b.id && a.field === b.field && a.value === b.value;
}

/**
 * Record a rejection, replacing an identical one so a build cannot grow the list by repeating itself.
 * Two DIFFERENT offending strings from one registration are two records: each is a name the author
 * has to fix, and collapsing them would hide one.
 */
export function recordRowNameRejection(rejection: RowNameRejection): void {
	const state = rowNameState();
	const index = state.rejections.findIndex((candidate) => sameSlot(candidate, rejection));
	if (index === -1) state.rejections.push(rejection);
	else state.rejections[index] = rejection;
}

/**
 * Forget every rejection for one registration: a build or a re-registration is the new evidence, so a
 * name that is no longer in force is no longer reported.
 */
export function clearRowNameRejections(surface: RowNameSurface, id: string): void {
	const state = rowNameState();
	for (let index = state.rejections.length - 1; index >= 0; index -= 1) {
		const candidate = state.rejections[index];
		if (candidate !== undefined && candidate.surface === surface && candidate.id === id) {
			state.rejections.splice(index, 1);
		}
	}
}

/**
 * Apply the rule to one name: record a violation and return `true`, or record nothing and return
 * `false`. The caller decides what "rejected" means (drop the row), and the caller clears a previous
 * record when its new state has no violation — only it knows whether the name it is checking replaced
 * the earlier one or sits beside it.
 */
export function rejectRowName(surface: RowNameSurface, id: string, field: RowNameField, value: string): boolean {
	const problem = rowNameProblem(value);
	if (problem === undefined) return false;
	recordRowNameRejection({ surface, id, field, value: String(value), rule: problem.rule, reason: problem.reason });
	return true;
}

/** A fresh copy, so a report cannot mutate the registry. */
export function getRowNameRejections(): RowNameRejection[] {
	return rowNameState().rejections.map((rejection) => ({ ...rejection }));
}

/** Test-only seam; deliberately not re-exported from `./index.ts`. */
export function resetRowNameRejectionsForTests(): void {
	rowNameState().rejections.length = 0;
}
