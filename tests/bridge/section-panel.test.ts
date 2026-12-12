// The section's row model and its drawing: a section body is not bare text any more.
//
// Ported from `odd-worktree/tests/shell-api/section-panel.test.ts` (12e9b9a) and adapted to the v2
// contract. Two claims are proven here, and they are different claims:
//
// 1. **A plain string row is byte-identical.** The bytes the plugin wrote are the bytes the rail
//    frames — no padding, no indent, no ANSI — so no existing plugin changes appearance (S2).
// 2. **The fallback drawing is the host's drawing.** `renderPanelHeader` / `renderPanelRow` /
//    `paintHoverable` / `clipPanelText` / `fitPanelLine` live in gentle-shell's `lib/shell-panel.ts`
//    and `lib/shell-hover.ts`, which this package cannot import (Pi loads each extension in its own
//    jiti module graph). The reference implementations at the bottom of this file are transcribed
//    from those sources, and every case below compares our output to theirs byte for byte — that is
//    what "byte-identical fallback" means, and it is a stronger claim than "looks similar".
//
// What v2 changed, and why these assertions moved:
// - a section is `(owner, id)`, so every registration, visibility write and rail frame names both
//   halves of the identity (S4);
// - the contract VALIDATES a body at render time (`src/contract/sections.ts`), so a bad row reaches
//   this drawing as an empty body plus a recorded failure instead of being re-checked here. The two
//   rejection cases below assert that painted effect, not a local validator;
// - the shared visibility store answers the contract through its seam
//   (`installSectionVisibilityOverride`), which the session entry installs and these tests install
//   the same way.
//
// Host coupling, re-verified in `/home/sv-home/.pi/agent/git/github.com/Gentleman-Programming/gentle-shell`
// (the oracle's citations had drifted):
// - `renderPanelHeader` — `lib/shell-panel.ts:68-76`; `renderPanelRow` — `:78-80`;
//   `fitPanelLine` — `:59-66`; `clipPanelText` — `:45-57`; `PANEL_ROW_INDENT` — `:25`;
// - the one hover role and its painter — `lib/shell-hover.ts:33,36-39`;
// - the rail's own row composition, `lib/agents-widget.ts:95` (`META_ROLE = "dim"`, used at `:410`)
//   — the oracle painted a row's right column `muted`, which the host no longer does;
// - the theme Pi hands the widget factory, and its `name` — `extensions/gentle-shell.ts:492`
//   (`ctx.ui.theme.name`), the theme the factory's second argument is;
// - a panel part's rows are painted whole and a card part's are sliced by `cardGroups`
//   (`lib/shell-sidebar-layout.ts:392-410`);
// - the layout maps a pointer event into the part's own frame before the part sees it
//   (`lib/shell-sidebar-layout.ts:250-262`).

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { installSectionVisibilityOverride, setSectionCollapsed, getSectionCollapsed, isSectionCollapsed } from "../../src/bridge/visibility.ts";
import {
	hostColumns,
	getPanelReport,
	notePanelCandidate,
	resetSectionPanelForTests,
	setSectionTheme,
} from "../../src/bridge/section-panel.ts";
import {
	SIDEBAR_RAIL_KEY,
	disableSidebarBackend,
	installSidebarBackend,
	resetSidebarStateForTests,
} from "../../src/bridge/sidebar.ts";
import {
	MAX_SECTION_BODY_ROWS,
	getSectionFailures,
	installSectionRail,
	resetSectionFailuresForTests,
} from "../../src/bridge/sidebar-render.ts";
import { resetRepaintForTests, setRepaintHost } from "../../src/bridge/repaint.ts";
import { registerSection } from "../../src/contract/sections.ts";
import type { SectionContext, SectionInput, SectionLine, SectionRow } from "../../src/contract/types.ts";

// ---------------------------------------------------------------------------------------------
// The fake host: the rail map, one native part, and the frame the layout paints
// ---------------------------------------------------------------------------------------------

/** The host's own state key: shared across copies (`lib/shell-sidebar.ts:6`). */
const SIDEBAR_STATE_KEY: symbol = Symbol.for("gentle-pi.experimental-sidebar.state");

/** The registry slot the contract keeps every registration on. */
const REGISTRY_KEY: symbol = Symbol.for("gentle-pi.shell-api/v2");

const RAIL_KEYS = ["todo", "jobs", "agents", "footer"] as const;
const DEFAULT_WIDTH = 40;
/** The native footer's own rows: `▾ FOOTER` plus two body rows. */
const NATIVE_ROWS = 3;

interface Rail {
	render(width: number): string[];
	cardGroups?(width: number): { groups: Array<{ start: number; end: number }>; loose?: number[] } | undefined;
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

/** The host's `footer` part, shaped as `sidebarPart` publishes it (`lib/shell-sidebar.ts:91`). */
function registerNativeFooter(): Rail {
	const lines = ["▾ FOOTER", "native row 1", "native row 2"];
	const rail: Rail = {
		render: () => [...lines],
		cardGroups: () => ({ groups: [{ start: 0, end: lines.length }] }),
		digest: () => "footer:native",
	};
	fakeState().parts.set("footer", rail);
	return rail;
}

const rail = (): Rail | undefined => fakeState().parts.get(SIDEBAR_RAIL_KEY);

/** The rows this contributor drew for one frame, the host's own rows excluded. */
const contributed = (width: number = DEFAULT_WIDTH): string[] =>
	(rail()?.render(width) ?? []).slice(NATIVE_ROWS);

function resetSidebar(): void {
	const existing = terminal[SIDEBAR_STATE_KEY];
	if (isFakeState(existing)) existing.parts.clear();
	delete terminal[SIDEBAR_STATE_KEY];
}

let configHome: string;
let previousConfigHome: string | undefined;
let renders = 0;

test.before(() => {
	configHome = mkdtempSync(join(tmpdir(), "gsb-panel-"));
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
	delete (globalThis as unknown as Record<symbol, unknown>)[REGISTRY_KEY];
	resetSidebar();
	resetSidebarStateForTests();
	resetSectionFailuresForTests();
	resetSectionPanelForTests();
	resetRepaintForTests();
	disableSidebarBackend();
	installSectionVisibilityOverride();
	renders = 0;
});

/** One section, registered by its identity: `(owner, id)` is the key, a title is only text. */
const OWNER = "acme";

const register = (id: string, extra: Partial<SectionInput> = {}, owner = OWNER): void => {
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
	rail()?.handleMouse?.({ type: "move", button: "none", x: 4, y, width: DEFAULT_WIDTH, height: 20 });
const click = (y: number): unknown =>
	rail()?.handleMouse?.({ type: "click", button: "left", x: 4, y, width: DEFAULT_WIDTH, height: 20 });

// ---------------------------------------------------------------------------------------------
// A plain row is the author's bytes; a structured row is the host's drawing
// ---------------------------------------------------------------------------------------------

test("a plain string row reaches the rail byte for byte, even with a theme in force", () => {
	const theme = fakeTheme();
	setSectionTheme(theme);
	const written = "track  Blue in Green";
	register("music", { title: "MUSIC", lines: () => [written] });
	arm();

	assert.deepEqual(contributed(), [referenceHeader(theme, DEFAULT_WIDTH, { title: "MUSIC", open: true }), written]);
	assert.ok(!contributed()[1]?.includes("\u001b"), "a string row carries no styling the plugin did not write");
});

test("a structured row renders glyph, label and meta in the host's roles", () => {
	const theme = fakeTheme();
	setSectionTheme(theme);
	const row: SectionRow = { glyph: "♪", label: "Blue in Green", meta: "5:37", tone: "accent" };
	register("music", { title: "MUSIC", lines: () => [row] });
	arm();

	const [header, body] = contributed();
	assert.deepEqual(theme.calls, [
		["muted", "▾"],
		// The host paints the uppercased title through `theme.bold` first (`lib/shell-panel.ts:71`),
		// then the role.
		["text", "\u001b[1mMUSIC\u001b[22m"],
		["accent", "♪"],
		["accent", "Blue in Green"],
		// `lib/agents-widget.ts:95,410`: the right column is the dimmer role, not `muted`.
		["dim", "5:37"],
	]);
	assert.equal(
		body,
		referenceRow(
			DEFAULT_WIDTH,
			`${theme.fg("accent", "♪")} ${theme.fg("accent", "Blue in Green")}`,
			theme.fg("dim", "5:37"),
		),
	);
	assert.equal(header, referenceHeader(theme, DEFAULT_WIDTH, { title: "MUSIC", open: true }));

	const plain = stripSgr(body ?? "");
	assert.ok(plain.startsWith("  ♪ Blue in Green"), `row is indented: ${JSON.stringify(plain)}`);
	assert.ok(plain.endsWith("5:37"), `meta is right-aligned: ${JSON.stringify(plain)}`);
	assert.equal(hostColumns(plain), DEFAULT_WIDTH, "the host's fitPanelLine pads the row to the width");
	assert.notEqual(
		roleOf(body ?? "", "5:37"),
		roleOf(body ?? "", "Blue in Green"),
		"the meta is painted in a different role than the label",
	);
});

test("a host that publishes its own builders is used, and reported as the source", () => {
	setSectionTheme(fakeTheme());
	register("music");
	// The rail part is one of the objects this package is handed, so a host that HAS
	// `lib/shell-panel.ts` in its own module graph reaches this drawing through the same seam the
	// session entry offers every object it is given.
	const railPart = registerNativeFooter() as unknown as Record<string, unknown>;
	railPart.renderPanelHeader = (_theme: unknown, _width: number, header: { title: string }) =>
		`HOST HEADER ${header.title.toUpperCase()}`;
	railPart.renderPanelRow = (_width: number, left: string) => `HOST ROW ${left}`;
	notePanelCandidate("the rail part", railPart);
	installSidebarBackend(() => fakeTui());
	installSectionRail();

	assert.deepEqual(contributed(), [
		"HOST HEADER MUSIC",
		// A plain string row stays the bytes the author wrote, even when the host draws structured rows.
		"body music",
	]);
	const report = getPanelReport();
	assert.equal(report.source, "host", "the report names the drawing that was used");
	assert.deepEqual(report.missing, [], "and nothing is reported missing");
});

test("the fallback drawing equals the host's builders in every case we can compare", () => {
	const theme = fakeTheme();
	setSectionTheme(theme);
	register("wide", {
		title: "Wide Section",
		meta: () => "2/6",
		lines: () => [
			{ glyph: "▸", label: "a plain row", meta: "1" },
			{ label: "no glyph, no meta" },
			{ glyph: "✗", label: "failed", meta: "3", tone: "error" },
			{ label: "a row whose text is long enough that the host has to clip it", meta: "99" },
		],
	});
	arm();

	const width = DEFAULT_WIDTH;
	const rows = contributed(width);
	assert.equal(rows[0], referenceHeader(theme, width, { title: "Wide Section", count: "2/6", open: true }));
	const cases: Array<[SectionRow, string]> = [
		[
			{ glyph: "▸", label: "a plain row", meta: "1" },
			referenceRow(width, `${theme.fg("muted", "▸")} ${theme.fg("text", "a plain row")}`, theme.fg("dim", "1")),
		],
		[{ label: "no glyph, no meta" }, referenceRow(width, theme.fg("text", "no glyph, no meta"))],
		[
			{ glyph: "✗", label: "failed", meta: "3", tone: "error" },
			referenceRow(width, `${theme.fg("error", "✗")} ${theme.fg("error", "failed")}`, theme.fg("dim", "3")),
		],
		[
			{ label: "a row whose text is long enough that the host has to clip it", meta: "99" },
			referenceRow(
				width,
				theme.fg("text", "a row whose text is long enough that the host has to clip it"),
				theme.fg("dim", "99"),
			),
		],
	];
	cases.forEach(([row, expected], index) => {
		assert.equal(rows[index + 1], expected, `row ${JSON.stringify(row.label)} matches the host's renderPanelRow`);
	});
	assert.ok(stripSgr(rows[4] ?? "").includes("…"), "a row that cannot fit is clipped with the host's ellipsis");
	for (const row of rows) {
		assert.ok(hostColumns(row) <= width, `contributed row ${JSON.stringify(row)} exceeds ${width}`);
	}
});

test("a hovered row paints with the host's hover role, and only for a row that acts", () => {
	const theme = fakeTheme();
	setSectionTheme(theme);
	const calls: string[] = [];
	register("music", {
		title: "MUSIC",
		lines: () => [
			{ label: "play", meta: "enter", onClick: () => calls.push("play") },
			{ label: "inert" },
		],
	});
	arm();
	contributed(DEFAULT_WIDTH);
	theme.calls.length = 0;

	assert.deepEqual(move(NATIVE_ROWS + 1), { handled: true, render: true }, "the clickable row answers a hover");
	contributed(DEFAULT_WIDTH);

	const hovered = contributed(DEFAULT_WIDTH)[1] ?? "";
	assert.equal(roleOf(hovered, "play"), "warning", "the label takes the host's hover role");
	assert.equal(
		hovered,
		referenceRow(
			DEFAULT_WIDTH,
			paintHoverable(theme, "play", true, "text"),
			paintHoverable(theme, "enter", true, "dim"),
		),
		"and it is drawn exactly as the host draws a hovered panel row",
	);
	assert.deepEqual(calls, [], "hovering never runs the row's work");

	assert.deepEqual(move(NATIVE_ROWS + 1), { handled: true }, "the same row again is not a new hover");
	assert.deepEqual(
		move(NATIVE_ROWS + 2),
		{ handled: true, render: true },
		"an inert row takes no hover of its own, so moving onto it clears the one in force",
	);
	contributed(DEFAULT_WIDTH);
	assert.ok(!(contributed(DEFAULT_WIDTH)[2] ?? "").includes("\u001b[33m"), "so it never highlights");
});

// ---------------------------------------------------------------------------------------------
// What the contract refuses reaches the drawing as an empty body plus a recorded failure
// ---------------------------------------------------------------------------------------------

test("a row whose tone is not one of the host's roles is rejected, never coerced", () => {
	register("bad", { title: "BAD", lines: () => [{ label: "row", tone: "hotpink" } as unknown as SectionRow] });
	arm();

	assert.deepEqual(contributed(), [referenceHeader(undefined, DEFAULT_WIDTH, { title: "BAD", open: true })]);
	const failure = getSectionFailures().find((entry) => entry.id === "bad");
	assert.equal(failure?.phase, "lines");
	assert.match(failure?.message ?? "", /tone/u);
});

test("a row with no usable label is rejected, never coerced", () => {
	register("nob", { title: "NOB", lines: () => [{ meta: "x" } as unknown as SectionRow] });
	arm();

	assert.equal(contributed().length, 1, "the heading is drawn and the body is not");
	assert.match(getSectionFailures().find((entry) => entry.id === "nob")?.message ?? "", /label/u);
});

// ---------------------------------------------------------------------------------------------
// Collapse: the header is the control, and the state is the bridge's own store
// ---------------------------------------------------------------------------------------------

test("a collapsed section still gets its header, from the section's own caret", () => {
	const theme = fakeTheme();
	setSectionTheme(theme);
	register("music", { title: "MUSIC" });
	arm();

	contributed(DEFAULT_WIDTH);
	assert.deepEqual(click(NATIVE_ROWS), { handled: true, render: true }, "the header is the control");

	const rows = contributed(DEFAULT_WIDTH);
	assert.equal(rows.length, 1, "a collapsed section is its header alone");
	assert.equal(rows[0], referenceHeader(theme, DEFAULT_WIDTH, { title: "MUSIC", open: false }));
	assert.ok(stripSgr(rows[0] ?? "").startsWith("▸ MUSIC"), "the caret says it is collapsed");
	assert.equal(renders, 1, "and exactly one frame was asked for");

	click(NATIVE_ROWS);
	assert.deepEqual(contributed(DEFAULT_WIDTH).length, 2, "expanding draws the body again");
});

test("a collapse is per (owner, id): another owner's collapse does not fold this section", () => {
	register("music", { title: "MUSIC" });
	setSectionCollapsed("zeta", "music", true);

	assert.equal(isSectionCollapsed(getSectionCollapsed(), { owner: OWNER, id: "music" }), false);
	arm();
	assert.equal(contributed().length, 2, "unchanged: the stored flag belongs to another owner");
});

// ---------------------------------------------------------------------------------------------
// The context a section is read with
// ---------------------------------------------------------------------------------------------

test("lines() and meta() are handed the theme's NAME and the rail width, never the theme object", () => {
	setSectionTheme(fakeTheme());
	const seen: SectionContext[] = [];
	register("music", {
		title: "MUSIC",
		lines: (ctx: SectionContext) => {
			seen.push(ctx);
			return ["one row"] as readonly SectionLine[];
		},
		meta: (ctx: SectionContext) => {
			seen.push(ctx);
			return undefined;
		},
	});
	arm();

	contributed(DEFAULT_WIDTH);
	assert.ok(seen.length > 0, "the body and the caption were read");
	for (const ctx of seen) {
		assert.equal(ctx.theme, "fake-theme", "the theme's name, not the host's theme object");
		assert.equal(ctx.width, DEFAULT_WIDTH, "the room the part was handed");
	}
});

test("a structured row is capped and elided like a plain one", () => {
	const rows: SectionRow[] = Array.from({ length: MAX_SECTION_BODY_ROWS + 4 }, (_, index) => ({
		label: `row ${index + 1}`,
		meta: `${index}`,
	}));
	register("many", { title: "MANY", lines: () => rows });
	arm();

	const body = contributed();
	assert.equal(body.length - 1, MAX_SECTION_BODY_ROWS, "the cap counts rows, not characters");
	assert.equal(body.at(-1), `… +${rows.length - (MAX_SECTION_BODY_ROWS - 1)} more`);
});

test("a body longer than the cap is elided, and the cap is the contract", () => {
	const rows = Array.from({ length: MAX_SECTION_BODY_ROWS + 4 }, (_, index) => `row ${index + 1}`);
	register("many", { title: "MANY", lines: () => rows });
	arm();

	const body = contributed();
	assert.equal(body.length - 1, MAX_SECTION_BODY_ROWS, "the cap is the contract, not a suggestion");
	assert.equal(body.at(-1), `… +${rows.length - (MAX_SECTION_BODY_ROWS - 1)} more`);
});

// ---------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------

const ROLE_SGR: Record<string, number> = {
	text: 37,
	muted: 90,
	dim: 2,
	accent: 95,
	success: 32,
	error: 31,
	warning: 33,
};

interface FakeTheme {
	calls: Array<[string, string]>;
	name: string;
	fg(role: string, text: string): string;
	bold(text: string): string;
}

function fakeTheme(): FakeTheme {
	const calls: Array<[string, string]> = [];
	return {
		name: "fake-theme",
		calls,
		fg(role, text) {
			calls.push([role, text]);
			return `\u001b[${ROLE_SGR[role] ?? 0}m${text}\u001b[39m`;
		},
		bold(text) {
			return `\u001b[1m${text}\u001b[22m`;
		},
	};
}

/** The role a piece of text was painted in, read back out of the rendered bytes. */
function roleOf(row: string, text: string): string {
	const pattern = new RegExp(`\\u001b\\[(\\d+)m${text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`, "u");
	const match = pattern.exec(row);
	assert.ok(match !== null, `${JSON.stringify(text)} is painted in ${JSON.stringify(row)}`);
	const code = Number(match[1]);
	const role = Object.keys(ROLE_SGR).find((name) => ROLE_SGR[name] === code);
	assert.ok(role !== undefined, `code ${code} maps to a role`);
	return role;
}

function stripSgr(text: string): string {
	return text.replace(/\u001b\[[0-9;]*m/gu, "");
}

/** Visible columns of a plain-or-ANSI row, code point by code point (ASCII in these cases). */
function plainWidth(text: string): number {
	return [...stripSgr(text)].length;
}

// The reference implementations below are transcribed from gentle-shell, read-only:
// `lib/shell-panel.ts:45-80` (`clipPanelText`, `fitPanelLine`, `renderPanelHeader`,
// `renderPanelRow`) and `lib/shell-hover.ts:33-39` (`HOVER_ROLE`, `paintHoverable`). They are
// verbatim apart from the width function, which is pi-tui's `visibleWidth` in the host and a
// code-point count here — identical for the ASCII rows these cases use.

function referenceClip(text: string, width: number): string {
	if (width <= 0) return "";
	if (plainWidth(text) <= width) return text;
	let clipped = "";
	for (const unit of text.match(/\u001b\[[0-9;]*m|[\s\S]/gu) ?? []) {
		if (unit.startsWith("\u001b[")) {
			clipped += unit;
			continue;
		}
		if (plainWidth(clipped + unit) > width - 1) break;
		clipped += unit;
	}
	return `${clipped}…`;
}

function referenceFit(left: string, right: string, width: number): string {
	const target = Math.max(0, Math.floor(width));
	const rightWidth = plainWidth(right);
	const shownRight = rightWidth + 1 <= target ? right : "";
	const room = target - plainWidth(shownRight) - (shownRight ? 1 : 0);
	const shownLeft = referenceClip(left, room);
	return `${shownLeft}${" ".repeat(Math.max(0, target - plainWidth(shownLeft) - plainWidth(shownRight)))}${shownRight}`;
}

function paintHoverable(theme: FakeTheme | undefined, text: string, hovered: boolean, idleRole?: string): string {
	if (theme === undefined) return text;
	if (hovered) return theme.fg("warning", text);
	return idleRole === undefined ? text : theme.fg(idleRole, text);
}

function referenceHeader(
	theme: FakeTheme | undefined,
	width: number,
	header: { title: string; count?: string; open: boolean; hovered?: boolean },
): string {
	const glyph = paintHoverable(theme, header.open ? "▾" : "▸", header.hovered ?? false, "muted");
	const name = header.title.toUpperCase();
	const title = theme === undefined ? name : theme.fg(header.hovered === true ? "warning" : "text", theme.bold(name));
	const count = header.count === undefined || theme === undefined ? "" : theme.fg("muted", header.count);
	return referenceFit(`${glyph} ${title}`, count, width);
}

function referenceRow(width: number, left: string, right = ""): string {
	return referenceFit(`${" ".repeat(2)}${left}`, right, width);
}

test("the reference drawing is itself usable: the fixtures above are the host's shape", () => {
	// A cheap guard on the transcription: if a fixture stops looking like `▾ NAME … count`, the
	// comparisons above would compare two wrong things and still pass.
	const theme = fakeTheme();
	const row = referenceHeader(theme, 20, { title: "music", count: "2", open: true });
	assert.equal(hostColumns(row), 20);
	assert.ok(stripSgr(row).startsWith("▾ MUSIC"));
	assert.ok(stripSgr(row).endsWith("2"));
	assert.equal(hostColumns("\u001b[31mred\u001b[39m\tx"), 7, "SGR is zero columns and a TAB is three");
});
