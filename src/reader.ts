// The package's host entry (`./reader`): the read side a host extension calls.
//
// It validates every stored entry, refuses what is wrong with a stable code,
// orders the result by the owner's declared order, and wraps plugin callbacks
// with `guard`. The box and its first-wins `set` wrapper live in `slot.ts`; this
// module reaches them through `contributionSlot()` and re-exports it, so a host
// needs one import. The `plugins.json` parser is re-exported too, so the same
// import gives a host the order it passes to `readContributions()`.

import { CONTRACT_VERSION, contributionSlot, stateOf } from "./slot.ts";
import type {
	Contribution,
	ContributionIssue,
	ContributionIssueCode,
	ContributionReadOptions,
	ContributionReport,
	ContributionReporter,
	PluginHeader,
	PluginPaletteCommand,
	PluginRow,
	PluginRowChoice,
	PluginSidebarSection,
} from "./types.ts";

export { CONTRACT_VERSION, CONTRIBUTIONS, contributionSlot } from "./slot.ts";
export * from "./order.ts";
export type * from "./types.ts";

/** Set the audit sink. `undefined` restores silence, which is the test default. */
export function setContributionReporter(reporter: ContributionReporter | undefined): void {
	stateOf(contributionSlot()).reporter = reporter;
}

/** What the last read refused and replaced, as a copy no caller can mutate. */
export function readContributionReport(): ContributionReport {
	const report = stateOf(contributionSlot()).report;
	return { skipped: report.skipped.map((issue) => ({ ...issue })), replaced: [...report.replaced] };
}

/**
 * Every valid contribution: the `order` owners first (insertion order within an
 * owner), then everything else in insertion order. Stored entries are never
 * mutated; a contribution whose payload is partially malformed loads with only
 * that payload dropped, while a property read that throws refuses the whole
 * contribution. A refused duplicate id is reported and keeps its first value.
 */
export function readContributions(options: ContributionReadOptions = {}): Contribution[] {
	const store = contributionSlot();
	const state = stateOf(store);
	const loaded = new Map<string, Contribution>();
	const skipped: ContributionIssue[] = [];
	for (const [key, value] of store) {
		const contribution = normalize(key, value, skipped);
		if (contribution !== undefined) loaded.set(key, contribution);
	}
	for (const key of store.keys()) {
		if (state.duplicates.has(key)) {
			skipped.push(issue(key, "duplicate-id", "a later set for this id was refused; the first contribution wins"));
		}
	}

	const order = Array.isArray(options.order) ? options.order : [];
	const ordered: Contribution[] = [];
	const used = new Set<string>();
	for (const owner of order) {
		for (const [key, contribution] of loaded) {
			if (contribution.owner !== owner || used.has(key)) continue;
			used.add(key);
			ordered.push(contribution);
		}
	}
	for (const [key, contribution] of loaded) {
		if (used.has(key)) continue;
		used.add(key);
		ordered.push(contribution);
	}

	const report: ContributionReport = { skipped, replaced: [...state.replaced] };
	state.report = report;
	if (state.reporter) {
		try {
			state.reporter(report);
		} catch {
			// An audit sink must never break the panel.
		}
	}
	return ordered;
}

/**
 * The wrapper every reader uses for `label`, `preview`, `visible`, `current`
 * and `action`: a throwing or rejecting plugin callback degrades to `fallback`
 * and reaches `onError`, while an async callback is still awaited.
 */
export function guard<T>(run: () => T | Promise<T>, fallback: T, onError: (error: unknown) => void): T | Promise<T> {
	try {
		const result = run();
		if (!isThenable(result)) return result;
		return Promise.resolve(result).then(
			(value) => value as T,
			(error: unknown) => {
				report(onError, error);
				return fallback;
			},
		);
	} catch (error) {
		report(onError, error);
		return fallback;
	}
}

function report(onError: (error: unknown) => void, error: unknown): void {
	try {
		onError(error);
	} catch {
		// A broken reporter must not break the panel either.
	}
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
	return (
		(typeof value === "object" || typeof value === "function") &&
		value !== null &&
		typeof (value as { then?: unknown }).then === "function"
	);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

function callable(value: unknown): value is (...args: never[]) => unknown {
	return typeof value === "function";
}

function issue(id: string, code: ContributionIssueCode, detail: string): ContributionIssue {
	return { id, code, detail };
}

/**
 * `id` must be `<owner>.<name>` with both sides non-empty, must match the map
 * key, and must agree with the declared owner. The name may contain dots.
 */
function validIdentity(key: string, value: Contribution): boolean {
	if (typeof value.id !== "string" || typeof value.owner !== "string") return false;
	if (value.id !== key) return false;
	const separator = value.id.indexOf(".");
	if (separator <= 0 || separator === value.id.length - 1) return false;
	return value.owner === value.id.slice(0, separator);
}

function validChoice(value: unknown): boolean {
	if (!isRecord(value)) return false;
	if (!nonEmptyString(value.setting) || typeof value.value !== "string") return false;
	if (!callable(value.current)) return false;
	if (value.hint !== undefined && typeof value.hint !== "string") return false;
	if (value.applyOnMove !== undefined && typeof value.applyOnMove !== "boolean") return false;
	return true;
}

function validRow(value: unknown): value is PluginRow {
	if (!isRecord(value)) return false;
	if (!nonEmptyString(value.category)) return false;
	if (typeof value.label !== "string" && !callable(value.label)) return false;
	if (!callable(value.action)) return false;
	if (value.preview !== undefined && !callable(value.preview)) return false;
	if (value.visible !== undefined && !callable(value.visible)) return false;
	if (value.choice !== undefined && !validChoice(value.choice)) return false;
	return true;
}

function validSidebar(value: unknown): value is PluginSidebarSection {
	return isRecord(value) && nonEmptyString(value.key) && typeof value.bottom === "boolean" && "rail" in value;
}

function validPalette(value: unknown): value is PluginPaletteCommand {
	return isRecord(value) && nonEmptyString(value.command) && (value.group === undefined || typeof value.group === "string");
}

/**
 * Header rows are plain text: an array whose every entry is a string (the empty
 * string included, so a plugin may ask for a blank line), or a function the
 * read point calls with the live context. An object is never a row.
 */
function validHeader(value: unknown): value is PluginHeader {
	if (!isRecord(value)) return false;
	const rows = value.rows;
	if (Array.isArray(rows)) return rows.every((row) => typeof row === "string");
	return callable(rows);
}

function copyHeader(value: PluginHeader): PluginHeader {
	return { rows: Array.isArray(value.rows) ? [...value.rows] : value.rows };
}

/**
 * Copy exactly the fields the row contract declares. Spreading would keep own
 * enumerable fields only, so a row written as a class instance would pass
 * validation (its methods are callable through the prototype) and then lose
 * `action`, `preview`, `visible` or `choice.current` in the copy.
 */
function cloneRow(value: PluginRow): PluginRow {
	const row: PluginRow = { category: value.category, label: value.label, action: value.action };
	if (value.preview !== undefined) row.preview = value.preview;
	if (value.visible !== undefined) row.visible = value.visible;
	if (value.choice !== undefined) {
		const choice: PluginRowChoice = { setting: value.choice.setting, value: value.choice.value, current: value.choice.current };
		if (value.choice.hint !== undefined) choice.hint = value.choice.hint;
		if (value.choice.applyOnMove !== undefined) choice.applyOnMove = value.choice.applyOnMove;
		row.choice = choice;
	}
	return row;
}

function normalize(key: string, value: Contribution, skipped: ContributionIssue[]): Contribution | undefined {
	const issues: ContributionIssue[] = [];
	try {
		if (!isRecord(value)) {
			skipped.push(issue(key, "invalid-contribution", "entry is not an object"));
			return undefined;
		}
		if (value.contract !== CONTRACT_VERSION) {
			skipped.push(issue(key, "incompatible-contract", `contract ${String(value.contract)} is not ${CONTRACT_VERSION}`));
			return undefined;
		}
		if (!validIdentity(key, value)) {
			skipped.push(issue(key, "invalid-id", "id must be a namespaced `<owner>.<name>` and equal its map key"));
			return undefined;
		}

		const contribution: Contribution = { id: key, owner: value.owner, contract: CONTRACT_VERSION };
		const rows = value.rows;
		if (rows !== undefined) {
			if (Array.isArray(rows) && rows.every(validRow)) contribution.rows = rows.map(cloneRow);
			else issues.push(issue(key, "malformed-rows", "rows must be an array of well-formed plugin rows"));
		}
		const sidebar = value.sidebar;
		if (sidebar !== undefined) {
			if (validSidebar(sidebar)) contribution.sidebar = { ...sidebar };
			else issues.push(issue(key, "malformed-sidebar", "sidebar must carry a key, a boolean bottom and a rail"));
		}
		const palette = value.palette;
		if (palette !== undefined) {
			if (validPalette(palette)) contribution.palette = { ...palette };
			else issues.push(issue(key, "malformed-palette", "palette must carry a command and, if present, a string group"));
		}
		const header = value.header;
		if (header !== undefined) {
			if (validHeader(header)) contribution.header = copyHeader(header);
			else issues.push(issue(key, "malformed-header", "header rows must be an array of strings or a function"));
		}
		skipped.push(...issues);
		return contribution;
	} catch {
		// Any property read can be a plugin getter: a throw is a refusal, never an escape.
		skipped.push(issue(key, "invalid-contribution", "reading the contribution threw"));
		return undefined;
	}
}
