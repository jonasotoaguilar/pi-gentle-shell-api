// Section visibility and collapse: the bridge's own persisted state about a plugin's section.
//
// Whether a section is shown is the shell API's state, not the plugin's: the plugin asked for a
// section, the bridge added the toggle that hides it. Keeping it here is what makes one
// `sections.register` call enough — a plugin never needs a store, a setting name, a file or a
// `current()` of its own, and the user's choice survives `/reload` like any native setting.
//
// Why not the host's `visual-customization.json`: Gentle Shell validates that file against a closed
// list of section keys (`/home/jona/dev/upstream/gentle-shell/lib/visual-customization-policy.ts`,
// `keysMatch`), so a third-party section key cannot live there. The user experience is the native one;
// the file deliberately is not.
//
// One file, two keys, in the contract's own store for the bridge's owner:
// `<config home>/gentle-shell/gentle-shell-bridge.json`
//
// ```json
// { "schemaVersion": 1, "values": { "sections": { "[\"acme\",\"music\"]": false }, "collapsed": { … } } }
// ```
//
// The map key is `JSON.stringify([owner, id])`: the identity is the pair, so two owners' sections with
// the same id can never share one flag, and no separator can be guessed out of a plugin string. A
// missing key falls back to the section's `defaultVisible` (absent means shown). Values that are not
// booleans are ignored rather than coerced, so a hand-edited file cannot make a "hidden" section
// render.
//
// The contract renders sections through one seam (`setSectionVisibilityOverride`), and
// `installSectionVisibilityOverride` is how this store answers it. Nothing runs at import time.

import { isRecord } from "../contract/input.ts";
import { setSectionVisibilityOverride } from "../contract/sections.ts";
import { createStoreSurface } from "../contract/store.ts";

/**
 * The owner the bridge's own state registers under. The contract store is one file per owner, so the
 * bridge needs an owner of its own; it is reserved the same way the package's rows are.
 */
export const BRIDGE_STORE_OWNER = "gentle-shell-bridge";

/** The key that holds section visibility. */
export const SECTIONS_STORE_KEY = "sections";

/** The key that holds collapse state. One file, two keys: the user's choices survive together. */
export const SECTIONS_COLLAPSED_KEY = "collapsed";

/** Encoded `(owner, id)` → flag. Only booleans from disk survive the read. */
export type SectionFlags = Record<string, boolean>;

const NO_FLAGS: Readonly<SectionFlags> = Object.freeze({});

/** The one key shape this module writes; the pair is encoded instead of joined, as in the registry. */
function flagKey(owner: string, id: string): string {
	return JSON.stringify([owner, id]);
}

function toFlagMap(value: unknown): SectionFlags {
	// A NULL-prototype map on purpose: a persisted key such as `__proto__` must be an ordinary entry.
	// On a plain `{}` that write hits the inherited setter, is silently dropped, and the next toggle
	// erases it.
	const map = Object.create(null) as SectionFlags;
	if (!isRecord(value)) return map;
	for (const [key, entry] of Object.entries(value)) {
		if (typeof entry === "boolean") map[key] = entry;
	}
	return map;
}

function store(): ReturnType<typeof createStoreSurface> {
	return createStoreSurface(BRIDGE_STORE_OWNER);
}

/** Read one flag map once, so a frame never costs a file read per section flag it asks about. */
function readFlags(key: string): SectionFlags {
	return toFlagMap(store().get<unknown>(key, NO_FLAGS));
}

/**
 * Whether one flag is on right now: the persisted value when there is one, otherwise the caller's
 * fallback. Own property only, so `"constructor"` never resolves to `Object`'s.
 */
function isFlagOn(map: SectionFlags, owner: string, id: string, fallback: boolean): boolean {
	const key = flagKey(owner, id);
	const stored = Object.hasOwn(map, key) ? map[key] : undefined;
	return typeof stored === "boolean" ? stored : fallback;
}

/**
 * Persist one flag, FIRST and synchronously, so the repaint that follows reads the new value. Reads the
 * current map in the same call, so two sections' writes never overwrite each other.
 */
function writeFlag(key: string, owner: string, id: string, value: boolean): void {
	const current = readFlags(key);
	const next = Object.create(null) as SectionFlags;
	for (const [entry, flag] of Object.entries(current)) next[entry] = flag;
	next[flagKey(owner, id)] = value;
	store().set(key, next);
}

/** The entire visibility map, one read. */
export function getSectionVisibility(): SectionFlags {
	return readFlags(SECTIONS_STORE_KEY);
}

/** Whether one section is visible right now: the persisted value, else `defaultVisible`. */
export function isSectionVisible(
	visibility: SectionFlags,
	section: { readonly owner: string; readonly id: string; readonly defaultVisible?: boolean },
): boolean {
	return isFlagOn(visibility, section.owner, section.id, section.defaultVisible !== false);
}

/** Persist one section's visibility. */
export function setSectionVisible(owner: string, id: string, visible: boolean): void {
	writeFlag(SECTIONS_STORE_KEY, owner, id, visible);
}

/** The entire collapse map, one read. */
export function getSectionCollapsed(): SectionFlags {
	return readFlags(SECTIONS_COLLAPSED_KEY);
}

/** Whether one section is collapsed right now. A section with no stored value is EXPANDED. */
export function isSectionCollapsed(
	collapsed: SectionFlags,
	section: { readonly owner: string; readonly id: string },
): boolean {
	return isFlagOn(collapsed, section.owner, section.id, false);
}

/** Persist one section's collapse state. */
export function setSectionCollapsed(owner: string, id: string, collapsed: boolean): void {
	writeFlag(SECTIONS_COLLAPSED_KEY, owner, id, collapsed);
}

/**
 * Answer the contract's visibility seam from this store. The session entry calls this once; calling it
 * again replaces the same answer, so a reload or a second copy cannot double-install anything.
 *
 * Each call the render makes reads the store: the seam is asked per section, and the store is
 * deliberately cache-free so a choice written by another process is never hidden behind a stale map.
 */
export function installSectionVisibilityOverride(): void {
	setSectionVisibilityOverride((owner, id) => {
		const visibility = getSectionVisibility();
		const key = flagKey(owner, id);
		const stored = Object.hasOwn(visibility, key) ? visibility[key] : undefined;
		return typeof stored === "boolean" ? stored : undefined;
	});
}
