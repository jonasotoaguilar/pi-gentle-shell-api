// Section rendering on the host's rail, against a fake host: the framed output the user sees.
//
// Ported from `odd-worktree/tests/shell-api/sidebar-render.test.ts` and the rail half of
// `section-interaction.test.ts` (12e9b9a), adapted to the v2 contract. Every assertion here is about
// FRAMED output or an answered pointer event: this contributor supplies rows and card groups, and
// the host's own frame draws the card. A raw string in a rail's output is not a rendered section.
//
// What v2 changed:
// - a section is `(owner, id)`, so every assertion about identity names both halves (S4);
// - the contract renders sections (`renderSections`) and reports their failure, and the shared
//   visibility/collapse store answers it through a seam, so this module paints what the contract
//   produced instead of re-validating a body;
// - the rail backend (`./sidebar.ts`) holds one contributor per OWNER, and this module registers
//   under the package's plumbing owner.
//
// The collision the original could not handle is at the bottom (S5): two owners whose sections carry
// the SAME visible title. The original keyed one card list by the title's owner-blind `id`, so the
// second registration either replaced the first or printed the same heading twice.
//
// Host coupling, re-verified in `/home/sv-home/.pi/agent/git/github.com/Gentleman-Programming/gentle-shell`
// (the oracle's citations had drifted; these are the lines in the checkout):
// - the rail state hangs on the TERMINAL under `Symbol.for("gentle-pi.experimental-sidebar.state")`
//   (`lib/shell-sidebar.ts:6`), and `sidebarState(tui)` creates `{ active, parts }` (`:66-69`);
// - `state.parts` is written by `sidebarPart` (`:91`) and pruned by its `dispose` (`:96`);
// - the layout paints exactly `["todo", "jobs", "agents", "footer"]`, filtered by
//   `state.visibility?.todo !== false` (`lib/shell-sidebar-layout.ts:344`);
// - a card part is sliced by `cardGroups` into `[start, end)` groups (`:392-410`);
// - the layout memo re-renders a part only when its `digest` VALUE moves (`:115,350-358`);
// - a pointer event is mapped into the part's own frame — `x`, `y`, `width`, `height` (`:250-262`);
// - the repaint pair is `invalidateSidebar` (the terminal cache revision, `:105-107`) and
//   `host?.requestRender()` (`extensions/gentle-agents.ts:1173`).

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { HOST_SIDEBAR_CACHE, resetRepaintForTests, setRepaintHost } from "../../src/bridge/repaint.ts";
import { resetSectionPanelForTests } from "../../src/bridge/section-panel.ts";
import { resetSectionPointerForTests } from "../../src/bridge/section-pointer.ts";
import {
	SIDEBAR_RAIL_KEY,
	disableSidebarBackend,
	installSidebarBackend,
	resetSidebarStateForTests,
} from "../../src/bridge/sidebar.ts";
import {
	getSectionFailures,
	getSectionFrameWidth,
	installSectionRail,
	SECTION_RAIL_OWNER,
	resetSectionFailuresForTests,
} from "../../src/bridge/sidebar-render.ts";
import {
	getSectionCollapsed,
	installSectionVisibilityOverride,
	isSectionCollapsed,
	setSectionVisible,
} from "../../src/bridge/visibility.ts";
import { registerSection } from "../../src/contract/sections.ts";
import type { SectionInput } from "../../src/contract/types.ts";

// ---------------------------------------------------------------------------------------------
// The fake host: the state slot, the rail map, and the frame the layout paints
// ---------------------------------------------------------------------------------------------

/** The host's own state key: shared across copies (`lib/shell-sidebar.ts:6`). */
const SIDEBAR_STATE_KEY: symbol = Symbol.for("gentle-pi.experimental-sidebar.state");

/** The registry slot the contract keeps every registration on. */
const REGISTRY_KEY: symbol = Symbol.for("gentle-pi.shell-api/v2");

/** The rail keys the layout actually paints, in paint order (`shell-sidebar-layout.ts:344`). */
const RAIL_KEYS = ["todo", "jobs", "agents", "footer"] as const;

const DEFAULT_WIDTH = 40;
/** The native footer's own rows: `▾ FOOTER` plus two body rows. */
const NATIVE_ROWS = 3;

interface RailGroupLayout {
	groups: Array<{ start: number; end: number }>;
	loose?: number[];
}

interface Rail {
	render(width: number): string[];
	cardGroups?(width: number): RailGroupLayout | undefined;
	handleMouse?(event: unknown): unknown;
	digest?(): string | undefined;
}

interface FakeSidebarState {
	active: boolean;
	visibility?: { todo?: boolean };
	parts: Map<string, Rail>;
	hover?: { owner: object; clear: () => void };
}

type FakeTerminal = Record<string | symbol, unknown>;

const terminal: FakeTerminal = { columns: 160, rows: 40, isTTY: true };

const fakeTui = (): { terminal: FakeTerminal } => ({ terminal });

function fakeState(): FakeSidebarState {
	const existing = terminal[SIDEBAR_STATE_KEY];
	if (isFakeState(existing)) return existing;
	const created: FakeSidebarState = { active: true, parts: new Map() };
	terminal[SIDEBAR_STATE_KEY] = created;
	return created;
}

function isFakeState(value: unknown): value is FakeSidebarState {
	return typeof value === "object" && value !== null && (value as { parts?: unknown }).parts instanceof Map;
}

/** The host's own part, shaped the way `sidebarPart` publishes it (`lib/shell-sidebar.ts:91`). */
function nativeRail(title: string, body: readonly string[] = ["native row 1", "native row 2"]): Rail {
	const lines = [`▾ ${title}`, ...body];
	return {
		render: () => [...lines],
		cardGroups: () => ({ groups: [{ start: 0, end: lines.length }] }),
		digest: () => `${title.toLowerCase()}:native`,
	};
}

function registerNativeFooter(): Rail {
	const rail = nativeRail("FOOTER");
	fakeState().parts.set("footer", rail);
	return rail;
}

function registerNativeRail(key: string, rail: Rail): Rail {
	fakeState().parts.set(key, rail);
	return rail;
}

/** The cache revision the host's `invalidateSidebar` bumps (`lib/shell-sidebar-layout.ts:105-107`). */
function cacheRevision(): number {
	const slot = terminal[HOST_SIDEBAR_CACHE];
	return typeof slot === "object" && slot !== null && typeof (slot as { revision?: unknown }).revision === "number"
		? (slot as { revision: number }).revision
		: 0;
}

interface PaintedCard {
	title: string;
	body: string[];
}

/** Paint the rail the way the layout does: one card per `cardGroups` entry, unstyled. */
function paint(width: number): { rows: string[]; cards: PaintedCard[] } {
	const state = fakeState();
	const rows: string[] = [];
	const cards: PaintedCard[] = [];

	for (const key of RAIL_KEYS) {
		if (key === "todo" && state.visibility?.todo === false) continue;
		const rail = state.parts.get(key);
		if (rail === undefined) continue;
		const lines = [...(rail.render(width) ?? [])];
		while (lines.length > 0 && (lines[lines.length - 1] ?? "").trim() === "") lines.pop();
		if (lines.length === 0) continue;
		if (rows.length > 0) rows.push("");
		const layout = rail.cardGroups?.(width);
		const groups = layout?.groups ?? [{ start: 0, end: lines.length }];
		groups.forEach((group, index) => {
			if (index > 0) rows.push("");
			const header = splitHeader(lines[group.start] ?? "");
			const body = lines.slice(group.start + 1, group.end);
			cards.push({ title: header.title, body: [...body] });
			rows.push(...cardFrame(header, body, width));
		});
		for (const row of layout?.loose ?? []) {
			const line = lines[row] ?? "";
			if (line.trim() !== "") rows.push(line);
		}
	}

	return { rows, cards };
}

const renderSidebar = (width: number = DEFAULT_WIDTH): string[] => paint(width).rows;
const cardTitles = (width: number = DEFAULT_WIDTH): string[] => paint(width).cards.map((card) => card.title);
const cardBody = (title: string, width: number = DEFAULT_WIDTH): string[] =>
	paint(width).cards.find((card) => card.title === title)?.body ?? [];

const rail = (): Rail | undefined => fakeState().parts.get(SIDEBAR_RAIL_KEY);

function resetSidebar(): void {
	const existing = terminal[SIDEBAR_STATE_KEY];
	if (isFakeState(existing)) existing.parts.clear();
	delete terminal[SIDEBAR_STATE_KEY];
}

/** Split a part's header row into glyph, title and count, as `headerParts` does. */
function splitHeader(line: string): { glyph?: string; title: string; count?: string } {
	const plain = line.replace(/\u001b\[[0-9;]*m/gu, "");
	const glyphMatch = /^(\S+)\s+(.*)$/u.exec(plain.trimEnd());
	const glyph = glyphMatch?.[1];
	const rest = glyphMatch?.[2] ?? plain.trimEnd();
	const [title = "", ...tail] = rest.split(/\s{2,}/u);
	const count = tail.join(" ").trim();
	return {
		...(glyph === undefined ? {} : { glyph }),
		title: title.trim(),
		...(count === "" ? {} : { count }),
	};
}

/** One card: a title rule, a framed row per body line, and a closing rule, at a fixed width. */
function cardFrame(header: { glyph?: string; title: string; count?: string }, body: readonly string[], width: number): string[] {
	const head = `${header.glyph ?? "▾"} ${header.title}`;
	const hint = header.count === undefined ? "" : ` ${header.count} `;
	const showHint = hint !== "" && head.length + 5 + hint.length <= width;
	const hintWidth = showHint ? hint.length : 0;
	const fill = Math.max(0, width - head.length - hintWidth - 4);
	const inner = Math.max(0, width - 4);

	const top = `╭─${head} ${"─".repeat(fill)}${showHint ? hint : ""}╮`;
	const rows = body.map((row) => `│ ${row.slice(0, inner).padEnd(inner, " ")} │`);
	const bottom = `╰${"─".repeat(Math.max(0, width - 2))}╯`;
	return [top, ...rows, bottom];
}

// ---------------------------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------------------------

let configHome: string;
let previousConfigHome: string | undefined;
let renders = 0;

test.before(() => {
	configHome = mkdtempSync(join(tmpdir(), "gsb-sections-"));
	previousConfigHome = process.env.GENTLE_PI_CONFIG_HOME;
	process.env.GENTLE_PI_CONFIG_HOME = configHome;
});

test.after(() => {
	if (previousConfigHome === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
	else process.env.GENTLE_PI_CONFIG_HOME = previousConfigHome;
	rmSync(configHome, { recursive: true, force: true });
});

test.beforeEach(() => {
	// The visibility and collapse stores are real files: each test starts from nothing on disk.
	rmSync(join(configHome, "gentle-shell"), { recursive: true, force: true });
	delete (globalThis as unknown as Record<symbol, unknown>)[REGISTRY_KEY];
	resetSidebar();
	resetSidebarStateForTests();
	resetSectionFailuresForTests();
	resetSectionPanelForTests();
	resetSectionPointerForTests();
	resetRepaintForTests();
	disableSidebarBackend();
	// What the session entry installs: the contract asks this store for a section's visibility.
	installSectionVisibilityOverride();
	renders = 0;
});

const register = (owner: string, id: string, extra: Partial<SectionInput> = {}): void => {
	registerSection(owner, {
		id,
		title: id.toUpperCase(),
		lines: () => [`body ${id}`],
		...extra,
	});
};

/** Native host first, then the backend's interception and the section renderer. */
function arm(): void {
	const tui = {
		terminal,
		requestRender: () => {
			renders += 1;
		},
	};
	setRepaintHost(tui);
	registerNativeFooter();
	installSidebarBackend(() => fakeTui());
	installSectionRail();
}

const move = (y: number): unknown =>
	rail()?.handleMouse?.({ type: "move", button: "none", x: 4, y, width: DEFAULT_WIDTH, height: 40 });
const click = (y: number): unknown =>
	rail()?.handleMouse?.({ type: "click", button: "left", x: 4, y, width: DEFAULT_WIDTH, height: 40 });

const OWNER = "acme";

// ---------------------------------------------------------------------------------------------
// The framed output
// ---------------------------------------------------------------------------------------------

test("sections are framed after the native content, in the registered order", () => {
	// Registered out of order on purpose: the contract's render decides, not insertion order.
	register(OWNER, "weather", { title: "WEATHER", lines: () => ["18° clear"], order: 2 });
	register(OWNER, "music", { title: "MUSIC", meta: () => "1 playing", lines: () => ["track  one", "album  two"], order: 1 });
	arm();

	assert.deepEqual(cardTitles(), ["FOOTER", "MUSIC", "WEATHER"], "native first, then ordered sections");
	assert.deepEqual(cardBody("MUSIC"), ["track  one", "album  two"]);

	const heading = renderSidebar().find((row) => row.includes("MUSIC"));
	assert.ok(heading !== undefined);
	assert.ok(heading.includes("▾ MUSIC"), "the host's frame carries the section title");
	assert.ok(heading.includes("1 playing"), "meta() is drawn as the right-aligned count");
});

test("no body row is ever wider than the width the host passes", () => {
	register(OWNER, "wide", {
		title: "WIDE",
		meta: () => "a meta string that cannot possibly fit here",
		lines: () => ["a body row that is certainly much too long for a narrow rail"],
	});
	arm();

	const width = 24;
	const contribution = rail()?.render(width) ?? [];
	for (const row of contribution) {
		assert.ok(row.length <= width, `contribution row ${JSON.stringify(row)} exceeds ${width}`);
	}
	assert.ok(contribution.some((row) => row.endsWith("…")), "a clipped row is marked, not silently cut");
	for (const row of renderSidebar(width)) {
		// The host leaves one blank row between two sections; every drawn row must fit the width.
		if (row === "") continue;
		assert.equal(row.length, width, `framed row ${JSON.stringify(row)} does not fit ${width}`);
	}
	assert.ok(cardTitles(width).includes("WIDE"), "the heading survives a width the meta does not fit");

	const frame = getSectionFrameWidth();
	assert.equal(frame?.given, width, "the report names the width the host handed the part");
	assert.ok((frame?.widest ?? Number.POSITIVE_INFINITY) <= width, "and the widest row fits it");
});

test("hidden means not built: no card and no lines()/meta() call", () => {
	let linesCalls = 0;
	let metaCalls = 0;
	register(OWNER, "quiet", {
		title: "QUIET",
		meta: () => {
			metaCalls += 1;
			return "quiet";
		},
		lines: () => {
			linesCalls += 1;
			return ["never built"];
		},
	});
	arm();

	assert.deepEqual(cardTitles(), ["FOOTER", "QUIET"]);
	assert.equal(linesCalls, 1);
	assert.equal(metaCalls, 1);

	setSectionVisible(OWNER, "quiet", false);
	linesCalls = 0;
	metaCalls = 0;

	assert.deepEqual(cardTitles(), ["FOOTER"], "a hidden section is not drawn on the next frame");
	assert.equal(linesCalls, 0, "and its body is not built at all");
	assert.equal(metaCalls, 0, "not even its meta");
});

test("a throwing lines() drops that body only and is recorded with the section's identity", () => {
	register(OWNER, "broken", {
		title: "BROKEN",
		lines: () => {
			throw new Error("lines exploded");
		},
	});
	register(OWNER, "fine", { title: "FINE", lines: () => ["fine row"] });
	arm();

	assert.deepEqual(cardTitles(), ["FOOTER", "BROKEN", "FINE"], "both sections still have a heading");
	assert.deepEqual(cardBody("BROKEN"), [], "the broken body is dropped, not half-drawn");
	assert.deepEqual(cardBody("FINE"), ["fine row"], "the sibling section is untouched");
	assert.deepEqual(cardBody("FOOTER"), ["native row 1", "native row 2"]);

	const failure = getSectionFailures().find((entry) => entry.id === "broken");
	assert.ok(failure !== undefined, "the failure is on record for the diagnostics record");
	assert.equal(failure.owner, OWNER, "and it names the owner, so two ids can be told apart");
	assert.equal(failure.phase, "lines");
	assert.equal(failure.message, "lines exploded");
});

test("a throwing meta() costs the caption and keeps the body", () => {
	// The oracle dropped the body when `meta` threw. The v2 contract decides instead and isolates the
	// two (`src/contract/sections.ts`: "a `meta` that throws drops the caption, a `lines` that throws
	// drops the body"), so the renderer paints the body the contract rendered and reports the failure.
	register(OWNER, "badm", {
		title: "BADM",
		meta: () => {
			throw new Error("meta exploded");
		},
		lines: () => ["body that is still drawn"],
	});
	register(OWNER, "good", { title: "GOOD", lines: () => ["good row"] });
	arm();

	assert.deepEqual(cardTitles(), ["FOOTER", "BADM", "GOOD"]);
	assert.deepEqual(cardBody("BADM"), ["body that is still drawn"], "the body the contract rendered is drawn");

	const failure = getSectionFailures().find((entry) => entry.id === "badm");
	assert.equal(failure?.phase, "meta");
	assert.equal(failure?.message, "meta exploded");
});

test("a non-string line is a failure, never coerced", () => {
	register(OWNER, "bad", { title: "BAD", lines: () => ["fine", 42 as unknown as string] });
	arm();

	assert.deepEqual(cardTitles(), ["FOOTER", "BAD"]);
	assert.deepEqual(cardBody("BAD"), [], "one bad entry fails the whole body, never half of it");
	assert.equal(getSectionFailures().find((entry) => entry.id === "bad")?.phase, "lines");
});

test("a non-array lines() return is a failure, never coerced", () => {
	register(OWNER, "notarray", { title: "NOTARRAY", lines: () => "just a string" as unknown as string[] });
	arm();

	assert.deepEqual(cardBody("NOTARRAY"), []);
	assert.equal(getSectionFailures().find((entry) => entry.id === "notarray")?.phase, "lines");
});

test("a section registered after the first frame appears on the next one", () => {
	register(OWNER, "first", { title: "FIRST" });
	arm();
	assert.deepEqual(cardTitles(), ["FOOTER", "FIRST"]);

	register(OWNER, "later", { title: "LATER", order: 1 });

	assert.deepEqual(cardTitles(), ["FOOTER", "LATER", "FIRST"], "no reinstall, next frame");
});

test("a disposed section leaves no card and no group behind", () => {
	const dispose = registerSection(OWNER, { id: "gone", title: "GONE", lines: () => ["body gone"] });
	register(OWNER, "stays", { title: "STAYS" });
	arm();
	assert.deepEqual(cardTitles(), ["FOOTER", "GONE", "STAYS"]);

	dispose();

	assert.deepEqual(cardTitles(), ["FOOTER", "STAYS"]);
});

test("defaultVisible false starts hidden, and turning it on paints it", () => {
	register(OWNER, "off", { title: "OFF", defaultVisible: false });
	arm();

	assert.deepEqual(rail()?.render(DEFAULT_WIDTH), ["▾ FOOTER", "native row 1", "native row 2"]);
	assert.deepEqual(rail()?.cardGroups?.(DEFAULT_WIDTH), { groups: [{ start: 0, end: NATIVE_ROWS }] });
	assert.deepEqual(cardTitles(), ["FOOTER"]);

	setSectionVisible(OWNER, "off", true);
	assert.deepEqual(cardTitles(), ["FOOTER", "OFF"], "the stored choice wins over defaultVisible");
});

test("no visible section contributes nothing, leaving the host's own rows untouched", () => {
	register(OWNER, "off", { title: "OFF", defaultVisible: false });
	arm();

	assert.deepEqual(rail()?.render(DEFAULT_WIDTH), ["▾ FOOTER", "native row 1", "native row 2"]);
	assert.deepEqual(rail()?.cardGroups?.(DEFAULT_WIDTH), { groups: [{ start: 0, end: NATIVE_ROWS }] });
});

test("a non-positive width contributes nothing instead of returning a broken row", () => {
	register(OWNER, "any", { title: "ANY" });
	arm();

	assert.deepEqual(rail()?.render(0), ["▾ FOOTER", "native row 1", "native row 2"]);
});

// ---------------------------------------------------------------------------------------------
// The collision the original could not handle (S5)
// ---------------------------------------------------------------------------------------------

test("two owners whose sections carry the same title render as two distinct cards", () => {
	// The one name policy, resolved by the contract: the owner that sorts first keeps the plain
	// title, the other reads `<title> · <owner>`. Two identical headings would be the defect. The host
	// paints a heading uppercased, so the resolved name reads `MUSIC · ZETA` on the frame.
	register("acme", "music", { title: "MUSIC", lines: () => ["acme row"] });
	register("zeta", "music", { title: "MUSIC", lines: () => ["zeta row"] });
	arm();

	assert.deepEqual(cardTitles(), ["FOOTER", "MUSIC", "MUSIC · ZETA"]);
	assert.deepEqual(cardBody("MUSIC"), ["acme row"], "each card carries its own body");
	assert.deepEqual(cardBody("MUSIC · ZETA"), ["zeta row"]);

	// Visibility is keyed by the PAIR, so hiding one owner's section leaves the other's card alone.
	setSectionVisible("zeta", "music", false);
	assert.deepEqual(cardTitles(), ["FOOTER", "MUSIC"]);
	assert.deepEqual(cardBody("MUSIC"), ["acme row"]);
});

test("the same owner re-registering one id replaces its card in place", () => {
	const dispose = registerSection(OWNER, { id: "music", title: "MUSIC", lines: () => ["first body"] });
	arm();
	assert.deepEqual(cardBody("MUSIC"), ["first body"]);

	dispose();
	register(OWNER, "music", { title: "MUSIC", lines: () => ["second body"] });

	assert.deepEqual(cardTitles(), ["FOOTER", "MUSIC"], "one card, not two");
	assert.deepEqual(cardBody("MUSIC"), ["second body"]);
});

// ---------------------------------------------------------------------------------------------
// Placement: the contract's anchor, resolved onto the part the rail really paints
// ---------------------------------------------------------------------------------------------

test('"start" draws the card above the native rows', () => {
	register(OWNER, "first", { title: "FIRST", placement: "start" });
	arm();

	assert.deepEqual(cardTitles(), ["FIRST", "FOOTER"], "the card sits before the host's own part");
	assert.deepEqual(cardBody("FIRST"), ["body first"]);
});

test('an anchor on a part the host does not paint falls forward to the next painted one', () => {
	// AGENTS is not registered, so the footer is the only painted part after it: the card lands in
	// that part's own frame instead of disappearing.
	register(OWNER, "odd", { title: "ODD", placement: { after: "agents" } });
	arm();

	assert.deepEqual(cardTitles(), ["ODD", "FOOTER"], "before the part it fell forward onto");
});

test("an anchor on another SECTION draws right after that section's card", () => {
	register("acme", "base", { title: "BASE", lines: () => ["base row"] });
	register("zeta", "follower", { title: "FOLLOWER", placement: { after: { owner: "acme", id: "base" } } });
	arm();

	assert.deepEqual(cardTitles(), ["FOOTER", "BASE", "FOLLOWER"]);
	assert.deepEqual(cardBody("FOLLOWER"), ["body follower"]);
});

// ---------------------------------------------------------------------------------------------
// Interaction: only our own rows answer, and the host's own dispatch still runs
// ---------------------------------------------------------------------------------------------

test("one click calls exactly one onClick, and only on the row that has one", () => {
	const calls: string[] = [];
	register(OWNER, "music", {
		title: "MUSIC",
		lines: () => [
			{ label: "play", onClick: () => calls.push("play") },
			{ label: "inert" },
		],
	});
	arm();
	renderSidebar();

	assert.deepEqual(click(NATIVE_ROWS + 1), { handled: true, render: true });
	assert.deepEqual(calls, ["play"], "one click, one call");

	renderSidebar();
	assert.deepEqual(click(NATIVE_ROWS + 1), { handled: true, render: true });
	assert.deepEqual(calls, ["play", "play"], "and one more click, one more call");

	assert.equal(click(NATIVE_ROWS + 2), undefined, "an inert row declines the click");
	assert.deepEqual(calls, ["play", "play"], "and calls nothing");
});

test("the header click collapses the section, and a collapsed section paints its header alone", () => {
	let metaCalls = 0;
	register(OWNER, "music", {
		title: "MUSIC",
		meta: () => {
			metaCalls += 1;
			return "1 playing";
		},
		lines: () => ["track  Blue in Green"],
	});
	arm();
	renderSidebar();

	assert.deepEqual(click(NATIVE_ROWS), { handled: true, render: true }, "the header is the control");
	assert.ok(isSectionCollapsed(getSectionCollapsed(), { owner: OWNER, id: "music" }), "the click folded it");
	const stored = JSON.parse(
		readFileSync(join(configHome, "gentle-shell", "gentle-shell-bridge.json"), "utf8"),
	) as { values: { collapsed?: Record<string, boolean> } };
	assert.equal(
		stored.values.collapsed?.[JSON.stringify([OWNER, "music"])],
		true,
		"and the state is stored under the pair, not the bare id",
	);

	metaCalls = 0;
	const rows = (rail()?.render(DEFAULT_WIDTH) ?? []).slice(NATIVE_ROWS);
	assert.equal(rows.length, 1, "a collapsed section is its header alone");
	assert.equal(metaCalls, 1, "the header's count is still read, because the header is drawn");

	click(NATIVE_ROWS);
	assert.equal(isSectionCollapsed(getSectionCollapsed(), { owner: OWNER, id: "music" }), false);
	assert.deepEqual(cardBody("MUSIC"), ["track  Blue in Green"], "expanding paints the body again");
});

test("the collapse repaints in the same frame, through the host's own two steps", () => {
	register(OWNER, "music", { title: "MUSIC" });
	arm();
	renderSidebar();
	const before = cacheRevision();
	renders = 0;

	click(NATIVE_ROWS);

	assert.equal(renders, 1, "exactly one frame is asked for");
	assert.equal(cacheRevision(), before + 1, "and the terminal's sidebar revision moved");
});

test("the collapsed state survives a reload: it is bridge store state, like visibility", () => {
	register(OWNER, "music", { title: "MUSIC" });
	arm();
	renderSidebar();
	click(NATIVE_ROWS);

	// A reload loses every in-memory frame but not the store.
	resetSectionFailuresForTests();
	resetSectionPointerForTests();

	assert.equal((rail()?.render(DEFAULT_WIDTH) ?? []).slice(NATIVE_ROWS).length, 1, "the card is still folded");
	assert.equal(isSectionCollapsed(getSectionCollapsed(), { owner: OWNER, id: "music" }), true);
});

test("the hover claim is the host's own pointer slot, and the host can take it back", () => {
	register(OWNER, "music", { title: "MUSIC", lines: () => [{ label: "play", onClick: () => {} }] });
	arm();
	renderSidebar();

	move(NATIVE_ROWS + 1);
	const hover = fakeState().hover;
	assert.ok(hover !== undefined, "the shared pointer slot carries our claim");
	assert.equal(typeof hover.clear, "function");

	// What the host's own dispatch does when the pointer leaves the rail
	// (`lib/shell-sidebar-layout.ts:280`): `setSidebarHover(tui)` with no owner.
	renders = 0;
	delete fakeState().hover;
	hover.clear();

	assert.equal(renders, 1, "the clear repaints once");
	assert.equal(fakeState().hover, undefined, "and the claim is not put back");
});

test("a pointer event for a row we did not draw is declined, never guessed", () => {
	const calls: string[] = [];
	register(OWNER, "music", { title: "MUSIC", lines: () => [{ label: "play", onClick: () => calls.push("play") }] });
	arm();
	renderSidebar();

	assert.equal(click(1), undefined, "a native row is not ours");
	assert.equal(click(NATIVE_ROWS + 9), undefined, "a row past the contribution is not ours");
	assert.equal(
		rail()?.handleMouse?.({ type: "click", button: "left", x: 4, y: NATIVE_ROWS + 1 }),
		undefined,
		"without a frame width the offset cannot be mapped",
	);
	assert.deepEqual(calls, []);
});

test("a throwing onClick is recorded, not thrown into the host's dispatch", () => {
	register(OWNER, "music", {
		title: "MUSIC",
		lines: () => [
			{
				label: "boom",
				onClick: () => {
					throw new Error("onClick exploded");
				},
			},
		],
	});
	arm();
	renderSidebar();

	assert.deepEqual(click(NATIVE_ROWS + 1), { handled: true, render: true });
	const failure = getSectionFailures().find((entry) => entry.id === "music");
	assert.equal(failure?.phase, "onClick");
	assert.equal(failure?.message, "onClick exploded");
});

test("a meta that moves is drawn on the next frame without re-registering, and moves the digest", () => {
	let meta = "default";
	register(OWNER, "music", {
		title: "MUSIC",
		meta: () => meta,
		lines: () => [`rendering  ${meta}`],
	});
	arm();
	renderSidebar();

	const before = rail()?.digest?.();
	assert.equal(typeof before, "string");
	assert.ok(renderSidebar().some((row) => row.includes("default")), "the header carries the count");

	meta = "tool";

	assert.notEqual(rail()?.digest?.(), before, "the digest notices the change, so the host re-renders");
	const after = renderSidebar();
	assert.ok(after.some((row) => row.includes("tool")), "and the field is live, with no re-registration");
	assert.ok(after.some((row) => row.includes("rendering  tool")), "a plain row is rebuilt from the same call");
});

test("the contributor registers under the package's plumbing owner", () => {
	assert.equal(SECTION_RAIL_OWNER, "gentle-shell-api");
});
