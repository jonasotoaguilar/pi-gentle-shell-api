// The package's host-forward entry (`./forward`): hand the contributions that
// passed the box's collision rules to the seams a host exposes, so plugins
// written against this package appear in that host.
//
// The package defines the minimal seam interface and nothing more: a host
// supplies the implementation against its own internals. No installed host
// exposes an additive seam today, so a host change is required before this
// entry has anything to drive.
//
// This entry is deliberately powerless beyond the two additive methods it
// calls. It never writes the box, never mutates a stored entry, forwards each id
// at most once, and never lets a broken plugin callback or a broken seam reach
// the host: a throwing seam call is dropped for that id, the other ids continue.

import { guard, readContributions } from "./reader.ts";
import type { PluginRail, PluginRow, PluginRowChoice, PluginRowPreview, PluginSidebarSection } from "./types.ts";

/**
 * The minimal additive seam a host implements to receive contributions. Both
 * methods are optional: a host that cannot paint rows, or has no sidebar, leaves
 * one out and the forwarder reports the payload as unsupported instead.
 */
export interface ShellSeams {
	/** Append plugin rows to the customize panel. Returns a disposer. */
	addRows?(id: string, rows: readonly PluginRow[]): (() => void) | void;
	/** Add a plugin sidebar section. Returns a disposer. */
	addSidebarSection?(id: string, section: PluginSidebarSection): (() => void) | void;
}

export interface ForwardOptions {
	/** Owners to place first, in this order; everything else keeps insertion order. */
	order?: readonly string[];
}

/** A payload with no seam to reach: the method is missing, or no seam exists yet. */
export type ForwardUnsupportedKind = "rows" | "sidebar" | "palette" | "header";

export interface ForwardResult {
	/** Ids that reached at least one seam. */
	forwarded: string[];
	/** Present payloads no seam can take, in contribution order. */
	unsupported: { id: string; kind: ForwardUnsupportedKind }[];
	/** Undo every registration; a second call is a no-op and a throwing disposer is swallowed. */
	dispose(): void;
}

/** The forwarder has no reporter of its own: the host's seams must never break, so errors stop here. */
const ignore = (): void => {};

/**
 * Forward every contribution that passed validation, in the declared owner order.
 * `seams` is the host's implementation of the additive seam; `options.order` is
 * the owner list the host parsed from `plugins.json`.
 */
export function forwardToShellApi(seams: ShellSeams, options: ForwardOptions = {}): ForwardResult {
	const addRows = seamMethod(seams, "addRows");
	const addSidebarSection = seamMethod(seams, "addSidebarSection");
	const forwarded: string[] = [];
	const unsupported: ForwardResult["unsupported"] = [];
	const disposers: Array<() => void> = [];
	const handled = new Set<string>();

	for (const entry of readContributions({ order: options.order })) {
		if (handled.has(entry.id)) continue;
		handled.add(entry.id);
		let reached = false;
		if (entry.rows !== undefined) {
			if (addRows === undefined) unsupported.push({ id: entry.id, kind: "rows" });
			else reached = invoke(addRows, entry.id, entry.rows.map(guardRow), disposers) || reached;
		}
		if (entry.sidebar !== undefined) {
			if (addSidebarSection === undefined) unsupported.push({ id: entry.id, kind: "sidebar" });
			else reached = invoke(addSidebarSection, entry.id, guardSection(entry.sidebar), disposers) || reached;
		}
		if (entry.palette !== undefined) unsupported.push({ id: entry.id, kind: "palette" });
		if (entry.header !== undefined) unsupported.push({ id: entry.id, kind: "header" });
		if (reached) forwarded.push(entry.id);
	}

	let disposed = false;
	return {
		forwarded,
		unsupported,
		dispose(): void {
			if (disposed) return;
			disposed = true;
			for (const disposer of disposers.splice(0)) {
				try {
					disposer();
				} catch {
					// One broken disposer must not keep the others from running.
				}
			}
		},
	};
}

/** A seam method, or `undefined` when the host does not implement it (a hostile getter included). */
function seamMethod<K extends keyof ShellSeams>(seams: ShellSeams, key: K): NonNullable<ShellSeams[K]> | undefined {
	try {
		const method = seams[key];
		return typeof method === "function" ? method : undefined;
	} catch {
		return undefined;
	}
}

/** Call one seam. A throw drops that payload for that id; the returned disposer is kept otherwise. */
function invoke<P>(
	seam: (id: string, payload: P) => (() => void) | void,
	id: string,
	payload: P,
	disposers: Array<() => void>,
): boolean {
	try {
		const disposer = seam(id, payload);
		if (typeof disposer === "function") disposers.push(disposer);
		return true;
	} catch {
		return false;
	}
}

function emptyPreview(): PluginRowPreview {
	return { title: "", sample: "" };
}

/**
 * The row a seam receives: the plugin's own row shape, with every callback
 * behind `guard` so a throw or a rejection degrades to a fallback. The callbacks
 * are read here, at forward time, never later from the stored entry.
 */
function guardRow(row: PluginRow): PluginRow {
	const guarded: PluginRow = {
		category: row.category,
		label: guardLabel(row.label),
		action: () => guard(() => row.action(), undefined, ignore),
	};
	const preview = row.preview;
	if (preview !== undefined) guarded.preview = () => guardValue(() => preview(), emptyPreview());
	const visible = row.visible;
	if (visible !== undefined) guarded.visible = () => guardValue(() => visible(), false);
	const choice = row.choice;
	if (choice !== undefined) {
		const guardedChoice: PluginRowChoice = {
			setting: choice.setting,
			value: choice.value,
			current: () => guardValue(() => choice.current(), false),
		};
		if (choice.hint !== undefined) guardedChoice.hint = choice.hint;
		if (choice.applyOnMove !== undefined) guardedChoice.applyOnMove = choice.applyOnMove;
		guarded.choice = guardedChoice;
	}
	return guarded;
}

function guardLabel(label: PluginRow["label"]): PluginRow["label"] {
	if (typeof label !== "function") return label;
	return () => guardValue(() => label(), "");
}

/**
 * `guard` for the row and rail slots the contract declares synchronous. `guard`
 * returns `T | Promise<T>` because `action` may be async; these slots cannot be,
 * so the value is narrowed back to `T`. A callback that returns a promise anyway
 * still gets `guard`'s rejection handling; the type is what the contract declares.
 */
function guardValue<T>(run: () => T, fallback: T): T {
	// SAFETY: `guard` returns the synchronous value whenever `run` returns a non-thenable, which is what these slots declare.
	return guard(run, fallback, ignore) as T;
}

/** A sidebar section whose rail cannot break the host: a throwing render paints nothing. */
function guardSection(section: PluginSidebarSection): PluginSidebarSection {
	return { key: section.key, bottom: section.bottom, rail: guardRail(section.rail) };
}

function guardRail(rail: PluginRail): PluginRail {
	const guarded: PluginRail = { render: (width) => guardValue(() => rail.render(width), []) };
	const digest = guardDigest(rail);
	if (digest !== undefined) guarded.digest = digest;
	const invalidate = guardInvalidate(rail);
	if (invalidate !== undefined) guarded.invalidate = invalidate;
	return guarded;
}

/** Keep `digest` only when the plugin has one; a throwing getter or call degrades to the empty digest. */
function guardDigest(rail: PluginRail): (() => string) | undefined {
	try {
		const digest = rail.digest;
		if (typeof digest !== "function") return undefined;
		return () => guardValue(() => digest.call(rail), "");
	} catch {
		return undefined;
	}
}

function guardInvalidate(rail: PluginRail): (() => void) | undefined {
	try {
		const invalidate = rail.invalidate;
		if (typeof invalidate !== "function") return undefined;
		return () => {
			guard(() => invalidate.call(rail), undefined, ignore);
		};
	} catch {
		return undefined;
	}
}
