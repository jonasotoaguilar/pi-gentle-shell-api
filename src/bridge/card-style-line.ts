// The host's own `Card style` line: where it is, how it is extended, and the ONE place its name lives.
//
// Gentle Shell builds the line itself (`extensions/gentle-shell.ts:3634-3651`): one row per value of
// its own `CARD_STYLE` union, in category `Cards`, all sharing `choice.setting === "Card style"`, each
// with its own `current()` reading the host's preference document and its own `action()` writing it
// (`:3637-3649`, `resolveCardStyle`/`writeCardStyle` from `lib/card-style-policy.ts`). The host
// coalesces consecutive rows that share a setting into one rendered line
// (`lib/visual-customize-view.ts:396-403`, `last?.setting === row.choice.setting`).
//
// That is the whole seam. The bridge does not add a second line, does not rename the host's, does not
// reimplement `neon`/`float` and never writes the host's preference document: at capture it splices
// the host's rows out of the array, puts the SAME objects back at the same index, and appends one row
// per registered style sharing that setting. The host then draws one line —
// `Card style  ● neon ○ float ○ cute` — in the position it chose.
//
// Every name this depends on is declared here once, so a renamed setting is a single place to look and
// a single thing to report. When it stops matching, `findCardStyleLine` finds nothing, the mode becomes
// `separate` and the caller contributes the bridge's own `API card style` line
// (`./card-style-rows.ts`), which the diagnostics record reports. Nothing is guessed and nothing is
// silently dropped.
//
// What the v2 contract owns and this module does not repeat: the host's own values are
// `RESERVED_CARD_STYLES` (`src/contract/card-styles.ts`), refused as an id and as a label at
// registration, and a label is unique across owners on that one line. So no id list lives here.
//
// Host coupling, re-verified against the Gentle Shell checkout (HEAD 25e0b0df1; the oracle's citations
// had drifted): category `Cards` at `extensions/gentle-shell.ts:3634`, the rows at `:3637-3649`, the
// shared setting at `:3649`, and the host's own style values in `lib/shell-card.ts:33-36`.

import type { HostCustomizeRow } from "./host-types.ts";

/** The category that holds the host's line (`extensions/gentle-shell.ts:3634`). */
export const HOST_CARD_STYLE_CATEGORY = "Cards";

/**
 * The `choice.setting` the host's rows share (`extensions/gentle-shell.ts:3649`). A change here is a
 * host change, not a bridge bug: the locator finds nothing and the fallback line takes over.
 */
export const HOST_CARD_STYLE_SETTING = "Card style";

/** The values the host's own rows carry (`lib/shell-card.ts:33-36`, rows at `:3637-3649`). */
export const HOST_CARD_STYLE_VALUES: readonly string[] = Object.freeze(["neon", "float"]);

/** The bridge's own pass-through value: no repaint, the host's frame untouched. */
export const CARD_STYLE_NATIVE = "native";

/** Where one run of rows sharing the host's setting sits in the captured array. */
export interface CardStyleLineRange {
	start: number;
	count: number;
}

/**
 * Whether one row belongs to the host's line. Both the category and the setting must match: the
 * setting alone could be shared by another category, and the category alone says nothing.
 */
function isHostStyleRow(row: unknown): boolean {
	if (row === null || typeof row !== "object") return false;
	const candidate = row as { category?: unknown; choice?: unknown };
	if (candidate.category !== HOST_CARD_STYLE_CATEGORY) return false;
	const choice = candidate.choice;
	if (choice === null || typeof choice !== "object") return false;
	return (choice as { setting?: unknown }).setting === HOST_CARD_STYLE_SETTING;
}

/**
 * The host's line: the FIRST maximal run of consecutive rows that carry the host's setting in `Cards`.
 * Absent means "the host's shape is not what the bridge knows" — the caller reports that instead of
 * appending a second `Card style` line somewhere else.
 */
export function findCardStyleLine(rows: readonly HostCustomizeRow[]): CardStyleLineRange | undefined {
	const start = rows.findIndex((row) => isHostStyleRow(row));
	if (start === -1) return undefined;
	let end = start;
	while (end + 1 < rows.length && isHostStyleRow(rows[end + 1])) end += 1;
	return { start, count: end - start + 1 };
}

/** The default adapter, compared by identity so a no-op call can skip the splice entirely. */
const identityRow = (row: HostCustomizeRow): HostCustomizeRow => row;

/**
 * Splice the registered value rows into the host's line, in place, keeping the host's own rows at
 * their index. `adaptHostRow` may return a replacement for a host row (the bridge wraps `current()`
 * and `action()`), and receives the row itself so the caller can build a shallow clone; returning the
 * row unchanged is the identity default.
 *
 * Returns the range the line now covers, or `undefined` when the line could not be located OR the
 * array refuses the edit (frozen, sealed, not extensible) — both mean "use the separate line", and
 * neither throws into the host's menu build.
 */
export function spliceCardStyleValues(
	rows: HostCustomizeRow[],
	values: readonly HostCustomizeRow[],
	adaptHostRow: (row: HostCustomizeRow) => HostCustomizeRow = identityRow,
): CardStyleLineRange | undefined {
	const range = findCardStyleLine(rows);
	if (range === undefined) return undefined;
	if (values.length === 0 && adaptHostRow === identityRow) return range;
	// An array that cannot grow cannot receive our values; the host's own rows stay exactly where they
	// are, and the caller contributes the separate line instead of half-editing this one.
	if (!Object.isExtensible(rows) || Object.isSealed(rows) || Object.isFrozen(rows)) return undefined;

	const hostRows = rows.slice(range.start, range.start + range.count).map((row) => adaptHostRow(row));
	rows.splice(range.start, range.count, ...hostRows, ...values);
	return { start: range.start, count: range.count + values.length };
}
