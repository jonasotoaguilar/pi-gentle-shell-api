// The shared `Sections` preview: one list for every section row.
//
// Ported from `odd-worktree/tests/shell-api/sections-preview.test.ts` (12e9b9a). The oracle drove the
// patch through the capture backend; capture is T16's unit (`src/bridge/capture.ts` does not exist
// yet), so the same assertions are driven through this unit's own `patchSharedSections` on the rows
// array the host holds. What the v2 contract forces is the identity: a section is `(owner, id)`, so
// `sharedSectionsPreview` is told which section it previews, never a bare id.
//
// Set aside verbatim, with the owning unit:
// - `a factory that throws leaves the host's own preview functions exactly as they were`
//   (T16 `capture`: it asserts the provisional injection and its rollback, including the `Card style`
//   splice that does not exist in this unit).

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { snapshotProviders } from "../../src/bridge/bus.ts";
import {
	mergeSectionLabels,
	NO_OPTIONAL_SECTIONS,
	patchSharedSections,
	resetSharedSectionsPreviewForTests,
	sharedSectionsPreview,
	undoSharedSections,
} from "../../src/bridge/sections-preview.ts";
import { SECTION_ROWS_PROVIDER_ID, SECTIONS_CATEGORY, installSectionRows } from "../../src/bridge/sections-rows.ts";
import { setSectionVisible } from "../../src/bridge/visibility.ts";
import { registerSection } from "../../src/contract/sections.ts";
import type { HostCustomizeRow } from "../../src/bridge/host-types.ts";
import type { Row, RowContext, SectionInput } from "../../src/contract/types.ts";

const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<string, unknown>;

let configHome: string;
let previousConfigHome: string | undefined;

test.before(() => {
	configHome = mkdtempSync(join(tmpdir(), "gsb-preview-"));
	previousConfigHome = process.env.GENTLE_PI_CONFIG_HOME;
	process.env.GENTLE_PI_CONFIG_HOME = configHome;
});

test.after(() => {
	if (previousConfigHome === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
	else process.env.GENTLE_PI_CONFIG_HOME = previousConfigHome;
	rmSync(configHome, { recursive: true, force: true });
});

test.beforeEach(() => {
	rmSync(join(configHome, "gentle-shell"), { recursive: true, force: true });
	delete holder()[REGISTRY];
	resetSharedSectionsPreviewForTests();
});

const section = (owner: string, id: string, extra: Partial<SectionInput> = {}): void => {
	registerSection(owner, {
		id,
		title: id.toUpperCase(),
		lines: () => [`body ${id}`],
		...extra,
	});
};

const ctx = (): RowContext => ({ theme: "dark", configHome });

/** The shell API's own rows, read from the one provider it registers on the host's `Sections` page. */
const apiRows = (): readonly Row[] => {
	const provider = snapshotProviders().find((entry) => entry.id === SECTION_ROWS_PROVIDER_ID);
	assert.ok(provider !== undefined, "the shell API registers its own Sections provider");
	return provider.rows(ctx());
};

/**
 * The menu array as the host holds it after one build: its own rows, the shared-preview patch, and
 * the shell API's rows appended by the capture backend on the same build.
 */
const menu = (hostRows: HostCustomizeRow[]): HostCustomizeRow[] => {
	patchSharedSections(hostRows);
	hostRows.push(...apiRows());
	return hostRows;
};

/** The host's persisted section visibility for these tests: one section hidden, two shown. */
const VISIBILITY: Record<string, boolean> = { changes: true, rdd: false, agents: true };

/**
 * The host's own `Sections` rows (`/home/jona/dev/upstream/gentle-shell/extensions/gentle-shell.ts:3672,3679`):
 * two per key, each with the host's inline preview closure over its own visibility map.
 */
const hostSectionsRows = (visibility: Record<string, boolean>): HostCustomizeRow[] => {
	const rows: HostCustomizeRow[] = [];
	for (const key of ["changes", "rdd", "agents"]) {
		for (const shown of [true, false]) {
			const value = shown ? "shown" : "hidden";
			rows.push({
				category: SECTIONS_CATEGORY,
				label: () => key,
				choice: {
					setting: key,
					value,
					current: () => visibility[key] === shown,
					applyOnMove: false,
				},
				preview: () => {
					const hypothetical = { ...visibility, [key]: shown };
					const active = Object.entries(hypothetical)
						.filter(([, on]) => on)
						.map(([name]) => name);
					return {
						title: `Sections · ${key} ${value}`,
						sample: `[${active.join("] [") || "no optional sections"}]`,
					};
				},
				action: () => {},
			});
		}
	}
	return rows;
};

const rowFor = (
	rows: readonly HostCustomizeRow[],
	match: (row: HostCustomizeRow) => boolean,
): HostCustomizeRow => {
	const found = rows.find(match);
	assert.ok(found !== undefined, "the menu holds the row this test writes about");
	return found;
};

const toggleRow = (rows: readonly HostCustomizeRow[], setting: string, value: string): HostCustomizeRow =>
	rowFor(rows, (row) => row.choice?.setting === setting && row.choice.value === value);

const inlineHelpers = {
	input: async () => undefined,
	confirm: async () => true,
	capture: async () => undefined,
};

test("the host's own Sections row gains the shell API labels and keeps its title", () => {
	section("acme", "loon.issues", { title: "ISSUES" });
	section("acme", "loon.music", { title: "MUSIC" });
	installSectionRows();

	const rows = menu(hostSectionsRows(VISIBILITY));

	const hostRow = toggleRow(rows, "changes", "shown");
	assert.deepEqual(hostRow.preview?.(), {
		title: "Sections · changes shown",
		sample: "[changes] [agents] [issues] [music]",
	});
	assert.deepEqual(
		hostRow.preview?.(),
		hostRow.preview?.(),
		"reading the preview twice never double-appends the shell API's labels",
	);

	assert.deepEqual(toggleRow(rows, "issues", "shown").preview?.(), {
		title: "Sections · issues shown",
		sample: "[changes] [agents] [issues] [music]",
	});
	assert.deepEqual(toggleRow(rows, "issues", "hidden").preview?.(), {
		title: "Sections · issues hidden",
		sample: "[changes] [agents] [music]",
	});
});

test("a hidden shell API section leaves the list, and its own row puts it back", async () => {
	section("acme", "loon.issues", { title: "ISSUES" });
	section("acme", "loon.music", { title: "MUSIC" });
	installSectionRows();
	const rows = menu(hostSectionsRows(VISIBILITY));

	const hideIssues = toggleRow(rows, "issues", "hidden");
	assert.ok(typeof hideIssues.action === "function");
	await hideIssues.action(inlineHelpers);
	assert.deepEqual(
		[toggleRow(rows, "issues", "shown").choice?.current(), toggleRow(rows, "issues", "hidden").choice?.current()],
		[false, true],
		"the press persisted hidden",
	);

	assert.equal(
		toggleRow(rows, "issues", "shown").preview?.().sample,
		"[changes] [agents] [issues] [music]",
		"the focused row previews its OWN hypothetical, on top of the persisted state of the rest",
	);
	assert.equal(
		toggleRow(rows, "issues", "hidden").preview?.().sample,
		"[changes] [agents] [music]",
		"and the hidden hypothetical leaves it out",
	);
	assert.equal(
		toggleRow(rows, "changes", "shown").preview?.().sample,
		"[changes] [agents] [music]",
		"the host's own row follows the persisted state, not a hypothetical",
	);
});

test("a throwing host preview cannot break the menu", () => {
	section("acme", "loon.issues", { title: "ISSUES" });
	installSectionRows();
	const hostRows = hostSectionsRows(VISIBILITY);
	const broken = hostRows[0];
	assert.ok(broken !== undefined);
	broken.preview = () => {
		throw new Error("host preview exploded");
	};

	const rows = menu(hostRows);

	const hostRow = toggleRow(rows, "changes", "shown");
	const preview = hostRow.preview?.();
	assert.ok(preview !== undefined, "the row still has a preview");
	assert.equal(preview.title, "Sections", "the title it could not read falls back to the category");
	assert.equal(preview.sample, "[issues]", "and the shell API's own list is still previewable");
});

test("hiding a section through the store removes it from the host's sample", () => {
	section("acme", "loon.issues", { title: "ISSUES" });
	installSectionRows();
	const rows = menu(hostSectionsRows(VISIBILITY));
	assert.equal(
		toggleRow(rows, "changes", "shown").preview?.().sample,
		"[changes] [agents] [issues]",
		"the section is in the shared list while it is shown",
	);

	setSectionVisible("acme", "loon.issues", false);

	assert.equal(
		toggleRow(rows, "changes", "shown").preview?.().sample,
		"[changes] [agents]",
		"a hidden section is out of the list the host's row draws",
	);
});

test("a second patch of the same array wraps nothing twice when the host re-renders", () => {
	section("acme", "loon.issues", { title: "ISSUES" });
	installSectionRows();
	const rows = hostSectionsRows(VISIBILITY);

	const patch = patchSharedSections(rows);
	assert.ok(patch !== undefined, "the host's rows were patched");

	assert.equal(patchSharedSections(rows), undefined, "the second build finds every row already wrapped");
	assert.equal(
		toggleRow(rows, "changes", "shown").preview?.().sample,
		"[changes] [agents] [issues]",
		"and the labels were not appended twice",
	);
});

test("a section that disappears takes only its label out of the shared list", () => {
	section("acme", "loon.issues", { title: "ISSUES" });
	const dispose = registerSection("acme", { id: "loon.music", title: "MUSIC", lines: () => ["body"] });
	installSectionRows();
	const rows = menu(hostSectionsRows(VISIBILITY));
	assert.equal(
		toggleRow(rows, "changes", "shown").preview?.().sample,
		"[changes] [agents] [issues] [music]",
	);

	dispose();

	assert.equal(
		toggleRow(rows, "changes", "shown").preview?.().sample,
		"[changes] [agents] [issues]",
		"the host's row stays patched and reads the live section list",
	);
	assert.deepEqual(
		apiRows().map((row) => row.choice?.setting),
		["issues", "issues"],
		"its own toggle rows are gone with it",
	);
});

test("undo restores every host row by identity, and never guesses at a row the host moved", () => {
	const rows = hostSectionsRows(VISIBILITY);
	const originals = rows.slice();
	const patch = patchSharedSections(rows);
	assert.ok(patch !== undefined);

	const first = rows[0];
	const second = rows[1];
	assert.ok(first !== undefined && second !== undefined);
	rows[0] = second;
	rows[1] = first;

	undoSharedSections(patch);

	assert.equal(rows[0], second, "the element at the recorded index is not the wrapper, so it is left alone");
	assert.equal(rows[1], first);
});

test("a second module copy's patch is visible to this copy's undo", async () => {
	// A query string re-evaluates this module only, the local model of two inlined copies.
	const specifier = "../../src/bridge/sections-preview.ts?second-copy";
	const copy: typeof import("../../src/bridge/sections-preview.ts") = await import(specifier);
	const rows = hostSectionsRows(VISIBILITY);
	const originals = rows.slice();

	const patch = copy.patchSharedSections(rows);
	assert.ok(patch !== undefined);

	// This copy never patched this array: it can only restore it through the shared slot.
	undoSharedSections(undefined);

	assert.deepEqual(rows, originals, "no patched host row is left behind");
});

test("two module copies share the base list a toggle row previews", async () => {
	const specifier = "../../src/bridge/sections-preview.ts?second-copy";
	const copy: typeof import("../../src/bridge/sections-preview.ts") = await import(specifier);
	section("acme", "loon.issues", { title: "ISSUES" });
	installSectionRows();

	copy.patchSharedSections(hostSectionsRows(VISIBILITY));

	assert.deepEqual(sharedSectionsPreview("issues", true, { owner: "acme", id: "loon.issues" }), {
		title: "Sections · issues shown",
		sample: "[changes] [agents] [issues]",
	});
});

// ---------------------------------------------------------------------------------------------
// The list merge: the host's own words are kept, never reimplemented
// ---------------------------------------------------------------------------------------------

test("the merge keeps the host's bracket shape and its empty case", () => {
	assert.equal(mergeSectionLabels("[changes] [agents]", ["issues"]), "[changes] [agents] [issues]");
	assert.equal(mergeSectionLabels(NO_OPTIONAL_SECTIONS, ["issues"]), "[issues]");
	assert.equal(mergeSectionLabels("[changes]", []), "[changes]", "no labels means the sample byte for byte");
	assert.equal(mergeSectionLabels("plain sample", ["issues"]), "plain sample [issues]");
});
