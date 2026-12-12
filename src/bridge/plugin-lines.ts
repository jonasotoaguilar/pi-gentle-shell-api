// The INTEGRATIONS line: exactly one footer row per owner that registers with this shell API.
//
// Pi renders an extension's own `ctx.ui.setStatus(key, text)` map, one row per opaque status string, so
// a plugin that contributes ten rows, sections, styles and transforms still gets ONE line here. This
// module owns that line; the plugin never writes one.
//
// Host coupling, re-verified against the host checkout
// (`/home/sv-home/.pi/agent/git/github.com/Gentleman-Programming/gentle-shell`):
// - `extensions/gentle-shell.ts:383-386` reads the whole map with
//   `footerData.getExtensionStatuses()`, drops `gentle-fast` and `gentle-jobs`, sorts by key, and
//   takes `gentle:mode`/`gentle:yolo` as the permissions row;
// - `lib/shell-bar.ts:296-305` renders every remaining value as one Integrations row.
// So the text is OPAQUE to the host: the glyph belongs INSIDE the string (`Name · ready`), never in
// colour, and only the KEY is this package's business.
//
// ## Attribution without inference (v2)
//
// The oracle captured the calling module from the stack and walked up to the nearest `package.json`.
// That is exactly what S4 removed: a bundle is inlined, so a frame is not an identity. Here the owner is
// DECLARED once (`createShellApi({ owner })`), so this module only reads what the contract already
// knows: every owner with a mutation log (an acceptance is in there, and so is a refusal), its declared
// name, and its `OwnerReport`.
//
// ## The name
//
// The line name is the one an owner declared on a named surface (`row.name`, `section.name`,
// `card-style.name`, `transform.name`) — the contract's own claims, read through `snapshotOwners()`.
// An owner that declared none derives one from its owner string: separators become word breaks, the
// first word is capitalised, the result is clamped to the row-name word limit, and it is rejected by
// the same shape rule as every other row name (`./row-names.ts`). A derived name therefore always
// conforms, and nothing is ever invented: an owner string with no usable words gets no line, and the
// report says why.
//
// Two owners may declare the SAME name. Neither is renamed and neither is dropped: both keep their row,
// and the one that does not sort first by owner renders `<name> · <owner>`, through the CONTRACT's one
// disambiguator. The keeper is decided by owner order, never by who registered first, so a reload that
// reorders registrations cannot move the suffix. The conflict itself is the contract's record
// (`OwnerReport.nameConflicts`), which both owners carry.
//
// ## The state
//
// `ready` is derived, never promised: one refused registration — an invalid id, an unusable name — and
// the same key is repainted as `degraded`, and the report names the refused items. The text is
// repainted only when it actually changed, because the host's `setStatus` asks for a frame.
//
// Everything lives on a `Symbol.for` slot, read at use time: Pi loads every extension through its own
// loader, so two evaluated copies of this package must agree on the one line a plugin gets. Nothing
// runs at import time, and nothing here may throw into a plugin's registration path.

import { createHash } from "node:crypto";

import { isRecord } from "../contract/input.ts";
import { disambiguate } from "../contract/names.ts";
import { compareCodeUnits } from "../contract/order.ts";
import type { NameConflict, OwnerReport, RefusedEntry, ReplacedEntry } from "../contract/types.ts";
import { snapshotOwners } from "./bus.ts";
import { MAX_ROW_NAME_WORDS, rowNameProblem } from "./row-names.ts";

/** Prefix every key this module writes carries; the host's own keys can never match it. */
export const PLUGIN_LINE_PREFIX = "pi-gentle-shell-api.plugin.";

/**
 * Keys the host paints itself and removes from its Integrations list: it filters `gentle-fast` and
 * `gentle-jobs` out of the list and reads `gentle:mode`/`gentle:yolo` as the permissions row
 * (`extensions/gentle-shell.ts:383-386`). Reusing one would make a plugin's line disappear or be read
 * as a permission mode, so this package's prefix is deliberately disjoint from all four.
 */
export const HOST_OWN_STATUS_KEYS: readonly string[] = ["gentle-fast", "gentle-jobs", "gentle:mode", "gentle:yolo"];

/** The one separator inside the opaque text, so the name and the state read as one row. */
const LINE_SEPARATOR = " · ";

/** Why no row is painted before a session hands a ui over. */
const NO_UI_REASON = "no ui yet: the line is painted when a session hands one over";

/** Why a row exists in the report but not on screen: the host has not refreshed yet. */
const NOT_PAINTED_REASON = "the host has not refreshed the lines yet";

/** One owner's line, as the report lists it and as the footer holds it. */
export interface PluginLineRecord {
	readonly owner: string;
	/** The footer key: stable for the owner's lifetime, never shown to the user. */
	readonly key: string;
	/** The name in force, when one could be declared or derived. */
	readonly name?: string;
	readonly nameSource?: "derived" | "explicit";
	/** The text the row reads, disambiguated when another owner claimed the same name. */
	readonly display?: string;
	readonly status: "ready" | "degraded";
	readonly accepted: Readonly<Record<string, number>>;
	readonly replaced: readonly ReplacedEntry[];
	readonly refused: readonly RefusedEntry[];
	readonly nameConflicts: readonly NameConflict[];
	/** What the host was last told for this key: set, cleared with `undefined`, or never set. */
	readonly line: "set" | "not-set" | "cleared";
	/** Only when `line` is not `set`: why the row is absent. */
	readonly reason?: string;
}

export interface PluginLineReport {
	readonly availability: "installed" | "not-armed" | "unavailable";
	/** Only when the feature could not be installed: the host shape that was missing. */
	readonly reason?: string;
	readonly plugins: readonly PluginLineRecord[];
}

/**
 * One owner's line before the footer is consulted: everything the registry answers, and the text that
 * line would read.
 */
interface LinePlan {
	readonly owner: string;
	readonly key: string;
	readonly report: OwnerReport;
	readonly name?: string;
	readonly nameSource?: "derived" | "explicit";
	readonly display?: string;
	readonly text?: string;
	readonly status: "ready" | "degraded";
	/** Why no line can be read at all: the owner string has no usable name. */
	readonly nameProblem?: string;
}

interface PluginLinesState {
	/** Key → the text this package last set, so an unchanged state costs no host call. */
	painted: Map<string, string>;
	/** Keys a session shutdown cleared, so the report says `cleared` and not `not-set`. */
	cleared: Set<string>;
	/** Key → why the host's `setStatus` threw for it. */
	paintErrors: Map<string, string>;
	/** The host's `setStatus`, bound to the object it came from; read at use time. */
	setStatus?: (key: string, text?: string) => void;
	/** Why `setStatus` is absent: the feature is skipped and the report says this. */
	unavailableReason?: string;
}

/** Process-wide, versioned slot, like every other piece of bridge state. */
const PLUGIN_LINES_KEY: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/plugin-lines");

function pluginLinesHost(): Record<symbol, PluginLinesState | undefined> {
	return globalThis as unknown as Record<symbol, PluginLinesState | undefined>;
}

/**
 * The slot's shape, checked before use, so a value another copy or an earlier load left behind is
 * replaced rather than trusted.
 */
function isPluginLinesStateLike(value: unknown): value is PluginLinesState {
	return (
		isRecord(value) &&
		value["painted"] instanceof Map &&
		value["cleared"] instanceof Set &&
		value["paintErrors"] instanceof Map
	);
}

function pluginLinesState(): PluginLinesState {
	const host = pluginLinesHost();
	const existing = host[PLUGIN_LINES_KEY];
	if (isPluginLinesStateLike(existing)) return existing;
	const created: PluginLinesState = { painted: new Map(), cleared: new Set(), paintErrors: new Map() };
	host[PLUGIN_LINES_KEY] = created;
	return created;
}

/** A plain, lower-case fragment usable inside a footer key. */
function slug(text: string): string {
	const normalized = text
		.toLowerCase()
		.replace(/[^a-z0-9]+/gu, "-")
		.replace(/^-+|-+$/gu, "");
	return normalized === "" ? "plugin" : normalized;
}

/**
 * The footer key for one owner: the owner is hashed in, so two owners with the same derived name still
 * get two rows and one owner keeps the same key forever — a rename of the display name repaints THIS
 * key instead of creating a second row.
 */
function pluginLineKey(owner: string): string {
	const digest = createHash("sha1").update(owner).digest("hex").slice(0, 8);
	return `${PLUGIN_LINE_PREFIX}${slug(owner)}.${digest}`;
}

/**
 * The derived display name: separators and marks become word breaks, the first word is capitalised,
 * clamped to the row-name word limit. `undefined` means nothing usable was left, which is no line —
 * never an invented one.
 */
export function derivePluginName(owner: string): string | undefined {
	const words = owner
		.split(/[^A-Za-z0-9]+/u)
		.filter((word) => word !== "")
		.slice(0, MAX_ROW_NAME_WORDS);
	if (words.length === 0) return undefined;
	const candidate = words
		.map((word, index) => (index === 0 ? `${word.slice(0, 1).toUpperCase()}${word.slice(1)}` : word.toLowerCase()))
		.join(" ");
	return rowNameProblem(candidate) === undefined ? candidate : undefined;
}

/**
 * One display name per owner, resolved over the WHOLE line set: two owners printing the same words
 * cannot be told apart, so the one that does not sort first by owner renders `<name> · <owner>`. One
 * owner claiming one name twice is not a collision, so it is grouped per `(owner, name)`.
 */
function resolveDisplays(names: ReadonlyMap<string, string>): Map<string, string> {
	const ownersByName = new Map<string, string[]>();
	for (const [owner, name] of names) {
		const owners = ownersByName.get(name);
		if (owners === undefined) ownersByName.set(name, [owner]);
		else owners.push(owner);
	}
	const displays = new Map<string, string>();
	for (const [name, owners] of ownersByName) {
		owners.sort(compareCodeUnits);
		owners.forEach((owner, index) => {
			displays.set(owner, index === 0 ? name : disambiguate(name, owner));
		});
	}
	return displays;
}

/** Everything the registry says about each line, before the footer is consulted. */
function linePlans(): LinePlan[] {
	const owners = snapshotOwners();
	const names = new Map<string, string>();
	const sources = new Map<string, "derived" | "explicit">();
	const problems = new Map<string, string>();

	for (const entry of owners) {
		if (entry.name !== undefined) {
			names.set(entry.owner, entry.name.name);
			sources.set(entry.owner, "explicit");
			continue;
		}
		const derived = derivePluginName(entry.owner);
		if (derived === undefined) {
			problems.set(
				entry.owner,
				`the owner ${JSON.stringify(entry.owner)} has no usable words to derive a row name from; pass \`name\` on a registration to name the plugin`,
			);
			continue;
		}
		names.set(entry.owner, derived);
		sources.set(entry.owner, "derived");
	}

	const displays = resolveDisplays(names);
	return owners.map((entry) => {
		const status = entry.report.refused.length === 0 ? "ready" : "degraded";
		const name = names.get(entry.owner);
		const display = displays.get(entry.owner);
		const source = sources.get(entry.owner);
		const problem = problems.get(entry.owner);
		return {
			owner: entry.owner,
			key: pluginLineKey(entry.owner),
			report: entry.report,
			status,
			...(name === undefined ? {} : { name }),
			...(source === undefined ? {} : { nameSource: source }),
			...(display === undefined ? {} : { display }),
			...(display === undefined ? {} : { text: `${display}${LINE_SEPARATOR}${status}` }),
			...(problem === undefined ? {} : { nameProblem: problem }),
		};
	});
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Paint every owner's line, or repaint the ones that changed. Idempotent by construction: the text the
 * host was last told is remembered per key, so a refresh with nothing new costs no host call and no
 * frame. A `setStatus` that throws costs that row and is reported — never the plugin's registration.
 */
export function refreshPluginLines(): void {
	const state = pluginLinesState();
	const setStatus = state.setStatus;
	if (setStatus === undefined) return;
	for (const plan of linePlans()) {
		if (plan.text === undefined) continue;
		if (state.painted.get(plan.key) === plan.text) continue;
		try {
			setStatus(plan.key, plan.text);
			state.painted.set(plan.key, plan.text);
			state.paintErrors.delete(plan.key);
			state.cleared.delete(plan.key);
		} catch (error) {
			state.painted.delete(plan.key);
			state.paintErrors.set(plan.key, `setStatus threw: ${messageOf(error)}`);
		}
	}
}

type SetStatusRead =
	| { kind: "available"; set: (key: string, text?: string) => void }
	| { kind: "unavailable"; reason: string };

function readSetStatus(ui: unknown): SetStatusRead {
	if (ui === null || typeof ui !== "object") {
		return { kind: "unavailable", reason: "ctx.ui is missing, so setStatus cannot be called" };
	}
	let member: unknown;
	try {
		member = (ui as { setStatus?: unknown }).setStatus;
	} catch (error) {
		return { kind: "unavailable", reason: `reading ctx.ui.setStatus threw: ${messageOf(error)}` };
	}
	if (typeof member !== "function") {
		return { kind: "unavailable", reason: "ctx.ui has no setStatus" };
	}
	const bound = member as (key: string, text?: string) => void;
	return {
		kind: "available",
		set: (key, text) => {
			bound.call(ui, key, text);
		},
	};
}

/**
 * Take the session's `ctx.ui` and paint every owner already registered: a plugin that registered before
 * any context existed gets its line now, and a ui without `setStatus` is recorded as the feature's
 * unavailability instead of throwing. Returns whether the host surface exists.
 */
export function installPluginStatus(ui: unknown): boolean {
	const state = pluginLinesState();
	const read = readSetStatus(ui);
	if (read.kind === "available") {
		state.setStatus = read.set;
		delete state.unavailableReason;
	} else {
		delete state.setStatus;
		state.unavailableReason = read.reason;
	}
	// A rebind hands a new `ctx.ui` (and with it a fresh footer map), so what the old one was told does
	// not carry over: every key is painted again on the new object.
	state.painted.clear();
	state.cleared.clear();
	state.paintErrors.clear();
	refreshPluginLines();
	return read.kind === "available";
}

/** Clear every key this package painted with `undefined`, and forget the session's ui. */
export function clearPluginStatus(): void {
	const state = pluginLinesState();
	const setStatus = state.setStatus;
	for (const key of [...state.painted.keys()]) {
		if (setStatus !== undefined) {
			try {
				setStatus(key, undefined);
			} catch {
				// The footer is already gone; there is nothing left to clear and nothing to report.
			}
		}
		state.cleared.add(key);
	}
	state.painted.clear();
	state.paintErrors.clear();
	delete state.setStatus;
}

/** Why this line has no row on screen right now, or `undefined` when it does. */
function lineReason(key: string, nameProblem: string | undefined, state: PluginLinesState): string | undefined {
	if (nameProblem !== undefined) return nameProblem;
	const paintError = state.paintErrors.get(key);
	if (paintError !== undefined) return paintError;
	if (state.setStatus === undefined) {
		if (state.cleared.has(key)) return state.unavailableReason;
		return state.unavailableReason ?? NO_UI_REASON;
	}
	if (state.painted.has(key)) return undefined;
	return NOT_PAINTED_REASON;
}

/** What the host was last told for this key. */
function lineState(key: string, state: PluginLinesState): PluginLineRecord["line"] {
	if (state.paintErrors.has(key)) return "not-set";
	if (state.setStatus !== undefined) return state.painted.has(key) ? "set" : "not-set";
	return state.cleared.has(key) ? "cleared" : "not-set";
}

/**
 * A fresh copy of everything the plugin report says, so a caller cannot mutate the registry. Painted
 * state is read at call time, so a report taken after a shutdown says `cleared`, not `set`.
 */
export function getPluginLineReport(): PluginLineReport {
	const state = pluginLinesState();
	const availability: PluginLineReport["availability"] =
		state.setStatus !== undefined ? "installed" : state.unavailableReason === undefined ? "not-armed" : "unavailable";
	const reason = state.setStatus === undefined ? state.unavailableReason : undefined;
	return {
		availability,
		...(reason === undefined ? {} : { reason }),
		plugins: linePlans().map((plan) => {
			const line = lineState(plan.key, state);
			const lineReasonText = line === "set" ? undefined : lineReason(plan.key, plan.nameProblem, state);
			return {
				owner: plan.owner,
				key: plan.key,
				...(plan.name === undefined ? {} : { name: plan.name }),
				...(plan.nameSource === undefined ? {} : { nameSource: plan.nameSource }),
				...(plan.display === undefined ? {} : { display: plan.display }),
				status: plan.status,
				accepted: { ...plan.report.accepted },
				replaced: plan.report.replaced.map((entry) => ({ ...entry })),
				refused: plan.report.refused.map((entry) => ({ ...entry })),
				nameConflicts: plan.report.nameConflicts.map((conflict) => ({ ...conflict })),
				line,
				...(lineReasonText === undefined ? {} : { reason: lineReasonText }),
			};
		}),
	};
}

/** Test-only seam; deliberately not re-exported from `./index.ts`. */
export function resetPluginLinesForTests(): void {
	delete pluginLinesHost()[PLUGIN_LINES_KEY];
}
