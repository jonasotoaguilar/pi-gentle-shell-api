// The shared `Sections` preview: one list for every section row.
//
// Ported from `odd-worktree/lib/shell-api/sections-preview.ts` (12e9b9a) and adjusted to the v2
// contract. The host draws ONE preview for every `Sections` row: a title naming that row (`Sections ·
// rdd shown`) and a sample listing the sections active under its hypothetical, computed from its own
// visibility map (`/home/jona/dev/upstream/gentle-shell/extensions/gentle-shell.ts:3672,3679`). That
// list is closed to a shell API section: the host validates `visual-customization.json` against its own
// key list (`./visibility.ts`). Left alone, a section registered through the contract would never
// appear in the shared list, and its rows would draw a picture of the card instead.
//
// Two halves, one list:
//
// - `patchSharedSections` replaces each host `Sections` row in the live rows array with a shallow copy
//   whose `preview()` calls the host's own function UNCHANGED and appends the currently visible section
//   labels to its sample. It records what it replaced, so a rollback can put it back exactly.
// - `sharedSectionsPreview` is what a shell API toggle row returns: the host's title shape and the
//   same merged list, with THIS row's hypothetical applied to its own section on top of the persisted
//   state of the rest.
//
// Why the patch lives on a `Symbol.for` slot: a plugin bundle is inlined at build time, so two copies
// of this module can run in one process against one host array. The oracle kept the last patch in
// module scope, which made copy B's patch invisible to copy A's undo and left a patched host row in
// the host's array. One process-wide slot makes the patch every copy's patch.
//
// Nothing here may throw into the menu: a host preview that throws, a row that cannot be copied and a
// frozen array all leave the host's own drawing in place and lose only the shell API's labels.

import { isRecord } from "../contract/input.ts";
import type { RowPreview } from "../contract/types.ts";
import { snapshotSections } from "./bus.ts";
import type { HostCustomizeRow } from "./host-types.ts";
import { SECTION_LABEL_CONTEXT, SECTION_TOGGLE_ROW, SECTIONS_CATEGORY } from "./sections-rows.ts";
import { getSectionVisibility, isSectionVisible } from "./visibility.ts";

/** Marks a host row this module already wrapped; the value is the host row itself. */
const PATCHED_ROW: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/sections-preview.patched");

/** The same words WITHOUT the brackets, as they sit inside the host's list. */
const EMPTY_LIST_TEXT = "no optional sections";

/** The host's own empty list, drawn when no optional section is active. */
export const NO_OPTIONAL_SECTIONS = `[${EMPTY_LIST_TEXT}]`;

/** The host's whole sample shape: brackets around the list, nothing before or after. */
const BRACKET_LIST = /^\[([\s\S]*)\]$/u;

/** One replaced host row: where it was, what it was, and the wrapper now standing in its place. */
export interface PatchedSectionRow {
	/** The element's index in the live rows array at the moment it was replaced. */
	index: number;
	/** The host's own row object, untouched. */
	original: HostCustomizeRow;
	/** The shallow copy that is now in the array. */
	wrapper: HostCustomizeRow;
}

/** What one build's patch replaced, so a rollback can put all of it back. */
export interface SharedSectionsPatch {
	/** The live rows array the host holds. */
	array: HostCustomizeRow[];
	rows: readonly PatchedSectionRow[];
}

/** The two halves of a section identity; a bare id is not an identity in v2. */
export interface SectionIdentity {
	readonly owner: string;
	readonly id: string;
}

/** One process-wide slot: every copy of this module reads and writes the same last patch. */
const PREVIEW_STATE: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/sections-preview");

interface SectionsPreviewState {
	lastPatch?: SharedSectionsPatch;
}

function previewHost(): Record<symbol, SectionsPreviewState | undefined> {
	return globalThis as unknown as Record<symbol, SectionsPreviewState | undefined>;
}

/** A value left on the slot by another copy counts only when it is shaped like our state. */
function isPreviewState(value: unknown): value is SectionsPreviewState {
	return isRecord(value);
}

function previewState(): SectionsPreviewState {
	const host = previewHost();
	const existing = host[PREVIEW_STATE];
	if (isPreviewState(existing)) return existing;
	const created: SectionsPreviewState = {};
	host[PREVIEW_STATE] = created;
	return created;
}

/** Whether a value on the slot is a patch this module can act on. */
function isPatch(value: unknown): value is SharedSectionsPatch {
	return isRecord(value) && Array.isArray(value["array"]) && Array.isArray(value["rows"]);
}

/** The last patch any copy made, or `undefined` when no copy has patched this process yet. */
function lastPatch(): SharedSectionsPatch | undefined {
	const value = previewState().lastPatch;
	return isPatch(value) ? value : undefined;
}

/**
 * Replace every host `Sections` row in `array` with a shallow copy whose preview appends the
 * currently visible section labels.
 *
 * Idempotent per build: a row already carrying this module's marker (from ANY copy, because the
 * marker is `Symbol.for`) is skipped, so a second call cannot wrap a wrapper and therefore cannot
 * append twice. Never throws — a row that cannot be copied, and an array that refuses the assignment,
 * stay exactly as the host made them.
 *
 * Returns `undefined` when the array held no host `Sections` row to replace.
 */
export function patchSharedSections(array: HostCustomizeRow[]): SharedSectionsPatch | undefined {
	const patched: PatchedSectionRow[] = [];
	let length = 0;
	try {
		length = array.length;
	} catch {
		return undefined;
	}
	for (let index = 0; index < length; index++) {
		try {
			const original = array[index];
			if (!isHostSectionsRow(original)) continue;
			const wrapper: HostCustomizeRow = { ...original, preview: () => mergedHostPreview(original) };
			array[index] = wrapper;
			Object.defineProperty(wrapper, PATCHED_ROW, {
				value: original,
				enumerable: false,
				configurable: true,
			});
			patched.push({ index, original, wrapper });
		} catch {
			// A row we cannot copy (or an array that refuses the write) stays as the host made it.
		}
	}
	if (patched.length === 0) return undefined;
	const patch: SharedSectionsPatch = { array, rows: patched };
	previewState().lastPatch = patch;
	return patch;
}

/**
 * Put each original host row back by index, only while the element there still is this patch's
 * wrapper. The host may have moved elements between the patch and the rollback; an element it moved is
 * left alone rather than guessed at.
 *
 * With no explicit patch, the last patch ANY copy made is undone. That is what makes a rollback from a
 * second inlined copy restore a row the first copy wrapped, instead of leaving it patched forever.
 */
export function undoSharedSections(patch?: SharedSectionsPatch): void {
	const effective = patch ?? lastPatch();
	if (effective === undefined) return;
	for (const row of effective.rows) {
		try {
			if (effective.array[row.index] === row.wrapper) effective.array[row.index] = row.original;
		} catch {
			// frozen, sealed or moved: nothing more can be taken back from this array
		}
	}
	if (previewState().lastPatch === effective) delete previewState().lastPatch;
}

/** Test-only seam; deliberately not re-exported from `./index.ts`. */
export function resetSharedSectionsPreviewForTests(): void {
	delete previewState().lastPatch;
}

/**
 * What a shell API `Sections` toggle row returns: the host's title shape, and the shared list with
 * this row's own hypothetical (`shown`) applied to `section` instead of its persisted value.
 */
export function sharedSectionsPreview(label: string, shown: boolean, section: SectionIdentity): RowPreview {
	return {
		title: `Sections · ${label} ${shown ? "shown" : "hidden"}`,
		sample: sharedSample(section, shown),
	};
}

/**
 * Append the shell API's labels to the host's own list.
 *
 * The host's shape is `[a] [b]`, with its empty case written literally as `[no optional sections]`;
 * rebuilding it as `[a] [b] [issues]` keeps the host's own text. A sample that is not that bracket
 * shape gets the labels appended as `[...]` and is never dropped. No labels means the sample is
 * returned byte for byte, so the shell API adds nothing when it has nothing to add.
 */
export function mergeSectionLabels(sample: string, labels: readonly string[]): string {
	if (labels.length === 0) return sample;
	const additions = labels.map((label) => `[${label}]`);
	const match = BRACKET_LIST.exec(sample);
	if (match === null) return `${sample} ${additions.join(" ")}`;
	const inner = match[1] ?? "";
	const entries = inner === EMPTY_LIST_TEXT || inner.trim() === "" ? [] : inner.split("] [");
	return [...entries.map((entry) => `[${entry}]`), ...additions].join(" ");
}

/** One host row, copied with its sample extended. Its own preview is called, never reimplemented. */
function mergedHostPreview(row: HostCustomizeRow): RowPreview {
	const host = readHostPreview(row);
	const labels = safeSectionLabels();
	if (host === undefined) {
		// The host's preview threw or answered nonsense: its title is unknown, but the shell API's list
		// is still previewable, so the menu keeps working instead of breaking on one row.
		return { title: SECTIONS_CATEGORY, sample: mergeSectionLabels(NO_OPTIONAL_SECTIONS, labels) };
	}
	return { title: host.title, sample: mergeSectionLabels(host.sample, labels) };
}

/**
 * The base list, borrowed from the host: the original preview of a row whose `current()` is `true`
 * renders exactly the persisted state. Fallbacks, in order: the first host `Sections` row's original
 * sample, then the host's empty case.
 */
function baseSample(): string {
	const patch = lastPatch();
	if (patch === undefined) return NO_OPTIONAL_SECTIONS;
	for (const row of patch.rows) {
		if (!isCurrentChoice(row.original)) continue;
		const preview = readHostPreview(row.original);
		if (preview !== undefined) return preview.sample;
	}
	for (const row of patch.rows) {
		const preview = readHostPreview(row.original);
		if (preview !== undefined) return preview.sample;
	}
	return NO_OPTIONAL_SECTIONS;
}

function sharedSample(section: SectionIdentity, shown: boolean): string {
	try {
		return mergeSectionLabels(baseSample(), sectionLabels({ section, shown }));
	} catch {
		// The host renderer must never meet a throw from a shell API preview.
		return NO_OPTIONAL_SECTIONS;
	}
}

/** The shown shell API sections' labels, in the order the contract rendered them. */
function sectionLabels(focused?: { readonly section: SectionIdentity; readonly shown: boolean }): string[] {
	const visibility = getSectionVisibility();
	const labels: string[] = [];
	for (const rendered of snapshotSections(SECTION_LABEL_CONTEXT)) {
		const shown =
			focused !== undefined && sameSection(focused.section, rendered)
				? focused.shown
				: isSectionVisible(visibility, {
						owner: rendered.owner,
						id: rendered.id,
						// The render already resolved the stored flag through the seam; a section it
						// shows is the fallback for an absent flag, exactly like `defaultVisible`.
						defaultVisible: rendered.visible,
					});
		if (shown) labels.push(rendered.rowLabel);
	}
	return labels;
}

function sameSection(left: SectionIdentity, right: SectionIdentity): boolean {
	return left.owner === right.owner && left.id === right.id;
}

function safeSectionLabels(): string[] {
	try {
		return sectionLabels();
	} catch {
		return [];
	}
}

/**
 * Run the host's own preview exactly as the host would, and reject anything that is not its shape.
 * A preview that THROWS — or answers something that is not `{ title, sample }` — stays a fallback,
 * because the menu must never break on one row.
 */
function readHostPreview(row: HostCustomizeRow): RowPreview | undefined {
	const preview = row.preview;
	if (typeof preview !== "function") return undefined;
	try {
		const shown: unknown = preview.call(row);
		if (isRecord(shown) && typeof shown["title"] === "string" && typeof shown["sample"] === "string") {
			return { title: shown["title"], sample: shown["sample"] };
		}
	} catch {
		// A host preview that throws loses its own sample and nothing else.
	}
	return undefined;
}

/** Whether this host row's hypothetical is the persisted state, read live like the host does. */
function isCurrentChoice(row: HostCustomizeRow): boolean {
	const choice = row.choice;
	const current = choice?.current;
	if (choice === undefined || typeof current !== "function") return false;
	try {
		return current.call(choice) === true;
	} catch {
		return false;
	}
}

/**
 * A host `Sections` row: the host's page, a callable preview and a named setting — and not one the
 * shell API itself created (its own toggle rows share the page and both fields).
 */
function isHostSectionsRow(value: unknown): value is HostCustomizeRow {
	if (!isRecord(value)) return false;
	if (Object.hasOwn(value, PATCHED_ROW)) return false;
	if (Object.hasOwn(value, SECTION_TOGGLE_ROW)) return false;
	if (value["category"] !== SECTIONS_CATEGORY) return false;
	if (typeof value["preview"] !== "function") return false;
	const choice = value["choice"];
	return isRecord(choice) && typeof choice["setting"] === "string";
}
