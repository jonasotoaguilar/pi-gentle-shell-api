// The `Card style` rows: the host's own line, extended, with a reported fallback — and the bridge's
// OWN `float`/`neon` switch beside it.
//
// Ported from `odd-worktree/lib/shell-api/card-style-rows.ts` (12e9b9a) and adapted to contract v2.
//
// ## Two modes for the registered styles, and exactly one is live
//
// - **`extended`** — the host's rows were located in the captured array and spliced, so the bridge
//   appends one row per registered style to that SAME line (`./card-style-line.ts` explains the
//   splice). The host's own row objects keep their own `current()`/`action()`, so the host's
//   preference document keeps being read and written by the host; only their answers are wrapped, so
//   exactly one value can ever be current.
// - **`separate`** — the host's line could not be located (renamed setting, a narrower host, no
//   capture at all). The bridge then contributes its own line, `API card style`, with `native` plus
//   every registered style. `native` means "the bridge leaves the conversation alone". The mode is
//   recorded so the diagnostics record can say which line the user is actually seeing.
//
// ## Why the fallback is a provider and not more splicing
//
// A provider's rows move as one block (`src/contract/rows.ts` orders blocks and coalesces settings
// within one owner), so they can never be consecutive with the host's own `Card style` rows and can
// never join that line — which is exactly why the fallback uses a DIFFERENT setting name and label,
// and why the extended mode does not use a provider at all. The provider exists only while the
// separate line is what the user sees; a successful splice disposes it, so the bridge never
// contributes two lines.
//
// ## The rule the package's own `Card style` switch obeys
//
// The host OWNS the `neon`/`float` choice, and while it paints its own `Card style` line the package
// contributes no second line under that same setting name for the same choice: the host's line already
// carries those values with the host's own `current()` and `action()`, so a provider adding them would
// either repeat the values on that line or draw a second line with the same name and two bullets for
// one choice. The switch is therefore registered only while the last build could NOT locate the host's
// own line — the same case that makes the fallback line necessary — and it is withdrawn in the build
// that finds it. `cardStyleSwitchRows()` remains a pure builder, so a consumer's own settings panel
// still draws those rows without asking the host's Customize for a second line.
//
// ## Identity is `(owner, id)`, and the visible line stays honest about it
//
// `snapshotCardStyles()` answers the contract's `(order, owner, id)` order, and the contract already
// guarantees two things this module relies on instead of re-checking: a label is unique across owners
// on that one line, and the host's own values are reserved as ids and as labels. Ids, however, may
// repeat across owners — two owners may both call a style `cute`. The stored selection names an ID,
// so the contract resolves it to the first live style in its own order; a row whose `(owner, id)` is
// not the resolved one therefore cannot be current, and pressing it must not silently flip the bullet
// onto another owner's value. That case is REPORTED (S5) instead of merged.
//
// ## The bridge's own switch, with the host coupling INJECTED
//
// The original resolved Gentle Shell's `lib/cards/card-style.ts` at runtime through a
// `createRequire(import.meta.url)` loader. That module no longer exists upstream (it is
// `lib/card-style-policy.ts`, and its writer THROWS where the oracle expected `{ ok, reason }`), and a
// runtime `require` is a host coupling this package does not ship. Here the coupling is injected, and
// the live style is read from a `Symbol.for` slot: nothing is `require`d, and the only `node:` module
// this path reaches is the contract store's own file IO, which every bridge surface already uses.
//
// - the APPLIED style is the host's own live announcement, `Symbol.for("gentle-pi.card-style")`,
//   which `lib/shell-card.ts:40-49` writes and reads (so the host's choice is mirrored, not guessed);
// - the PREFERENCE DOCUMENT is the host's (`lib/card-style-policy.ts`), so it is read and written
//   through an injected `CardStylePreference` — a second reader/writer of that document is exactly the
//   duplication this package refuses to ship. Without one, the editable switch reports one sentence
//   and writes nothing.

import { recordNotice } from "./notices.ts";
import {
	CARD_STYLE_NATIVE,
	HOST_CARD_STYLE_CATEGORY,
	HOST_CARD_STYLE_SETTING,
	HOST_CARD_STYLE_VALUES,
	findCardStyleLine,
	spliceCardStyleValues,
} from "./card-style-line.ts";
import { refreshCardStyleSurfaces } from "./card-style-wiring.ts";
import { registerShellApiRows, snapshotCardStyles } from "./bus.ts";
import { requestSurfaceRepaint } from "./repaint.ts";
import { cardStyleRowLabelText } from "./row-labels.ts";
import { BRIDGE_STORE_OWNER } from "./visibility.ts";
import { SINGLE_VALUE_KEY, readStoredSelection, writeStoredSelection } from "./tool-design-wiring.ts";
import type { HostCustomizeRow } from "./host-types.ts";
import { isRecord } from "../contract/input.ts";
import { resolveCardStyleSelection } from "../contract/selections.ts";
import { cardStylePreview } from "../contract/card-styles.ts";
import { createStoreSurface, type StoreSurface } from "../contract/store.ts";
import type { CardStyle, Disposer, Row, RowPreview, RowProviderInput } from "../contract/types.ts";

/** The fallback provider's id; it is the bridge's own registration, never a plugin's. */
export const CARD_STYLE_ROWS_PROVIDER_ID = "shell-api.card-styles";

/**
 * The setting of the bridge's OWN line, used only in `separate` mode. Deliberately not the host's
 * `Card style`: a second row sharing that setting, appended somewhere else in the array, would not
 * join the host's line and would make the diagnostics record report a duplicate.
 */
export const CARD_STYLE_FALLBACK_SETTING = "API card style";

/**
 * The fallback line's own label; it names the line, and no value repeats it.
 *
 * Same vocabulary as every other row name: one to three plain words, no arrow, colon, dot, pipe,
 * slash or bracket. The bridge enforces that shape on plugins (`./row-names.ts`), so its own line
 * reads the same way — `API card style`.
 */
export const CARD_STYLE_ROW_LABEL = "API card style";

/** Which line the user sees: the host's, extended, or the bridge's own. */
export type CardStyleRowMode = "extended" | "separate";

// ---------------------------------------------------------------------------------------------
// The user's selection: the contract's store seam, and one file of the bridge's own
// ---------------------------------------------------------------------------------------------

/**
 * The key the card-style switch stores under in the bridge's ONE selection document. The contract asks
 * a `card-style` reader for the key `style` (`CARD_STYLE_SWITCH`); the space holds a single value, so
 * `readStoredSelection` answers any key it is asked with.
 */
export const CARD_STYLE_STORE_KEY = SINGLE_VALUE_KEY;

/**
 * The persisted selection: a style id, or `native` for "the bridge does not touch the conversation".
 * Anything unreadable, empty or not a string falls back to `native` — a hand-edited file can never
 * select a style the user did not choose, and `native` is always safe.
 */
export function getCardStyleSelection(): string {
	const stored: unknown = readStoredSelection("card-style", SINGLE_VALUE_KEY);
	return typeof stored === "string" && stored.trim() !== "" ? stored : CARD_STYLE_NATIVE;
}

/**
 * Persist the selection, FIRST and synchronously: the host repaints after an action returns and
 * re-reads `current()` when it does, so the bullet cannot land on a value that was never written.
 */
export function setCardStyleSelection(id: string): void {
	writeStoredSelection("card-style", SINGLE_VALUE_KEY, id);
}

/**
 * The `card-style` switch's reader, for the one seam the host installs
 * (`setSelectionStore(cardStyleSelectionReader)` in `src/contract/selections.ts`).
 *
 * The key is not inspected: the bridge stores one card-style selection, and the contract asks for it
 * with the line's own key. A reader that answered a second key from this file would claim a switch it
 * does not hold, so any other space answers `undefined` — "no selection", the host's own output.
 */
export function cardStyleSelectionReader(kind: string, _key: string): string | undefined {
	return kind === "card-style" ? getCardStyleSelection() : undefined;
}

// ---------------------------------------------------------------------------------------------
// The row state: process-global, like every other piece of bridge state
// ---------------------------------------------------------------------------------------------

interface CardStyleRowState {
	/** `separate` until a capture proves the host's line is there. */
	mode: CardStyleRowMode;
	/** Whether the wiring asked for the fallback line at all (it does not exist before arming). */
	wanted: boolean;
	/** Whether the wiring asked for the package's own `neon`/`float` switch. */
	wantedSwitch: boolean;
	/** Whether the last build located the host's OWN `Card style` line, splicable or not. */
	hostLine: boolean;
	/** The live fallback registration's disposer, while it is registered. */
	disposeFallback?: Disposer;
	/** The live switch registration's disposer, while it is registered. */
	disposeSwitch?: Disposer;
}

/** Process-wide, versioned slot: a second evaluated copy must see the same mode. */
const ROW_STATE: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/card-style-rows");

function rowHost(): Record<symbol, CardStyleRowState | undefined> {
	return globalThis as unknown as Record<symbol, CardStyleRowState | undefined>;
}

function isRowState(value: unknown): value is CardStyleRowState {
	if (!isRecord(value)) return false;
	return value.mode === "extended" || value.mode === "separate";
}

function rowState(): CardStyleRowState {
	const host = rowHost();
	const existing = host[ROW_STATE];
	if (isRowState(existing)) {
		if (typeof existing.wanted !== "boolean") existing.wanted = false;
		if (typeof existing.wantedSwitch !== "boolean") existing.wantedSwitch = false;
		if (typeof existing.hostLine !== "boolean") existing.hostLine = false;
		return existing;
	}
	const created: CardStyleRowState = { mode: "separate", wanted: false, wantedSwitch: false, hostLine: false };
	host[ROW_STATE] = created;
	return created;
}

/** The line the last capture settled on. Reported by the diagnostics record. */
export function cardStyleRowMode(): CardStyleRowMode {
	return rowState().mode;
}

/** Test-only seam; deliberately not re-exported from `./bridge`. */
export function resetCardStyleRowStateForTests(): void {
	const state = rowState();
	const disposeFallbackNow = state.disposeFallback;
	const disposeSwitchNow = state.disposeSwitch;
	state.disposeFallback = undefined;
	state.disposeSwitch = undefined;
	state.wanted = false;
	state.wantedSwitch = false;
	state.hostLine = false;
	state.mode = "separate";
	disposeFallbackNow?.();
	disposeSwitchNow?.();
}

// ---------------------------------------------------------------------------------------------
// One value per registered style
// ---------------------------------------------------------------------------------------------

/**
 * The picture the user sees for a value: the style's own when it declared one, and the derived sentence
 * otherwise. A preview runs while the menu is being rendered, so the contract asks it lazily and answers
 * `undefined` for a throwing or malformed one — the derived literal is the fallback, never an exception.
 */
function previewFor(style: CardStyle): RowPreview {
	return (
		cardStylePreview(style) ?? {
			title: `${HOST_CARD_STYLE_CATEGORY} · ${style.label}`,
			sample: `${style.label}: every card the host drew is repainted with this style's frame`,
		}
	);
}

/** What the contract resolved for the stored selection right now, read live on every call. */
function resolvedSelection() {
	return resolveCardStyleSelection();
}

/** Whether the resolved selection is EXACTLY this style — the pair, never the bare id. */
function isSelected(style: CardStyle): boolean {
	const resolved = resolvedSelection();
	return resolved.kind === "design" && resolved.style.owner === style.owner && resolved.style.id === style.id;
}

/**
 * The style another owner already answers for under this id, or `undefined` when this one is the
 * resolved one. Two owners may register the same id (the identity is the pair) while the stored
 * selection names only an id, so the row that cannot be addressed is the one this finds.
 */
function shadowedBy(style: CardStyle): CardStyle | undefined {
	const resolved = resolvedSelection();
	if (resolved.kind !== "design" || resolved.style.id !== style.id) return undefined;
	return resolved.style.owner === style.owner ? undefined : resolved.style;
}

/**
 * Select a style and repaint both surfaces.
 *
 * Persistence happens FIRST, then the rail's transform is (re)attached if it never was, then the host
 * is asked for a frame — all synchronously, before the action returns, and nothing at all when the
 * resolution already answers this style: a press that changes nothing must not cost a frame. The
 * conversation and the rail both paint chrome from this value, so both are repainted.
 */
function selectStyle(style: CardStyle): void {
	if (isSelected(style)) return;
	const shadow = shadowedBy(style);
	if (shadow !== undefined) {
		// S5: the stored selection names an id, and the contract resolves it to `shadow`. Writing anyway
		// would move the bullet to another owner's value without the user pressing it, so the press is
		// refused AND reported: a value that cannot be selected is a fact the owner must see.
		recordNotice(
			`pi-gentle-shell-api: card style ${JSON.stringify(style.id)} of owner ${JSON.stringify(style.owner)} ` +
				`cannot be selected while owner ${JSON.stringify(shadow.owner)} publishes the same id; the ` +
				"selection names an id, so only one of the two can be current. Give one of them a distinct id.",
			"warning",
		);
		return;
	}
	setCardStyleSelection(style.id);
	refreshCardStyleSurfaces();
	requestSurfaceRepaint({ cause: `card style → ${style.id}`, surfaces: ["conversation", "rail"] });
}

/**
 * One registered value, as a row the CONTRACT places on a page.
 *
 * `choice.value` is the style's short `label`, not its namespaced id, because the host renders `value`
 * and nothing else on a setting line (`lib/visual-customize-view.ts:586-600`). The row's own `label`
 * is derived from that label (or the author's `rowLabel`): the id stays internal here as well.
 * Identity is carried by the closure, never by the displayed text — `current()` compares the resolved
 * `(owner, id)`, and `action()` persists the id, so renaming a label cannot lose a user's choice.
 */
function styleRow(style: CardStyle, setting: string): Row {
	return {
		label: () => cardStyleRowLabelText(style),
		choice: {
			setting,
			value: style.label,
			// Move, then Enter: a repaint of both surfaces on every ←/→ would change the card the user is
			// looking at while they are only walking the values (`lib/visual-customize-view.ts:565-573`).
			applyOnMove: false,
			current: () => isSelected(style),
		},
		preview: () => previewFor(style),
		action: () => selectStyle(style),
	};
}

/** The `native` value: no repaint at all. Only the separate line has one (see the module comment). */
function nativeRow(setting: string): Row {
	return {
		label: () => CARD_STYLE_ROW_LABEL,
		choice: {
			setting,
			value: CARD_STYLE_NATIVE,
			// Same rule as every other value the bridge contributes: the way back to the host's own cards
			// is confirmed with Enter too, never applied by passing over it.
			applyOnMove: false,
			current: () => getCardStyleSelection() === CARD_STYLE_NATIVE,
		},
		preview: () => ({
			title: `${HOST_CARD_STYLE_CATEGORY} · ${CARD_STYLE_NATIVE}`,
			sample: `${CARD_STYLE_NATIVE}: the bridge does not touch the conversation`,
		}),
		// `native` has no style behind it, so it does not compare identities: it is the way back.
		action: () => selectNative(),
	};
}

/**
 * A `Row` as the host's own array holds it: the contract's rows carry no `category` (their page is the
 * provider's), and their `action` takes no inline helpers.
 */
function hostRow(row: Row, setting: string): HostCustomizeRow {
	return {
		category: HOST_CARD_STYLE_CATEGORY,
		label: row.label,
		preview: row.preview,
		...(row.choice === undefined ? {} : { choice: { ...row.choice, setting } }),
		...(row.action === undefined ? {} : { action: () => row.action?.() }),
	};
}

// ---------------------------------------------------------------------------------------------
// The host's own rows, wrapped so exactly one value is current
// ---------------------------------------------------------------------------------------------

/** True while the stored selection names a style that is actually registered. */
function bridgeStyleActive(): boolean {
	// A `missing` selection (a style disposed while selected) is NOT active: the host's own values must
	// speak again, because `native` behaviour is the documented degrade.
	return resolvedSelection().kind === "design";
}

/**
 * Own property on a host row already wrapped → the host row itself, so a second splice of the same
 * array cannot wrap our wrapper (which would delegate through two layers for no reason).
 */
const NATIVE_ROW_WRAPPED: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/card-style-rows.wrapped");

/**
 * The host's own row, wrapped so exactly one value can be current.
 *
 * The host normalizes an unknown stored style to `float`, so when a bridge style is selected the host's
 * own value claims current too and the line shows two bullets. This wrapper overrides `choice.current`
 * — `false` while a registered style is the selection, otherwise the host's own answer, delegated
 * unchanged — and `action`, which is where the way back lives: pressing a host value means "the host
 * renders, the bridge does not", so the host's own action runs and the bridge selection returns to
 * `native`. Everything else — `choice.value`, `choice.setting`, `choice.hint`, `choice.applyOnMove`,
 * `label`, `preview`, whatever else the host put there — is carried over as the same reference, so the
 * host's persistence keeps running and the bridge does not reimplement `neon`/`float`.
 */
function wrapHostRow(row: HostCustomizeRow): HostCustomizeRow {
	if (Object.hasOwn(row, NATIVE_ROW_WRAPPED)) return row;
	const choice = row.choice;
	if (choice === undefined || typeof choice.current !== "function") return row;

	const originalCurrent = choice.current;
	const originalAction = row.action;
	const value = choice.value;

	const wrapper: HostCustomizeRow = {
		...row,
		choice: {
			...choice,
			current: () => (bridgeStyleActive() ? false : originalCurrent.call(choice)),
		},
		// Pressing a host value is how a user leaves a bridge style: the host's own setter runs (so the
		// host's document and its repaint behave exactly as before), and the bridge selection returns to
		// `native` in `finally`, so a throwing setter cannot trap the session inside a style.
		action: (inline) => {
			let result: unknown;
			try {
				result = typeof originalAction === "function" ? originalAction.call(row, inline) : undefined;
			} catch (error) {
				recordActionFailure(value, error);
				result = undefined;
			} finally {
				selectNative();
			}
			if (!isThenable(result)) return undefined;
			// An async setter's rejection arrives after the call returns; the selection is already native,
			// and the failure is recorded instead of escaping into the menu (which must keep working).
			return Promise.resolve(result).then(
				() => undefined,
				(error: unknown) => recordActionFailure(value, error),
			);
		},
	};
	Object.defineProperty(wrapper, NATIVE_ROW_WRAPPED, {
		value: row,
		enumerable: false,
		configurable: true,
	});
	return wrapper;
}

/** Return the selection to `native` and repaint, without consulting a style identity. */
function selectNative(): void {
	if (getCardStyleSelection() === CARD_STYLE_NATIVE) return;
	setCardStyleSelection(CARD_STYLE_NATIVE);
	refreshCardStyleSurfaces();
	requestSurfaceRepaint({ cause: `card style → ${CARD_STYLE_NATIVE}`, surfaces: ["conversation", "rail"] });
}

/** Record a host setter that threw, through the bridge's reporting channel. */
function recordActionFailure(value: string, error: unknown): void {
	recordNotice(
		`pi-gentle-shell-api: the host's Card style action for ${JSON.stringify(value)} threw: ` +
			`${error instanceof Error ? error.message : String(error)}. The bridge returned to native ` +
			"rendering so a broken setter cannot trap the session inside a bridge style.",
		"warning",
	);
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
	return (
		value !== null &&
		(typeof value === "object" || typeof value === "function") &&
		typeof (value as { then?: unknown }).then === "function"
	);
}

// ---------------------------------------------------------------------------------------------
// The fallback provider: one line, never two
// ---------------------------------------------------------------------------------------------

/**
 * The fallback provider. Its rows are rebuilt per menu build, never cached.
 *
 * With no style registered it contributes NOTHING: a session that never installed a style plugin must
 * not gain an `API card style` line with a single `native` value on it. The provider is still
 * registered (arming precedes the plugins' own `session_start` handlers), so the first style to
 * register appears on the next menu build with no re-registration.
 */
function fallbackProvider(): RowProviderInput {
	return {
		id: CARD_STYLE_ROWS_PROVIDER_ID,
		page: { host: HOST_CARD_STYLE_CATEGORY },
		rows: () => {
			const registered = snapshotCardStyles();
			if (registered.length === 0) return [];
			return [
				nativeRow(CARD_STYLE_FALLBACK_SETTING),
				...registered.map((style) => styleRow(style, CARD_STYLE_FALLBACK_SETTING)),
			];
		},
	};
}

function disposeFallback(state: CardStyleRowState): void {
	const dispose = state.disposeFallback;
	state.disposeFallback = undefined;
	dispose?.();
}

/** The package's own `neon`/`float` switch, as the contract draws it: one provider, one line. */
function switchProvider(): RowProviderInput {
	return {
		id: CARD_STYLE_SWITCH_ROWS_PROVIDER_ID,
		page: { host: HOST_CARD_STYLE_CATEGORY },
		rows: () => cardStyleSwitchRows(),
	};
}

function disposeSwitch(state: CardStyleRowState): void {
	const dispose = state.disposeSwitch;
	state.disposeSwitch = undefined;
	dispose?.();
}

/**
 * Make the registered providers match what the user sees: one line per choice, never two.
 *
 * Two independent decisions live here, and each line is withdrawn the moment it would repeat something
 * the user already has:
 *
 * - the `API card style` fallback line exists only while the host's own line could not be extended
 *   (`separate`);
 * - the package's own `Card style` switch exists only while the host paints NO line of its own
 *   (`hostLine` false). That is the rule this package never breaks: it never paints a second line under
 *   the host's own setting name for the same choice. The host's line already carries `neon`/`float`
 *   with the host's own `current()` and `action()`, so a provider contributing them would either repeat
 *   the values on that line or draw a second `Card style` line beside it.
 */
function sync(state: CardStyleRowState): void {
	if (state.wanted && state.mode === "separate") {
		if (state.disposeFallback === undefined) state.disposeFallback = registerShellApiRows(fallbackProvider());
	} else {
		disposeFallback(state);
	}
	if (state.wantedSwitch && !state.hostLine) {
		if (state.disposeSwitch === undefined) state.disposeSwitch = registerShellApiRows(switchProvider());
	} else {
		disposeSwitch(state);
	}
}

/**
 * Register the fallback line for this process and return a disposer that withdraws it.
 *
 * Call it when the bridge arms; it needs no `tui` and no capture. Registering twice is a no-op (the
 * contract replaces a provider with the same `(owner, id)` in place), and while the host's own line is
 * reachable the provider stays unregistered — the splice already carries the values.
 */
export function installCardStyleRows(): Disposer {
	const state = rowState();
	state.wanted = true;
	sync(state);
	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		state.wanted = false;
		disposeFallback(state);
	};
}

/**
 * Splice the registered values into the host's own `Card style` line, in place, and settle which line
 * the user gets.
 *
 * Called once per captured menu build, with the host's live rows array (its one caller is the capture
 * backend). It never throws: anything that makes the line unreachable — no rows, a renamed setting, an
 * array that refuses the edit — records `separate` and lets the caller contribute the bridge's own
 * line, which is reported rather than silent.
 */
export function extendCardStyleLine(rows: HostCustomizeRow[]): CardStyleRowMode {
	return extendCardStyleLineReversibly(rows).mode;
}

/** One extension of the host's own `Card style` line, and the undo for it. */
export interface CardStyleLineExtension {
	/** Which line the user sees: the host's, extended, or the bridge's own. */
	readonly mode: CardStyleRowMode;
	/**
	 * Put the host's array back: the same length, the same order and the same row objects. Idempotent,
	 * never throws, and it leaves an array the host changed in the meantime alone rather than guessing.
	 */
	restore(): void;
}

/**
 * The same splice, with the rollback the capture backend needs.
 *
 * A splice is a write into an array this package does not own, and the capture backend runs it inside
 * the host's own factory call: when that factory throws after the splice, the array must come back
 * exactly as the host built it, including the host's own row objects (the host's rows are replaced by
 * wrappers so exactly one value is current, and a rollback that left a wrapper behind would leave the
 * host's row calling into this package for the rest of the session).
 */
export function extendCardStyleLineReversibly(rows: HostCustomizeRow[]): CardStyleLineExtension {
	const state = rowState();
	const registered = snapshotCardStyles();
	const values = registered.map((style) => hostRow(styleRow(style, HOST_CARD_STYLE_SETTING), HOST_CARD_STYLE_SETTING));
	const range = findCardStyleLine(rows);
	// The host PAINTS its line as soon as the range is located, and that is recorded BEFORE the splice: a
	// splice that fails (a frozen array) still leaves the host's own line on screen, so the package's own
	// switch must not repeat it either.
	state.hostLine = range !== undefined;
	const untouched: CardStyleLineExtension = { mode: "separate", restore: () => {} };
	const hostRows = range === undefined ? undefined : readRows(rows, range.start, range.count);
	if (range === undefined || hostRows === undefined) {
		state.mode = "separate";
		sync(state);
		return untouched;
	}

	// With no style registered nothing can ever be selected, so the host's rows need no wrapper and the
	// array is not touched at all.
	const before = rows.length;
	let mode: CardStyleRowMode = "separate";
	try {
		const spliced = spliceCardStyleValues(rows, values, registered.length > 0 ? wrapHostRow : undefined);
		mode = spliced === undefined ? "separate" : "extended";
	} catch {
		// An array that refuses the edit part-way (a non-writable index) degrades to the separate line: the
		// caller contributes the bridge's own line and nothing is thrown into the host's menu build.
		mode = "separate";
	}
	state.mode = mode;
	sync(state);
	if (mode !== "extended") return untouched;

	const added = rows.length - before;
	const wrappers = readRows(rows, range.start, hostRows.length);
	const inserted = readRows(rows, range.start + hostRows.length, Math.max(0, added));
	if (wrappers === undefined || inserted === undefined) return untouched;
	// Nothing was replaced and nothing was added: the undo has no work to do, so it must not claim the
	// line is unreachable when the caller rolls nothing back.
	const changed = added > 0 || wrappers.some((row, index) => row !== hostRows[index]);
	if (!changed) return { mode, restore: () => {} };
	return {
		mode,
		restore: () => restoreCardStyleLine(state, rows, range.start, { hostRows, wrappers, inserted }),
	};
}

/** The rows at a range, by identity, or `undefined` when the array cannot be read that way. */
function readRows(rows: readonly HostCustomizeRow[], start: number, count: number): HostCustomizeRow[] | undefined {
	try {
		return rows.slice(start, start + count);
	} catch {
		return undefined;
	}
}

/** What one splice did, by identity, so the undo restores the host's array instead of a look-alike. */
interface CardStyleSpliceRecord {
	readonly hostRows: readonly HostCustomizeRow[];
	readonly wrappers: readonly HostCustomizeRow[];
	readonly inserted: readonly HostCustomizeRow[];
}

/**
 * Put the host's own rows back and remove exactly the values the splice added.
 *
 * Conservative, like every rollback in this package: an index the host changed in the meantime is left
 * alone, an array that refuses the write is left as the host made it, and nothing throws into the
 * caller. The mode follows the array back to `separate`, so the fallback line is what the wiring
 * registers again.
 */
function restoreCardStyleLine(
	state: CardStyleRowState,
	rows: HostCustomizeRow[],
	start: number,
	record: CardStyleSpliceRecord,
): void {
	const { hostRows, wrappers, inserted } = record;
	try {
		for (let index = 0; index < hostRows.length; index += 1) {
			if (rows[start + index] === wrappers[index]) rows[start + index] = hostRows[index] as HostCustomizeRow;
		}
		const tail = start + hostRows.length;
		const intact =
			inserted.length > 0 &&
			rows.length === tail + inserted.length &&
			inserted.every((row, offset) => rows[tail + offset] === row);
		if (intact) rows.splice(tail, inserted.length);
	} catch {
		// Frozen, sealed or moved by the host since the splice: nothing more can be taken back from it.
	}
	state.mode = "separate";
	sync(state);
}

// ---------------------------------------------------------------------------------------------
// The bridge's own `Card style` switch: float/neon, with the host coupling injected
// ---------------------------------------------------------------------------------------------

/**
 * The switch's provider id. This is a SECOND line and a DIFFERENT choice from `API card style` above:
 * that one selects one of the styles a plugin registered (a repaint this package paints), while this
 * one picks the style a card is drawn in at all — the same `float`/`neon` the host owns while it runs.
 */
export const CARD_STYLE_SWITCH_ROWS_PROVIDER_ID = "shell-api.card-style-switch";

/** The switch's line name: the host's own name for the choice, because it is the same choice. */
export const CARD_STYLE_SWITCH_SETTING = "Card style";

/** What a mirrored row says instead of offering an edit: the value is chosen in the host. */
export const CARD_STYLE_HOST_NOTE = "changed in the host's Customize";

/**
 * The host's live style slot (`lib/shell-card.ts:40-49`): `setCardStyle` writes it, `cardStyle()` reads
 * it, and a symbol keeps one style per process however many copies the host loads.
 */
const HOST_CARD_STYLE_SLOT: symbol = Symbol.for("gentle-pi.card-style");

/**
 * What the switch needs from the host's `lib/card-style-policy.ts`, injected instead of resolved
 * through a loader. It is DECLARED locally on purpose: the package imports nothing from the host, so a
 * caller hands in the host's own two functions and this module never reimplements its document.
 */
export interface CardStylePreference {
	/** `resolveCardStyle()`: the style the stored document holds, and where it came from. */
	resolveCardStyle(): { readonly style: string; readonly source?: string; readonly malformed?: boolean };
	/** `writeCardStyle(style)`: persists the choice, or throws (the host's own refusal sentences). */
	writeCardStyle(style: string): unknown;
}

/** Process-wide slot for the injected host half, so two copies share the one that was installed. */
const CARD_STYLE_PREFERENCE: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/card-style-preference");

function preferenceHost(): Record<symbol, CardStylePreference | undefined> {
	return globalThis as unknown as Record<symbol, CardStylePreference | undefined>;
}

/**
 * Install (or, with `undefined`, remove) the host half the switch applies through. Idempotent: a
 * second install replaces the first, which is what a reload of the host's own module looks like.
 */
export function installCardStylePreference(preference: CardStylePreference | undefined): void {
	const host = preferenceHost();
	if (preference === undefined) {
		delete host[CARD_STYLE_PREFERENCE];
		return;
	}
	host[CARD_STYLE_PREFERENCE] = preference;
}

/** The installed host half, re-validated at use time: a foreign value on the slot is not trusted. */
function cardStylePreference(): CardStylePreference | undefined {
	const candidate = preferenceHost()[CARD_STYLE_PREFERENCE];
	if (!isRecord(candidate)) return undefined;
	if (typeof candidate.resolveCardStyle !== "function" || typeof candidate.writeCardStyle !== "function") return undefined;
	return candidate;
}

/** The style as the host's own vocabulary spells it; anything else is the host's `float` default. */
function hostStyleOf(value: unknown): string | undefined {
	return typeof value === "string" && HOST_CARD_STYLE_VALUES.includes(value) ? value : undefined;
}

/**
 * The style that applies right now, and whether a running host is the one deciding it.
 *
 * The live slot IS the host's announcement (`lib/shell-card.ts:44-49`), so presence needs no second
 * check. The style itself comes from the injected document reader when there is one — the host
 * rereads that document only at startup or on its own Customize save — and from the slot otherwise.
 * Read on every build and every `current()`, never cached.
 */
function appliedStyle(): { style: string; hosted: boolean; malformed: boolean } {
	const slot = hostStyleOf(preferenceHostSlot());
	const hosted = slot !== undefined;
	const preference = cardStylePreference();
	if (preference !== undefined) {
		try {
			const resolved = preference.resolveCardStyle();
			const style = hostStyleOf((resolved as { style?: unknown }).style);
			if (style !== undefined) {
				return { style, hosted, malformed: (resolved as { malformed?: unknown }).malformed === true };
			}
		} catch {
			// A reader that throws reads as the host's own default below, and the diagnostics record has the
			// applied style it shows rather than a crashed menu: the row still names what applies.
		}
	}
	return { style: slot ?? HOST_CARD_STYLE_VALUES[1] ?? "float", hosted, malformed: false };
}

/** The raw live slot value, read at use time so a host that appears is followed on the next render. */
function preferenceHostSlot(): unknown {
	return (globalThis as unknown as Record<symbol, unknown>)[HOST_CARD_STYLE_SLOT];
}

/** The one plain sentence a refused or failed write is reported with: the reason, in words. */
function writeFailureSentence(reason: string): string {
	return `${CARD_STYLE_SWITCH_SETTING} was not changed: ${reason}`;
}

/**
 * Write one value, then report a write that did not land. A landed write needs no notice: the document
 * is what every card reads next, so the line shows the new style without a refresh.
 */
function applyOwnStyle(style: string): void {
	const preference = cardStylePreference();
	if (preference === undefined) {
		recordNotice(
			writeFailureSentence(
				"no host writer is installed, so the preference document cannot be written; install one with " +
					"installCardStylePreference({ resolveCardStyle, writeCardStyle })",
			),
			"warning",
		);
		return;
	}
	try {
		preference.writeCardStyle(style);
	} catch (error) {
		recordNotice(writeFailureSentence(error instanceof Error ? error.message : String(error)), "warning");
	}
}

/**
 * The row a running host leaves: the style it applies, named, and where it is changed.
 *
 * Read-only by SHAPE — a button row, with no `choice` — so ←/→ cannot step it and Enter cannot write
 * the document, which is the point: the host rereads that document only at its startup or after its
 * own Customize save, so a write here would drift from the style the host shows.
 */
function mirroredStyleRow(): Row {
	const title = (): string => `${CARD_STYLE_SWITCH_SETTING} ${appliedStyle().style}`;
	return {
		label: title,
		preview: () => {
			// Read live, like the label: the host can switch its style between two renders, and a mirrored
			// row that froze the style it was built with would name the wrong one.
			const applied = appliedStyle();
			return {
				title: title(),
				sample:
					`${applied.style} · ${CARD_STYLE_HOST_NOTE}` +
					(applied.malformed ? " · malformed or unreadable file" : ""),
			};
		},
		action: () => {
			// The host owns the value, so the honest answer is where it is changed, not an edit that would be
			// overwritten at the host's next reread.
			recordNotice(
				`${CARD_STYLE_SWITCH_SETTING} is ${appliedStyle().style}, and it is ${CARD_STYLE_HOST_NOTE}.`,
				"info",
			);
		},
	};
}

/** One value of the package's own switch; `current()` reads the applied style live. */
function ownStyleRow(style: string): Row {
	return {
		label: () => style,
		choice: {
			setting: CARD_STYLE_SWITCH_SETTING,
			value: style,
			// A repaint on every ←/→ would change the card the user is looking at while they are only walking
			// the values.
			applyOnMove: false,
			current: () => appliedStyle().style === style,
		},
		preview: () => ({
			title: `${CARD_STYLE_SWITCH_SETTING} ${style}`,
			sample: style === "neon" ? "neon: the rounded box frame on every card" : "float: the bar rail, no box",
		}),
		action: () => applyOwnStyle(style),
	};
}

/**
 * The switch's rows for one build: while a host runs, its own choice mirrored; otherwise every value
 * this package owns, editable. Rebuilt per build, so a host that appears or stops is followed on the
 * next menu.
 *
 * Exported as a pure builder because a consumer's own settings panel draws these rows directly: a
 * PROVIDER would put the line in the host's Customize too, where the host owns the same choice.
 */
export function cardStyleSwitchRows(): Row[] {
	if (appliedStyle().hosted) return [mirroredStyleRow()];
	return HOST_CARD_STYLE_VALUES.map((style) => ownStyleRow(style));
}

/**
 * Register the package's own `Card style` switch and return a disposer that withdraws it.
 *
 * It needs no `tui` and no capture: the rows decide their shape when the menu is built. Registering
 * twice replaces the registration in place (the contract keys `(owner, id)`), so a second install
 * cannot double a row.
 *
 * The RULE this function exists to obey: the package never paints a second line under the host's own
 * setting name for the same choice. So the registration is gated on `sync()` and withdrawn by the first
 * build that locates the host's own `Card style` line (`installCardStyleRows` → `sync`). While the host
 * paints no such line the switch is the only way to reach `neon`/`float`, which is why it is kept then.
 */
export function installCardStyleSwitchRows(): Disposer {
	const state = rowState();
	state.wantedSwitch = true;
	sync(state);
	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		state.wantedSwitch = false;
		disposeSwitch(state);
	};
}
