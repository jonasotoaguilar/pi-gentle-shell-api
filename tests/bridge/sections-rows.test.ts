// The automatic `Sections` toggle rows, against the contract's section render.
//
// Ported from `odd-worktree/tests/shell-api/sections-rows.test.ts` (12e9b9a). What the v2 contract
// forces is the driver, not the behaviour: a section is registered as `(owner, id)`, the provider joins
// the host's `Sections` page by NAME (`page: { host }`) instead of carrying a `category` on every row,
// the store is the contract's per-owner file, and the frame is asked for through the bridge's
// `requestRepaint()` instead of the host invalidating after an action the bridge never reached.
//
// Set aside verbatim, with the owning unit:
// - `hiding takes effect on the sidebar's next frame, without building the section again`
//   (T19 `sidebar-render`: `cardTitles()` is the rail's render, not this unit's).
// - the `cardTitles()` assertions of `a disposed section loses its rows and its card`,
//   `two sections with the same id replace each other instead of duplicating` and
//   `defaultVisible false starts hidden, and the rows say so` (T19 `sidebar-render` as well).
// - the keyboard half of `apply-on-move.test.ts`'s `the Sections toggle moves with ←/→ and
//   applies only on Enter (A1, A4)` (the host menu's key driver; the row's `applyOnMove: false`
//   assertion is kept below).
// - the repaint-cost instrument of `surface-repaint-cost.test.ts`'s `T36/S19: a section toggle asks
//   for ONE differential frame and invalidates nothing`, and the rail-attach half of
//   `rail-surfaces.test.ts`'s R3 visibility tests (T19; the one-frame count is pinned below).

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
	SECTION_HIDDEN,
	SECTION_ROWS_PROVIDER_ID,
	SECTION_SHOWN,
	SECTIONS_CATEGORY,
	installSectionRows,
} from "../../src/bridge/sections-rows.ts";
import { resetSharedSectionsPreviewForTests } from "../../src/bridge/sections-preview.ts";
import { snapshotProviders } from "../../src/bridge/bus.ts";
import { resetRepaintForTests, setRepaintHost } from "../../src/bridge/repaint.ts";
import { registerSection } from "../../src/contract/sections.ts";
import type { Row, RowContext, SectionInput } from "../../src/contract/types.ts";

const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<string, unknown>;

let configHome: string;
let previousConfigHome: string | undefined;
let frames = 0;

test.before(() => {
	configHome = mkdtempSync(join(tmpdir(), "gsb-rows-"));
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
	resetRepaintForTests();
	frames = 0;
});

/** The host the menu build hands the bridge: one `requestRender()` is one differential frame. */
const captureFrameHost = (): void => {
	setRepaintHost({
		terminal: {},
		requestRender: () => {
			frames += 1;
		},
	});
};

const section = (owner: string, id: string, extra: Partial<SectionInput> = {}): void => {
	registerSection(owner, {
		id,
		title: id.toUpperCase(),
		lines: () => [`body ${id}`],
		...extra,
	});
};

const ctx = (): RowContext => ({ theme: "dark", configHome });

const labelText = (label: Row["label"]): string => (typeof label === "function" ? label() : label);

/** The one internal provider, read straight from the bus so a build needs no menu. */
const rowsNow = (): readonly Row[] => {
	const provider = snapshotProviders().find((entry) => entry.id === SECTION_ROWS_PROVIDER_ID);
	assert.ok(provider !== undefined, "the shell API registers its own Sections provider");
	return provider.rows(ctx());
};

const settingsOf = (rows: readonly Row[]): string[] => rows.map((row) => row.choice?.setting ?? "");

/** The `●`/`○` lines the host's renderer draws: consecutive rows sharing one setting become one line. */
const toggleLines = (rows: readonly Row[]): string[] => {
	const lines: string[] = [];
	let index = 0;
	while (index < rows.length) {
		const setting = rows[index]?.choice?.setting;
		if (setting === undefined) {
			index += 1;
			continue;
		}
		let end = index;
		while (end + 1 < rows.length && rows[end + 1]?.choice?.setting === setting) end += 1;
		const marks = rows.slice(index, end + 1).map((row) => {
			const mark = row.choice?.current() === true ? "●" : "○";
			return `${mark} ${row.choice?.value ?? ""}`.trim();
		});
		lines.push(`${setting} ${marks.join(" ")}`);
		index = end + 1;
	}
	return lines;
};

const storePath = (): string => join(configHome, "gentle-shell", "gentle-shell-bridge.json");

test("a section becomes two consecutive Sections rows carrying its title as a label, and both values", () => {
	section("loon", "loon.music", { title: "MUSIC" });
	installSectionRows();

	const provider = snapshotProviders().find((entry) => entry.id === SECTION_ROWS_PROVIDER_ID);
	assert.ok(provider !== undefined, "the shell API registers its own Sections provider");
	assert.deepEqual(provider.page, { host: SECTIONS_CATEGORY }, "the provider joins the host's own Sections page");

	const injected = rowsNow();
	assert.equal(injected.length, 2, "exactly one toggle: two values, two rows");
	assert.equal(
		injected[0]?.choice?.setting,
		"music",
		"the line's name is the row label, never the section id",
	);
	assert.equal(injected[0]?.choice?.setting, injected[1]?.choice?.setting, "one setting, two values");
	assert.deepEqual(
		injected.map((row) => row.choice?.value),
		[SECTION_SHOWN, SECTION_HIDDEN],
		"consecutive rows, so the host draws one line",
	);
	assert.equal(injected[0]?.choice?.applyOnMove, false, "the toggle defers to Enter");
	assert.deepEqual(
		injected.map((row) => labelText(row.label)),
		["music", "music"],
		"the label is the title as a human reads it, in the row label and in the setting",
	);

	const lines = toggleLines(injected);
	assert.equal(lines.length, 1, "one rendered line per section");
	assert.ok(lines[0]?.startsWith("music "), "the rendered line reads as a label");
	assert.equal(lines[0]?.includes("Section:"), false, "no prefix is added to the label");
	assert.equal(lines[0]?.includes("loon.music"), false, "and the id never appears in the row");
	assert.ok(lines[0]?.includes("● shown"), "defaultVisible defaults to shown");
	assert.ok(lines[0]?.includes("○ hidden"));
	assert.ok(
		injected.some((row) => labelText(row.label).includes("music")),
		"the label is what the row reads as",
	);
});

test("toggling persists to the shell API store first, then the host repaints", async () => {
	section("loon", "loon.music", { title: "MUSIC" });
	installSectionRows();
	captureFrameHost();
	const rows = rowsNow();
	const framesBefore = frames;

	const hide = rows.find((row) => row.choice?.setting === "music" && row.choice.value === SECTION_HIDDEN);
	assert.ok(hide?.action !== undefined, "the hidden value is a row with an action");

	hide.action();
	assert.equal(frames, framesBefore + 1, "the frame is asked before the action returns");
	await hide.action();
	assert.equal(frames, framesBefore + 1, "a second press of the value in force asks for no frame");

	assert.deepEqual(JSON.parse(readFileSync(storePath(), "utf8")), {
		schemaVersion: 1,
		values: { sections: { '["loon","loon.music"]': false } },
	});
	assert.equal(frames, framesBefore + 1, "the bridge asks for one differential frame");

	const lines = toggleLines(rowsNow());
	assert.ok(lines[0]?.includes("○ shown"), "the bullet left shown");
	assert.ok(lines[0]?.includes("● hidden"), "and landed on hidden");
});

test("both values draw the host's shared Sections preview, never a picture of the card", () => {
	section("loon", "loon.music", { title: "MUSIC" });
	installSectionRows();

	const rows = rowsNow();
	const shown = rows.find((row) => row.choice?.value === SECTION_SHOWN);
	const hidden = rows.find((row) => row.choice?.value === SECTION_HIDDEN);
	assert.ok(shown !== undefined && hidden !== undefined);

	assert.deepEqual(shown.preview(), {
		title: "Sections · music shown",
		sample: "[music]",
	});
	assert.deepEqual(hidden.preview(), {
		title: "Sections · music hidden",
		sample: "[no optional sections]",
	});
});

test("a press that would store the value already in force changes nothing and asks for no frame", async () => {
	section("loon", "loon.music", { title: "MUSIC" });
	installSectionRows();
	captureFrameHost();

	const shown = rowsNow().find((row) => row.choice?.setting === "music" && row.choice.value === SECTION_SHOWN);
	assert.ok(shown?.action !== undefined);
	await shown.action();

	assert.equal(frames, 0, "no frame for a write that changes nothing");
	assert.equal(existsSync(storePath()), false, "and nothing written to the store either");
});

test("a section registered later gains rows without re-registering the provider", () => {
	section("acme", "first", { title: "FIRST" });
	installSectionRows();

	assert.equal(rowsNow().length, 2);

	section("acme", "second", { title: "SECOND" });

	assert.deepEqual(
		settingsOf(rowsNow()),
		["first", "first", "second", "second"],
		"rows are built per menu build from the live registry, each named by its label",
	);
});

test("a disposed section loses its rows", () => {
	const dispose = registerSection("acme", {
		id: "gone",
		title: "GONE",
		lines: () => ["body gone"],
	});
	section("acme", "stays", { title: "STAYS" });
	installSectionRows();
	assert.equal(toggleLines(rowsNow()).length, 2);

	dispose();

	assert.deepEqual(settingsOf(rowsNow()), ["stays", "stays"]);
});

test("two sections with the same id replace each other instead of duplicating", () => {
	section("acme", "dup", { title: "FIRST TITLE" });
	section("acme", "dup", { title: "SECOND TITLE" });
	section("acme", "other", { title: "OTHER" });
	installSectionRows();

	const rows = rowsNow();
	const dupRows = rows.filter((row) => row.choice?.setting === "second title");
	assert.equal(dupRows.length, 2, "still one toggle for that id");
	assert.equal(
		toggleLines(rows).filter((line) => line.startsWith("second title")).length,
		1,
		"and one line, named by the live title's label",
	);

	// One rendered label per toggle value, so the same label appears twice by design; what matters is
	// that the replaced label is gone.
	const rendered = [...new Set(rows.map((row) => labelText(row.label)).filter((label) => label.includes("title")))];
	assert.deepEqual(rendered, ["second title"], "the replaced title is not left in the menu");
});

test("each section's line is independent: one toggle never writes another's key", async () => {
	section("acme", "a", { title: "AAA" });
	section("acme", "b", { title: "BBB" });
	installSectionRows();

	const hideB = rowsNow().find((row) => row.choice?.setting === "bbb" && row.choice.value === SECTION_HIDDEN);
	assert.ok(hideB?.action !== undefined);
	await hideB.action();

	assert.deepEqual(JSON.parse(readFileSync(storePath(), "utf8")), {
		schemaVersion: 1,
		values: { sections: { '["acme","b"]': false } },
	});
	const rows = rowsNow();
	const currentFor = (setting: string, value: string): boolean | undefined =>
		rows.find((row) => row.choice?.setting === setting && row.choice.value === value)?.choice?.current();
	assert.equal(currentFor("aaa", "shown"), true, "the untouched section stays shown");
	assert.equal(currentFor("bbb", "shown"), false);
	assert.equal(currentFor("bbb", "hidden"), true);
});

test("defaultVisible false starts hidden, and the rows say so", () => {
	section("acme", "quiet", { title: "QUIET", defaultVisible: false });
	installSectionRows();

	const line = toggleLines(rowsNow())[0];
	assert.ok(line?.includes("○ shown"));
	assert.ok(line?.includes("● hidden"));
});
