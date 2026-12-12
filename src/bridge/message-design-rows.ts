// The customize line for message designs: ONE `Message <line>` switch on the host's `Cards` page, per
// line that has values (T23 / S2, S5, S8).
//
// Ported from `odd-worktree/lib/shell-api/message-design-rows.ts` (12e9b9a) and adapted to the v2
// contract. What the contract owns and this module never repeats:
//
// - the lines, their values and their order: `messageDesignLines()` is the contract's projection —
//   `(order, owner, id)`, a following design contributes no value, one line owns a type, and a label is
//   unique on its line across owners. The oracle's own registry, its `ownDesignsOf` filter and its
//   conflict records are all inside that projection or its refusals now;
// - the refusals: a second line claiming a type, and a second owner reusing a label, are REFUSED WHOLE
//   by the contract and land in the owner's report (`reportOf(owner).refused`), so the menu simply never
//   sees them;
// - the page: a row provider names `page: { host: "Cards" }`; the host's page is not ours to declare.
//
// What lives here is the host half the contract cannot own:
//
// - **the line's name.** No `rowLabel` is declarable for a message line, so the name is derived from the
//   line's own readable words (`Message <words>`, `./row-labels.ts`) and made unique by the lowest free
//   ordinal, so two lines can never print one heading;
// - **`default` first, stored as `native`.** The user reads `default`; the store keeps identity, so a
//   renamed label never loses a choice;
// - **the value is the label, never the id.** A design's `label` is what the switch shows and its `id`
//   is what is persisted;
// - **the preview, behind a required `preview()`.** v2 makes a design's preview optional, while the host
//   refuses a row without one, so a design that declared none gets a literal depiction of its value
//   instead of a row that cannot be built;
// - **the selection.** The contract reads the user's choice through `setSelectionStore`, so the bridge
//   fills that seam with ONE reader over ONE document (`./tool-design-wiring.ts`: one map per
//   `SelectionKind`, keyed by the contract's own switch key). This module READS through that reader and
//   writes only the `message` space of the same document, so the menu's bullet and the renderer's
//   decision can never be two different facts;
// - **a change repaints what is on screen.** The action persists FIRST (the host re-reads `current()`
//   when it repaints) and then asks for one differential frame; a press that changes nothing costs none.
//
// One difference from the oracle is deliberate and reported: the oracle registered NO provider at all
// until a design existed, through an installer hook its own registry carried. The contract publishes no
// such hook, so the provider is always present and contributes no rows while no design exists — the
// user-visible parity ("no design, no line") holds, and the menu pays one empty call per build.
//
// This module is internal: `./index.ts` does not re-export it.

import { isRecord } from "../contract/input.ts";
import { messageDesignLines } from "../contract/message-designs.ts";
import { entriesOf } from "../contract/registry.ts";
import { createStoreSurface } from "../contract/store.ts";
import type {
	Disposer,
	MessageDesignInput,
	MessageDesignLine,
	MessageDesignValue,
	Row,
	RowPreview,
} from "../contract/types.ts";
import { registerShellApiRows } from "./bus.ts";
import { requestRepaint } from "./repaint.ts";
import { deriveRowLabel } from "./row-labels.ts";
import { MAX_ROW_NAME_WORDS } from "./row-names.ts";
import { SELECTIONS_STORE_KEY, readStoredSelection } from "./tool-design-wiring.ts";
import { BRIDGE_STORE_OWNER } from "./visibility.ts";

/** The rows provider's id; it is the shell API's own registration, never a plugin's. */
export const MESSAGE_DESIGN_ROWS_PROVIDER_ID = "shell-api.message-designs";

/** The host page the line joins: `Cards` already exists and the shell API cannot create one. */
export const MESSAGE_DESIGN_ROWS_CATEGORY = "Cards";

/** The reserved value that means "the host's own output": a user reads `default`, the store keeps this. */
export const MESSAGE_DESIGN_NATIVE = "native";

/** What the menu SHOWS for that value, exactly like a card line's `default`. */
export const MESSAGE_DESIGN_DEFAULT_LABEL = "default";

/** The word every message line starts with: the `Cards` page's vocabulary for a message surface. */
const MESSAGE_LINE_PREFIX = "Message";

/** What a line id that derives to nothing still reads as. */
const TYPE_NAME_FALLBACK = "message";
const LINE_NAME_FALLBACK = "line";

/** A line's readable words, clamped so the prefix plus them fits the row-name word limit. */
function sourceWords(scope: MessageDesignLine["scope"], id: string): string[] {
	const derived = deriveRowLabel(id);
	const fallback = scope === "type" ? TYPE_NAME_FALLBACK : LINE_NAME_FALLBACK;
	const words = derived === "" ? [fallback] : derived.split(" ").filter((word) => word !== "");
	const budget = Math.max(1, MAX_ROW_NAME_WORDS - 1);
	return words.length > budget ? words.slice(words.length - budget) : words;
}

/** One line with the name the menu shows for it. */
export interface MessageDesignLineName {
	readonly scope: MessageDesignLine["scope"];
	readonly line: string;
	readonly name: string;
	readonly types: readonly string[];
}

/**
 * The line name of every line that has values, in the contract's order: `Message <words>`, made unique
 * the way every other surface is — the readable name, then the lowest free ordinal (replacing the last
 * word when the base already uses the full word limit, so the result still passes the shape rule).
 */
export function messageDesignLineNames(): readonly MessageDesignLineName[] {
	const taken = new Set<string>();
	return messageDesignLines().map((line) => {
		const base = [MESSAGE_LINE_PREFIX, ...sourceWords(line.scope, line.line)].join(" ");
		let name = base;
		let suffix = 2;
		while (taken.has(name)) {
			const words = base.split(" ");
			const kept = words.slice(0, MAX_ROW_NAME_WORDS - 1);
			name = `${kept.join(" ")} ${suffix++}`;
		}
		taken.add(name);
		return Object.freeze({
			scope: line.scope,
			line: line.line,
			name,
			types: Object.freeze([...line.types]),
		});
	});
}

// ---------------------------------------------------------------------------------------------
// The selection: the bridge's ONE document, read through its reader
// ---------------------------------------------------------------------------------------------

/**
 * The id stored on one message switch, or `undefined` when it holds nothing.
 *
 * The document itself belongs to `./tool-design-wiring.ts` (`SELECTIONS_STORE_KEY`, one map per
 * `SelectionKind`), because one reader answers the contract's seam for the tool, message and card-style
 * lines together — the contract asks with `(kind, key)` and nothing else. Reading it through THAT
 * reader is what makes the menu's bullet and the renderer's decision the same fact instead of two
 * stores that could drift.
 *
 * The key is the contract's own switch key: the custom type for a type's own line, the registered line
 * id for a joined one. That is exactly what the contract asks its reader for.
 */
export function getMessageDesignLineSelection(line: string): string | undefined {
	return readStoredSelection("message", line);
}

/**
 * Persist one switch's value, FIRST and synchronously: the host re-reads `current()` when it repaints, so
 * the bullet cannot land on a value that was never written. The row's own action is what asks for the
 * frame, because only it knows whether the press changed anything.
 *
 * Only the `message` space of the shared document is touched, and the document is re-read and
 * re-validated first, so the tool and card-style spaces keep every value they hold.
 */
export function setMessageDesignLineSelection(line: string, id: string): void {
	const surface = createStoreSurface(BRIDGE_STORE_OWNER);
	const stored = surface.get<unknown>(SELECTIONS_STORE_KEY, {});
	const document = emptySelectionDocument();
	if (isRecord(stored)) {
		for (const [kind, space] of Object.entries(stored)) {
			if (!isRecord(space)) continue;
			const entries = emptySelectionSpace();
			for (const [key, value] of Object.entries(space)) {
				if (typeof value === "string" && value.length > 0) entries[key] = value;
			}
			document[kind] = entries;
		}
	}
	// A NULL-prototype map, like the shared document's own: a switch key such as `__proto__` must be an
	// ordinary entry instead of hitting the inherited setter and being silently dropped.
	const message = emptySelectionSpace();
	for (const [key, value] of Object.entries(document["message"] ?? {})) message[key] = value;
	message[line] = id;
	document["message"] = message;
	surface.set(SELECTIONS_STORE_KEY, { ...document });
}

/** One switch space: `<switch key>` → design id. */
type SelectionSpace = Record<string, string>;

function emptySelectionSpace(): SelectionSpace {
	return Object.create(null) as SelectionSpace;
}

function emptySelectionDocument(): Record<string, SelectionSpace> {
	return Object.create(null) as Record<string, SelectionSpace>;
}

/** Whether a stored value means "the host's own output", which is the contract's own reserved set. */
function isNative(stored: string | undefined): boolean {
	return stored === undefined || stored === MESSAGE_DESIGN_NATIVE || stored === MESSAGE_DESIGN_DEFAULT_LABEL;
}

// ---------------------------------------------------------------------------------------------
// The rows
// ---------------------------------------------------------------------------------------------

/** The keyed surface the contract stores message designs on. */
const MESSAGE_DESIGN_SURFACE = "message-designs";

/** One live design as the menu reads it: the value on the switch, plus its own preview. */
interface LiveDesign {
	readonly owner: string;
	readonly id: string;
	readonly scope: MessageDesignLine["scope"];
	readonly line: string;
	readonly design: MessageDesignInput;
}

/**
 * Every live design, read from the contract's registry so a re-registration or a withdrawal is the
 * menu's next build. The value is re-checked for its shape: a registration this module does not
 * understand is no design, and no row.
 *
 * The contract's `messageDesignLines()` carries the switch (identity, order, labels) and this one read
 * of the same entries carries what a VALUE knows about itself and the switch does not: the design's own
 * `preview` and `description`.
 */
function liveDesigns(): LiveDesign[] {
	const designs: LiveDesign[] = [];
	for (const entry of entriesOf(MESSAGE_DESIGN_SURFACE)) {
		const design = readDesign(entry.value);
		if (design !== undefined) designs.push(design);
	}
	return designs;
}

/** One stored registration, or `undefined` when the value is not one this module can read. */
function readDesign(value: unknown): LiveDesign | undefined {
	if (!isRecord(value)) return undefined;
	const owner = value["owner"];
	const id = value["id"];
	const scope = value["scope"];
	const line = value["line"];
	const design = value["design"];
	if (typeof owner !== "string" || owner === "") return undefined;
	if (typeof id !== "string" || id === "") return undefined;
	if (scope !== "type" && scope !== "line") return undefined;
	if (typeof line !== "string" || line === "") return undefined;
	if (!isRecord(design)) return undefined;
	// SAFETY: the contract stores the plugin's own declaration by reference under `design`, and every
	// field this module reads from it (`preview`, `description`) is optional and re-checked at use.
	return { owner, id, scope, line, design: design as unknown as MessageDesignInput };
}

/** The design behind one value of one line, if the registry still holds it. */
function designOf(
	designs: readonly LiveDesign[],
	line: MessageDesignLine,
	value: MessageDesignValue,
): LiveDesign | undefined {
	return designs.find(
		(candidate) =>
			candidate.owner === value.owner &&
			candidate.id === value.id &&
			candidate.scope === line.scope &&
			candidate.line === line.line,
	);
}

/** The first row of a sample: a `Cards` value draws ONE row, so only its first line is used. */
function firstSampleRow(sample: string): string {
	return sample.split(/\r?\n/u)[0] ?? sample;
}

/** What a design's fallback preview says it paints. */
function designTarget(types: readonly string[]): string {
	return types.length === 1 ? `${types[0]}'s message` : `the ${types.join(", ")} messages`;
}

/**
 * The design's own preview. v2 makes it OPTIONAL, so it is only asked when the design declared one: a
 * design that declared none gets a literal depiction of its value, because the host refuses a row with
 * no preview at all.
 *
 * What can still fail is the preview ITSELF — a throw, or a value that is not `{ title, sample }` — and
 * that is a different failure: the row keeps its value and falls back to a literal depiction of it,
 * because a preview runs while the menu is rendered and must never be able to break it.
 */
function previewFor(value: MessageDesignValue, design: LiveDesign | undefined, types: readonly string[]): RowPreview {
	const declared = design?.design.preview;
	if (typeof declared === "function") {
		try {
			const shown: unknown = declared();
			if (isRecord(shown) && typeof shown.title === "string" && typeof shown.sample === "string") {
				return { title: shown.title, sample: firstSampleRow(shown.sample) };
			}
		} catch {
			// A throwing (or malformed) preview loses its own picture and nothing else: the literal
			// sample below is what this value falls back to.
		}
	}
	const description = design?.design.description;
	return {
		title: `Messages · ${value.label}`,
		sample: firstSampleRow(
			typeof description === "string" && description !== ""
				? description
				: `${value.label}: rewrites the rows ${designTarget(types)} produced`,
		),
	};
}

/** Persist one line's value and repaint what is on screen; a press that changes nothing costs nothing. */
function selectDesign(line: string, id: string): void {
	const stored = getMessageDesignLineSelection(line);
	if (id === MESSAGE_DESIGN_NATIVE ? isNative(stored) : stored === id) return;
	setMessageDesignLineSelection(line, id);
	requestRepaint();
}

/** The host's own output, untouched. It SHOWS `default` while the stored value stays `native`. */
function nativeRow(line: MessageDesignLine, setting: string): Row {
	const subject = line.types.join(", ");
	return {
		label: () => setting,
		choice: {
			setting,
			value: MESSAGE_DESIGN_DEFAULT_LABEL,
			// Identity, never the displayed text: a renamed label cannot lose the user's choice.
			current: () => isNative(getMessageDesignLineSelection(line.line)),
		},
		preview: () => ({
			title: `Messages · ${setting}`,
			sample: `${setting}: the host's own output for ${subject}, untouched`,
		}),
		action: () => selectDesign(line.line, MESSAGE_DESIGN_NATIVE),
	};
}

/**
 * One value of one line. The visible value is its label; the stored value is its id.
 *
 * `claimable` is false for a value whose id an EARLIER value of the same line already uses: the switch
 * stores an id, and the contract answers the first design of that id in its own order, so the menu must
 * mark that one and never both. Two owners sharing an id is legal in v2 (`(owner, id)` is the identity),
 * and this is what keeps the bullet honest about it.
 */
function designRow(
	line: MessageDesignLine,
	setting: string,
	value: MessageDesignValue,
	design: LiveDesign | undefined,
	claimable: boolean,
): Row {
	return {
		label: () => setting,
		choice: {
			setting,
			value: value.label,
			current: () => claimable && getMessageDesignLineSelection(line.line) === value.id,
		},
		preview: () => previewFor(value, design, line.types),
		action: () => selectDesign(line.line, value.id),
	};
}

/**
 * The rows of one menu build: nothing without a design, one line per line that has values.
 *
 * Exported for its own test, which asserts the row contract without a host; deliberately not part of
 * the package's public API.
 */
export function messageDesignRows(): readonly Row[] {
	const lines = messageDesignLines();
	if (lines.length === 0) return [];
	const names = messageDesignLineNames();
	const designs = liveDesigns();
	const rows: Row[] = [];
	lines.forEach((line, index) => {
		const named = names[index];
		if (named === undefined) return;
		rows.push(nativeRow(line, named.name));
		// The contract's order, and the ids the switch can actually paint.
		const claimed = new Set<string>();
		for (const value of line.values) {
			rows.push(designRow(line, named.name, value, designOf(designs, line, value), !claimed.has(value.id)));
			claimed.add(value.id);
		}
	});
	return rows;
}

/**
 * Register the message-design line for this process and return a disposer that withdraws it.
 *
 * Call it when the shell API arms; installing twice is a no-op, so a second arm or a second loaded copy
 * of this package cannot contribute the line twice. Rows are rebuilt per menu build from the contract's
 * live projection, so a design registered later appears with no re-registration — at the cost of ONE
 * provider entry that answers no row while no design exists: the contract publishes no "a design
 * appeared" hook, so this module cannot defer the registration the way the oracle's own registry did.
 */
export function installMessageDesignRows(): Disposer {
	const state = rowState();
	if (state.dispose === undefined) {
		state.dispose = registerShellApiRows({
			id: MESSAGE_DESIGN_ROWS_PROVIDER_ID,
			page: { host: MESSAGE_DESIGN_ROWS_CATEGORY },
			// Rebuilt per build, never cached: a design registered later shows up with no re-registration.
			rows: () => messageDesignRows(),
		});
	}
	let withdrawn = false;
	return () => {
		if (withdrawn) return;
		withdrawn = true;
		const dispose = state.dispose;
		state.dispose = undefined;
		dispose?.();
	};
}

interface RowsState {
	/** The live provider's disposer, while this process has the line registered. */
	dispose?: Disposer;
}

/** Stable process-global slot, like every other piece of bridge state: two copies must agree. */
const ROWS_KEY: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/message-designs.rows");

function rowHost(): Record<symbol, RowsState | undefined> {
	return globalThis as unknown as Record<symbol, RowsState | undefined>;
}

function rowState(): RowsState {
	const host = rowHost();
	const existing = host[ROWS_KEY];
	if (existing !== undefined && (existing.dispose === undefined || typeof existing.dispose === "function")) {
		return existing;
	}
	const created: RowsState = {};
	host[ROWS_KEY] = created;
	return created;
}

/** Test-only seam; deliberately not re-exported from `./index.ts`. */
export function resetMessageDesignRowStateForTests(): void {
	const state = rowState();
	const dispose = state.dispose;
	state.dispose = undefined;
	dispose?.();
}
