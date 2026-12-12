// The rail backend: the interception that lets a contributed section reach Gentle Shell's fullscreen
// rail, without the host knowing this package exists.
//
// Ported from `odd-worktree/tests/shell-api/sidebar-backend.test.ts` (12e9b9a), which asserted the
// behaviour against a fake host shaped like `lib/shell-sidebar.ts` + `lib/shell-sidebar-layout.ts`.
// The fake is inlined here because the shared `fake-sidebar.ts` of that suite has not been ported yet;
// the parts the rail backend touches are the state slot, the rail map, and the card frame the layout
// paints from `cardGroups`.
//
// Host coupling, re-verified in `/home/sv-home/.pi/agent/git/github.com/Gentleman-Programming/gentle-shell`:
// - the state hangs on the TERMINAL under `Symbol.for("gentle-pi.experimental-sidebar.state")`
//   (`lib/shell-sidebar.ts:6`), and `sidebarState(tui)` creates it with an empty `parts` map
//   (`lib/shell-sidebar.ts:66-69`);
// - `state.parts` is a `Map<string, SidebarRail>` (`lib/shell-sidebar.ts:32`), written by
//   `sidebarPart` (`:91`) and pruned by the part's own `dispose` (`:96`);
// - the layout paints exactly `["todo", "jobs", "agents", "footer"]`, filtered by
//   `state.visibility?.todo !== false` (`lib/shell-sidebar-layout.ts:344`), so a new key never renders;
// - the layout memo re-renders a part only when its `digest` VALUE moves
//   (`lib/shell-sidebar-layout.ts:117,355`);
// - a hit is mapped into the part's own frame before the part's `handleMouse` sees it
//   (`lib/shell-sidebar-layout.ts:256-262`);
// - the host registers its parts itself: `footer` (`extensions/gentle-shell.ts:2879`), `jobs`
//   (`:2947`), `todo` (`extensions/gentle-todo.ts:292`), `agents`
//   (`extensions/gentle-agents.ts:2575`).
//
// The collision case the original did not handle is at the bottom: two owners contributing to the SAME
// part with the SAME visible section title. The original kept ONE contributor slot, so the second
// caller silently replaced the first.

import assert from "node:assert/strict";
import test from "node:test";

import {
	SIDEBAR_RAIL_KEY,
	disableSidebarBackend,
	getSidebarDiagnostics,
	installSidebarBackend,
	noteSidebarUnavailable,
	observedPaintedParts,
	resetSidebarStateForTests,
	setRailContributor,
} from "../../src/bridge/sidebar.ts";
import { registerSection, renderSections } from "../../src/contract/sections.ts";

/** The contract's registry slot, so one test's sections cannot leak into the next. */
const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

// ---------------------------------------------------------------------------------------------
// The fake host: only the seams this backend touches
// ---------------------------------------------------------------------------------------------

/** The host's own state key: shared across copies, and the seam this backend intercepts. */
const SIDEBAR_STATE_KEY: symbol = Symbol.for("gentle-pi.experimental-sidebar.state");

/** The rail keys the layout actually paints, in paint order (`shell-sidebar-layout.ts:344`). */
const RAIL_KEYS = ["todo", "jobs", "agents", "footer"] as const;

const DEFAULT_WIDTH = 40;

interface RailGroupLayout {
	groups: Array<{ start: number; end: number }>;
	loose?: number[];
}

/** A rail slot (`SidebarRail`, `lib/shell-sidebar.ts:36-65`), narrowed to what a reader touches. */
interface Rail {
	render(width: number): string[];
	handleMouse?(event: unknown): unknown;
	cardGroups?(width: number): RailGroupLayout | undefined;
	digest?(): string | undefined;
	surface?: "panel";
	summary?(): unknown;
	open?(): void;
	alert?(width: number): string[];
	spend?(): { runs: number; tokens: number; cost: number } | undefined;
	invalidate?(): void;
	dispose?(): void;
}

interface FakeSidebarState {
	active: boolean;
	visibility?: { todo?: boolean };
	parts: Map<string, Rail>;
}

type FakeTerminal = Record<string | symbol, unknown>;

const terminal: FakeTerminal = { columns: 160, rows: 40, isTTY: true };

function fakeTerminal(): FakeTerminal {
	return terminal;
}

function fakeTui(): { terminal: FakeTerminal } {
	return { terminal };
}

/** The host's rail state, created on first access exactly as `sidebarState` does (`??=`). */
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

function nativeRail(
	title: string,
	body: readonly string[] = ["native row 1", "native row 2"],
): Rail {
	const lines = [`▾ ${title}`, ...body];
	return {
		render: () => [...lines],
		cardGroups: () => ({ groups: [{ start: 0, end: lines.length }] }),
		digest: () => `${title.toLowerCase()}:native`,
		spend: () => ({ runs: 0, tokens: 0, cost: 0 }),
	};
}

/** Register the host's own `footer` part; callable before or after this backend armed. */
function registerNativeFooter(rail: Rail = nativeRail("FOOTER")): Rail {
	return registerNativeRail("footer", rail);
}

/** Register any painted part (`todo`, `jobs`, `agents`, `footer`), replacing its slot in place. */
function registerNativeRail(key: string, rail: Rail): Rail {
	// Written through the live map, like `sidebarPart` (`lib/shell-sidebar.ts:91`).
	fakeState().parts.set(key, rail);
	return rail;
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
		while (lines.length > 0 && String(lines[lines.length - 1]).trim() === "") lines.pop();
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

function renderSidebar(width: number = DEFAULT_WIDTH): string[] {
	return paint(width).rows;
}

function cardTitles(width: number = DEFAULT_WIDTH): string[] {
	return paint(width).cards.map((card) => card.title);
}

function cardBody(title: string, width: number = DEFAULT_WIDTH): string[] {
	return paint(width).cards.find((card) => card.title === title)?.body ?? [];
}

function resetSidebar(): void {
	const existing = terminal[SIDEBAR_STATE_KEY];
	if (isFakeState(existing)) existing.parts.clear();
	delete terminal[SIDEBAR_STATE_KEY];
}

/** Split a part's header row into glyph, title and count, as `headerParts` does (`lib/shell-sidebar-layout.ts:59-67`). */
function splitHeader(line: string): { glyph?: string; title: string; count?: string } {
	const plain = line.replace(/\u001b\[[0-9;]*m/gu, "");
	const glyphMatch = /^(\S+)\s+(.*)$/.exec(plain.trimEnd());
	const glyph = glyphMatch?.[1];
	const rest = glyphMatch?.[2] ?? plain.trimEnd();
	const [title = "", ...tail] = rest.split(/\s{2,}/);
	const count = tail.join(" ").trim();
	return {
		...(glyph === undefined ? {} : { glyph }),
		title: title.trim(),
		...(count === "" ? {} : { count }),
	};
}

/** One card: a title rule, a framed row per body line, and a closing rule, at a fixed width. */
function cardFrame(
	header: { glyph?: string; title: string; count?: string },
	body: readonly string[],
	width: number,
): string[] {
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
// The host's own footer part, with every field a host reader touches
// ---------------------------------------------------------------------------------------------

interface NativeOptions {
	title?: string;
	body?: string[];
	render?: (width: number) => string[];
	cardGroups?: Rail["cardGroups"];
	handleMouse?: (event: unknown) => unknown;
}

interface NativeRail {
	rail: Rail;
	calls: { render: number; cardGroups: number; digest: number; spend: number; handleMouse: number; open: number };
}

function nativeFooter(options: NativeOptions = {}): NativeRail {
	const title = options.title ?? "FOOTER";
	const body = options.body ?? ["native row 1", "native row 2"];
	const calls = { render: 0, cardGroups: 0, digest: 0, spend: 0, handleMouse: 0, open: 0 };
	const render = options.render;

	const rail: Rail = {
		render: (width) => {
			calls.render += 1;
			return render === undefined ? [`▾ ${title}`, ...body] : render(width);
		},
		cardGroups: (width) => {
			calls.cardGroups += 1;
			return options.cardGroups === undefined
				? { groups: [{ start: 0, end: body.length + 1 }] }
				: options.cardGroups(width);
		},
		digest: () => {
			calls.digest += 1;
			return "footer:stable";
		},
		surface: "panel",
		summary: () => ({ row: "native summary" }),
		open: () => {
			calls.open += 1;
		},
		alert: () => ["needs you"],
		spend: () => {
			calls.spend += 1;
			return { runs: 2, tokens: 3, cost: 4 };
		},
		invalidate: () => {},
	};
	if (options.handleMouse !== undefined) {
		const handler = options.handleMouse;
		rail.handleMouse = (event) => {
			calls.handleMouse += 1;
			return handler(event);
		};
	}
	return { rail, calls };
}

/** The owner the package's own plumbing (the section renderer) registers under. */
const OWNER = "acme-plugin";

const install = () => installSidebarBackend(() => fakeTui());
const footer = () => fakeState().parts.get(SIDEBAR_RAIL_KEY);

test.beforeEach(() => {
	resetSidebar();
	resetSidebarStateForTests();
	delete holder()[REGISTRY];
});

// ---------------------------------------------------------------------------------------------
// Interception: the map, not the rail, is the seam
// ---------------------------------------------------------------------------------------------

test("a footer the host registers after the shell API armed is captured", () => {
	fakeState(); // the host created its rail state at startup, with no footer part yet
	const result = install();

	assert.deepEqual(
		{ installed: result.installed, outcome: result.outcome, rail: result.rail },
		{ installed: true, outcome: "intercepted", rail: "pending" },
		"the map is intercepted even before the part exists",
	);
	assert.equal(footer(), undefined);

	const native = registerNativeFooter(nativeFooter().rail);
	const wrapped = footer();

	assert.notEqual(wrapped, native, "the map hands out the wrapper, not the host's raw rail");
	assert.equal(wrapped, footer(), "one wrapper: a read never re-wraps");
	assert.deepEqual(wrapped?.render(40), native.render(40), "render delegates to the host's rail");
	assert.deepEqual(cardTitles(), ["FOOTER"]);
});

test("an already-registered footer is wrapped on install", () => {
	const { rail } = nativeFooter();
	registerNativeFooter(rail);

	const result = install();

	assert.equal(result.outcome, "intercepted");
	assert.equal(result.rail, "wrapped");
	assert.notEqual(footer(), rail);
	assert.deepEqual(cardTitles(), ["FOOTER"]);
	assert.deepEqual(cardBody("FOOTER"), ["native row 1", "native row 2"]);
});

test("digest, spend, surface, summary, open, alert and invalidate reach their readers", () => {
	const { rail, calls } = nativeFooter();
	registerNativeFooter(rail);
	install();

	const wrapped = footer();
	assert.ok(wrapped !== undefined);
	// The digest's VALUE is the host's own while nothing contributes one: the layout memo compares
	// values (`lib/shell-sidebar-layout.ts:355`), never function identity.
	const hostDigest = rail.digest?.();
	assert.equal(wrapped.digest?.(), hostDigest, "the host's digest value reaches its reader");
	assert.equal(calls.digest, 2, "each read calls the host's own function, once");
	assert.equal(wrapped.spend, rail.spend, "spend keeps its identity");
	assert.deepEqual(wrapped.spend?.(), { runs: 2, tokens: 3, cost: 4 });
	assert.equal(wrapped.surface, "panel");
	assert.equal(wrapped.summary, rail.summary);
	assert.deepEqual(wrapped.summary?.(), { row: "native summary" });
	assert.equal(wrapped.open, rail.open);
	wrapped.open?.();
	assert.equal(calls.open, 1);
	assert.equal(wrapped.alert, rail.alert);
	assert.deepEqual(wrapped.alert?.(40), ["needs you"]);

	// A part with no rail registered reads no spend, and a re-install changes nothing about ours.
	assert.deepEqual(fakeState().parts.get("agents")?.spend?.(), undefined);
	registerNativeRail("agents", { ...rail });
	install();
	assert.deepEqual(footer()?.spend?.(), { runs: 2, tokens: 3, cost: 4 });
});

test("a throwing host render is rethrown and recorded, never swallowed", () => {
	registerNativeFooter(
		nativeFooter({
			render: () => {
				throw new Error("host render exploded");
			},
		}).rail,
	);
	install();

	assert.throws(() => footer()?.render(40), /host render exploded/);

	const failures = getSidebarDiagnostics().lastFailures;
	assert.equal(failures.length, 1);
	assert.equal(failures[0]?.key, SIDEBAR_RAIL_KEY);
	assert.equal(failures[0]?.phase, "render");
	assert.equal(failures[0]?.message, "host render exploded");
});

test("a throwing host cardGroups is rethrown and recorded, never swallowed", () => {
	registerNativeFooter(
		nativeFooter({
			cardGroups: () => {
				throw new Error("host groups exploded");
			},
		}).rail,
	);
	install();

	assert.throws(() => footer()?.cardGroups?.(40), /host groups exploded/);
	const failure = getSidebarDiagnostics().lastFailures.at(-1);
	assert.equal(failure?.phase, "cardGroups");
	assert.equal(failure?.message, "host groups exploded");
});

test("a second install on the same tui does not stack a wrapper or duplicate groups", () => {
	const { rail, calls } = nativeFooter();
	registerNativeFooter(rail);
	assert.equal(install().outcome, "intercepted");
	const first = footer();

	const second = install();

	assert.equal(second.outcome, "already-intercepted");
	assert.equal(footer(), first, "the same wrapper object, not a wrapper of a wrapper");

	calls.render = 0;
	calls.cardGroups = 0;
	const rows = renderSidebar(40);
	assert.equal(calls.render, 1, "one frame renders the host's rail exactly once");
	assert.equal(calls.cardGroups, 1, "and reads its card groups exactly once");
	assert.equal(
		rows.filter((row) => row.startsWith("╭")).length,
		1,
		"one card, not the same card twice",
	);
});

test("a rebind onto a fresh ui object for the same terminal does not re-wrap", () => {
	const { rail } = nativeFooter();
	registerNativeFooter(rail);
	install();
	const first = footer();

	const rebound = installSidebarBackend(() => ({ terminal: fakeTerminal() }));

	assert.equal(rebound.outcome, "already-intercepted");
	assert.equal(footer(), first);
});

test("a second copy of the package sees the interception and does not stack", async () => {
	const { rail } = nativeFooter();
	registerNativeFooter(rail);
	install();
	const first = footer();

	// A query suffix re-evaluates the module, which is what a second inlined copy is. The specifier is
	// held in a variable so the type checker does not try to resolve the suffix as a file.
	const secondCopy = "../../src/bridge/sidebar.ts?copy=2";
	const copyTwo: typeof import("../../src/bridge/sidebar.ts") = await import(secondCopy);
	assert.notEqual(copyTwo, await import("../../src/bridge/sidebar.ts"));

	const result = copyTwo.installSidebarBackend(() => fakeTui());

	assert.equal(result.outcome, "already-intercepted");
	assert.equal(footer(), first, "the marker on the map is process-global, like the slot");

	// The state is one component across copies: the second copy's contributor joins the first copy's.
	copyTwo.setRailContributor("globex-plugin", {
		render: () => ({ after: { lines: ["▾ GLOBEX", "globex row"], groups: [{ start: 0, end: 2 }] } }),
	});
	setRailContributor(OWNER, {
		render: () => ({ after: { lines: ["▾ ACME", "acme row"], groups: [{ start: 0, end: 2 }] } }),
	});

	assert.deepEqual(cardTitles(), ["FOOTER", "ACME", "GLOBEX"], "both copies' contributors paint");
});

test("disableSidebarBackend restores the host rail and the map's own methods", () => {
	const { rail } = nativeFooter();
	registerNativeFooter(rail);
	install();

	const parts = fakeState().parts;
	const wrapped = footer();
	assert.ok(Object.hasOwn(parts, "set"), "the map is intercepted through an own property");
	assert.ok(Object.hasOwn(parts, "get"));
	assert.notEqual(footer(), rail);

	assert.equal(disableSidebarBackend(), 1);

	assert.equal(Object.hasOwn(parts, "set"), false, "the prototype's own set/get are in force again");
	assert.equal(Object.hasOwn(parts, "get"), false);
	assert.equal(fakeState().parts.get(SIDEBAR_RAIL_KEY), rail, "the host's rail is back in the map");

	// A wrapper retained by foreign code must be a plain pass-through now.
	assert.deepEqual(wrapped?.render(40), ["▾ FOOTER", "native row 1", "native row 2"]);
});

test("a foreign wrapper already on the rail is wrapped around, never clobbered", () => {
	const { rail } = nativeFooter();
	let foreignCalls = 0;
	const foreign: Rail = {
		...rail,
		render: (width) => {
			foreignCalls += 1;
			return rail.render(width);
		},
	};
	registerNativeFooter(foreign);

	install();

	const wrapped = footer();
	assert.ok(wrapped !== undefined);
	assert.notEqual(wrapped, foreign, "we wrap the foreign wrapper instead of replacing it");
	wrapped.render(40);
	assert.equal(foreignCalls, 1, "the foreign wrapper still runs");
	assert.equal(wrapped.digest?.(), rail.digest?.(), "and its fields still flow through ours");
});

test("an unknown tui shape is reported, never thrown", () => {
	const noTui = installSidebarBackend(() => undefined);
	assert.deepEqual(
		{ installed: noTui.installed, outcome: noTui.outcome },
		{ installed: false, outcome: "no-sidebar-state" },
	);

	const noTerminal = installSidebarBackend(() => ({}));
	assert.equal(noTerminal.outcome, "no-sidebar-state");

	const noState = installSidebarBackend(() => ({ terminal: fakeTerminal(), parts: new Map() }));
	assert.equal(noState.outcome, "no-sidebar-state", "a parts map outside the host's slot is not the host's");

	const badState = installSidebarBackend(() => ({
		terminal: { [SIDEBAR_STATE_KEY]: { parts: "not a map" } },
	}));
	assert.equal(badState.outcome, "no-sidebar-state");

	const threw = installSidebarBackend(() => {
		throw new Error("no tui yet");
	});
	assert.equal(threw.installed, false);
	assert.equal(threw.outcome, "resolver-threw");
	assert.equal(threw.reason, "no tui yet");
});

test("a resolver that starts returning a tui lets a later install succeed", () => {
	let available: { terminal: FakeTerminal } | undefined;
	const resolve = () => available;

	assert.equal(installSidebarBackend(resolve).outcome, "no-sidebar-state");

	// The wiring resolved a real tui in between (a widget factory fired, say).
	fakeState();
	registerNativeFooter(nativeFooter().rail);
	available = fakeTui();

	const result = installSidebarBackend(resolve);
	assert.equal(result.outcome, "intercepted");
	assert.notEqual(footer(), undefined);
});

test("a rail that could not be reached at all is reported with its reason", () => {
	noteSidebarUnavailable("this ui has no setWidget");

	const diagnostics = getSidebarDiagnostics();
	assert.equal(diagnostics.lastOutcome, "no-widget-surface");
	assert.equal(diagnostics.lastReason, "this ui has no setWidget");
	assert.equal(diagnostics.interceptedMaps, 0, "nothing was intercepted");

	install();
	assert.equal(getSidebarDiagnostics().lastReason, undefined, "a later install clears a stale reason");
});

test("the wrapper carries own enumerable fields only", () => {
	const prototype = { inheritedMethod: () => "from the prototype" };
	const rail = Object.create(prototype) as Rail;
	rail.render = () => ["▾ NATIVE"];
	let backing = "first";
	Object.defineProperty(rail, "live", { get: () => backing, enumerable: true });
	Object.defineProperty(rail, "hiddenField", { value: "not enumerable", enumerable: false });
	registerNativeFooter(rail);

	install();

	const wrapped = footer() as unknown as Record<string, unknown> | undefined;
	assert.ok(wrapped !== undefined);
	assert.equal(typeof wrapped.render, "function");
	assert.equal("inheritedMethod" in wrapped, false, "prototype methods are not carried");
	assert.equal("hiddenField" in wrapped, false, "non-enumerable fields are not carried");
	assert.equal(wrapped.live, "first", "a getter is snapshotted when the wrapper is built");
	backing = "second";
	assert.equal(wrapped.live, "first", "and it does not track the original afterwards");
});

test("the interception wraps every painted part, and no key the layout never paints", () => {
	assert.deepEqual(observedPaintedParts(), [...RAIL_KEYS], "before any interception, every part is painted");
	fakeState();
	install();

	const todo = nativeRail("TODO");
	registerNativeRail("todo", todo);
	registerNativeFooter(nativeFooter().rail);
	// `header` and `statusbar` are parts the host registers but the rail never paints
	// (`lib/shell-sidebar-layout.ts:344`); wrapping them would put our rows nowhere.
	const header = nativeRail("HEADER");
	registerNativeRail("header", header);

	assert.notEqual(fakeState().parts.get("todo"), todo, "a painted part is wrapped (a section may sit before it)");
	assert.deepEqual(fakeState().parts.get("todo")?.render(40), todo.render(40), "and still renders the host's rows");
	assert.equal(fakeState().parts.get("header"), header, "an unpainted key keeps its own identity");
	assert.notEqual(footer(), undefined);
	assert.deepEqual(cardTitles(), ["TODO", "FOOTER"]);
});

// ---------------------------------------------------------------------------------------------
// One owner's contribution
// ---------------------------------------------------------------------------------------------

test("the contributor appends its lines and card groups after the host's own", () => {
	registerNativeFooter(nativeFooter().rail);
	install();
	setRailContributor(OWNER, {
		render: () => ({ after: { lines: ["▾ EXTRA", "extra row"], groups: [{ start: 0, end: 2 }] } }),
	});

	const wrapped = footer();
	assert.ok(wrapped !== undefined);
	assert.deepEqual(wrapped.render(40), ["▾ FOOTER", "native row 1", "native row 2", "▾ EXTRA", "extra row"]);
	assert.deepEqual(wrapped.cardGroups?.(40), {
		groups: [
			{ start: 0, end: 3 },
			{ start: 3, end: 5 },
		],
	});

	assert.deepEqual(cardTitles(), ["FOOTER", "EXTRA"], "the host frames our rows as its own card");
	assert.deepEqual(cardBody("EXTRA"), ["extra row"]);
});

test("a contributor's before-block is drawn above the host's rows and moves the host's groups down", () => {
	registerNativeFooter(nativeFooter().rail);
	install();
	setRailContributor(OWNER, {
		render: () => ({
			before: { lines: ["▾ FIRST", "first row"], groups: [{ start: 0, end: 2 }] },
			after: { lines: ["▾ LAST"], groups: [{ start: 0, end: 1 }] },
		}),
	});

	const wrapped = footer();
	assert.deepEqual(wrapped?.render(40), [
		"▾ FIRST",
		"first row",
		"▾ FOOTER",
		"native row 1",
		"native row 2",
		"▾ LAST",
	]);
	assert.deepEqual(wrapped?.cardGroups?.(40), {
		groups: [
			{ start: 0, end: 2 },
			{ start: 2, end: 5 },
			{ start: 5, end: 6 },
		],
	});
	assert.deepEqual(cardTitles(), ["FIRST", "FOOTER", "LAST"]);
});

test("a host rail without cardGroups gets one synthesized group covering native and contributed rows", () => {
	registerNativeFooter(nativeFooter({ body: ["only row"] }).rail);
	const parts = fakeState().parts;
	const native = parts.get(SIDEBAR_RAIL_KEY);
	assert.ok(native !== undefined);
	delete (native as { cardGroups?: unknown }).cardGroups;
	install();
	setRailContributor(OWNER, {
		render: () => ({ after: { lines: ["▾ EXTRA", "extra row"], groups: [{ start: 0, end: 2 }] } }),
	});

	assert.deepEqual(footer()?.cardGroups?.(40), {
		groups: [
			{ start: 0, end: 2 },
			{ start: 2, end: 4 },
		],
	});
	assert.deepEqual(cardTitles(), ["FOOTER", "EXTRA"]);
});

test("no host frame means no contribution: an empty render stays empty", () => {
	registerNativeFooter(nativeFooter({ render: () => [], cardGroups: () => ({ groups: [] }) }).rail);
	install();
	setRailContributor(OWNER, {
		render: () => ({ after: { lines: ["▾ EXTRA", "extra row"], groups: [{ start: 0, end: 2 }] } }),
	});

	assert.deepEqual(footer()?.render(40), [], "the host painted nothing, so neither do we");
	assert.deepEqual(footer()?.cardGroups?.(40), { groups: [] });
	assert.deepEqual(renderSidebar(40), []);
});

test("mouse dispatch goes to the host rail first; our targets only after it declines", () => {
	const handled = { handled: true, render: true };
	registerNativeFooter(nativeFooter({ handleMouse: (event) => (event === "hit" ? handled : undefined) }).rail);
	install();
	const ours: unknown[] = [];
	setRailContributor(OWNER, {
		render: () => undefined,
		handleMouse: (event: unknown) => {
			ours.push(event);
			return { handled: true, render: true, ours: true };
		},
	});

	const wrapped = footer();
	assert.ok(wrapped?.handleMouse !== undefined);
	assert.deepEqual(wrapped.handleMouse("hit"), handled);
	assert.deepEqual(ours, [], "the host handled it, so our targets are not consulted");

	assert.deepEqual(wrapped.handleMouse("miss"), { handled: true, render: true, ours: true }, "our target answers");
	assert.deepEqual(ours, ["miss"]);
});

test("our mouse targets work even when the host rail has no mouse handler", () => {
	registerNativeFooter(nativeFooter().rail); // no handleMouse on the host's rail
	install();
	setRailContributor(OWNER, { render: () => undefined, handleMouse: () => ({ ours: true }) });

	assert.deepEqual(footer()?.handleMouse?.({ type: "click" }), { ours: true });
});

test("a throwing contributor is recorded and leaves every host row rendering", () => {
	registerNativeFooter(nativeFooter().rail);
	install();
	setRailContributor(OWNER, {
		render: () => {
			throw new Error("section renderer exploded");
		},
	});

	const wrapped = footer();
	assert.deepEqual(wrapped?.render(40), ["▾ FOOTER", "native row 1", "native row 2"]);
	assert.deepEqual(cardTitles(), ["FOOTER"], "the host's own card still draws");

	const failure = getSidebarDiagnostics().lastFailures.at(-1);
	assert.equal(failure?.message, "section renderer exploded");
	assert.equal(failure?.phase, "contribute");
});

test("a throwing digest is recorded and leaves the host's own digest in force", () => {
	registerNativeFooter(nativeFooter().rail);
	install();
	setRailContributor(OWNER, {
		render: () => undefined,
		digest: () => {
			throw new Error("signature exploded");
		},
	});

	assert.equal(footer()?.digest?.(), "footer:stable", "the host's digest still reaches the memo");
	const failure = getSidebarDiagnostics().lastFailures.at(-1);
	assert.equal(failure?.phase, "digest");
	assert.equal(failure?.message, "signature exploded");
});

// ---------------------------------------------------------------------------------------------
// Two owners: the collision the original did not handle
// ---------------------------------------------------------------------------------------------

test("two owners, one visible title: both blocks paint, in owner order, never merged", () => {
	registerNativeFooter(nativeFooter().rail);
	install();
	// The same visible heading from two different owners — the case S5 names. The original kept one
	// contributor slot, so the second call replaced the first and one of them silently vanished.
	setRailContributor("globex-plugin", {
		render: () => ({
			after: { lines: ["▾ Music", "globex · track two"], groups: [{ start: 0, end: 2 }] },
		}),
	});
	setRailContributor(OWNER, {
		render: () => ({ after: { lines: ["▾ Music", "acme · track one"], groups: [{ start: 0, end: 2 }] } }),
	});

	assert.deepEqual(footer()?.render(40), [
		"▾ FOOTER",
		"native row 1",
		"native row 2",
		"▾ Music",
		"acme · track one",
		"▾ Music",
		"globex · track two",
	]);
	assert.deepEqual(
		cardTitles(),
		["FOOTER", "Music", "Music"],
		"two cards headed the same way: a title is not an identity",
	);
	assert.deepEqual(cardBody("Music"), ["acme · track one"], "the FIRST card reads the first owner's body");
});

test("the owner order decides the frame, not the order the contributors registered", () => {
	registerNativeFooter(nativeFooter().rail);
	install();
	setRailContributor("zeta-plugin", { render: () => ({ after: { lines: ["▾ ZETA"], groups: [{ start: 0, end: 1 }] } }) });
	setRailContributor("alpha-plugin", { render: () => ({ before: { lines: ["▾ ALPHA"], groups: [{ start: 0, end: 1 }] } }) });

	assert.deepEqual(footer()?.render(40), [
		"▾ ALPHA",
		"▾ FOOTER",
		"native row 1",
		"native row 2",
		"▾ ZETA",
	]);
});

test("the same owner re-registering replaces its contribution in place", () => {
	registerNativeFooter(nativeFooter().rail);
	install();
	setRailContributor(OWNER, { render: () => ({ after: { lines: ["▾ OLD"], groups: [{ start: 0, end: 1 }] } }) });
	setRailContributor(OWNER, { render: () => ({ after: { lines: ["▾ NEW"], groups: [{ start: 0, end: 1 }] } }) });

	assert.deepEqual(footer()?.render(40), ["▾ FOOTER", "native row 1", "native row 2", "▾ NEW"]);
	assert.deepEqual(cardTitles(), ["FOOTER", "NEW"], "one card per owner, not one per registration");
});

test("clearing one owner leaves the other owner's contribution", () => {
	registerNativeFooter(nativeFooter().rail);
	install();
	setRailContributor("globex-plugin", { render: () => ({ after: { lines: ["▾ GLOBEX"], groups: [{ start: 0, end: 1 }] } }) });
	setRailContributor(OWNER, { render: () => ({ after: { lines: ["▾ ACME"], groups: [{ start: 0, end: 1 }] } }) });

	setRailContributor(OWNER, undefined);

	assert.deepEqual(cardTitles(), ["FOOTER", "GLOBEX"]);
	assert.deepEqual(getSidebarDiagnostics().lastFailures, [], "clearing is not a failure");
});

test("each owner's blocks sit in the part that owner asked for", () => {
	registerNativeRail("todo", nativeRail("TODO"));
	registerNativeRail("agents", nativeRail("AGENTS"));
	registerNativeFooter(nativeFooter().rail);
	install();
	setRailContributor(OWNER, { render: (width, ctx) => (ctx.part === "todo" ? { after: { lines: ["▾ ACME @ TODO"], groups: [{ start: 0, end: 1 }] } } : undefined) });
	setRailContributor("globex-plugin", {
		render: (width, ctx) => (ctx.part === "agents" ? { after: { lines: ["▾ GLOBEX @ AGENTS"], groups: [{ start: 0, end: 1 }] } } : undefined),
	});

	assert.deepEqual(cardTitles(), ["TODO", "ACME @ TODO", "AGENTS", "GLOBEX @ AGENTS", "FOOTER"]);
});

test("two owners' sections with the same title reach the rail as two cards", () => {
	// S5 at the rail seam, through the REAL contract: the section title is the visible name the
	// original never guarded, and the same id is reused on purpose (an id is unique per owner).
	registerSection(OWNER, { id: "music", title: "Music", lines: () => ["acme · track one"] });
	registerSection("globex-plugin", { id: "music", title: "Music", lines: () => ["globex · track two"] });
	registerNativeFooter(nativeFooter().rail);
	install();

	// The stand-in for the rail renderer (T19 `sidebar-render`): one contribution per owner, built
	// from the sections the CONTRACT resolved for that owner. Deliberately this thin — what is under
	// test is that the backend composes two owners, not how a card is drawn.
	for (const owner of [OWNER, "globex-plugin"]) {
		setRailContributor(owner, {
			render: () => {
				const sections = renderSections({ theme: "dark", width: 40 }).filter(
					(section) => section.owner === owner && section.visible,
				);
				if (sections.length === 0) return undefined;
				const lines: string[] = [];
				const groups: Array<{ start: number; end: number }> = [];
				for (const section of sections) {
					const start = lines.length;
					lines.push(`▾ ${section.title}`);
					for (const line of section.lines) lines.push(typeof line === "string" ? line : line.label);
					groups.push({ start, end: lines.length });
				}
				return { after: { lines, groups } };
			},
		});
	}

	assert.deepEqual(
		cardTitles(),
		["FOOTER", "Music", "Music · globex-plugin"],
		"both owners' sections paint; the second reads the contract's disambiguated title",
	);
	assert.deepEqual(cardBody("Music"), ["acme · track one"], "the plain title belongs to the keeper");
	assert.deepEqual(cardBody("Music · globex-plugin"), ["globex · track two"], "the other owner kept his card");
});

test("a click on one owner's row reaches that owner only", () => {
	registerNativeFooter(nativeFooter().rail);
	install();
	const acme: unknown[] = [];
	const globex: unknown[] = [];
	setRailContributor(OWNER, {
		render: () => ({ before: { lines: ["▾ A"], groups: [{ start: 0, end: 1 }] } }),
		handleMouse: (event: unknown) => {
			acme.push(event);
			return { handled: true, render: true, owner: "acme" };
		},
	});
	setRailContributor("globex-plugin", {
		render: () => ({ after: { lines: ["▾ G"], groups: [{ start: 0, end: 1 }] } }),
		handleMouse: (event: unknown) => {
			globex.push(event);
			return { handled: true, render: true, owner: "globex" };
		},
	});

	const wrapped = footer();
	assert.ok(wrapped?.handleMouse !== undefined);
	// The layout renders the part and only then maps a hit onto it, which is what records the frame.
	wrapped.render(40);
	// The frame: A at y=0, the host's three rows at y=1..3, G at y=4.
	assert.deepEqual(wrapped.handleMouse({ type: "click", y: 0, width: 40 }), {
		handled: true,
		render: true,
		owner: "acme",
	});
	assert.deepEqual(wrapped.handleMouse({ type: "click", y: 4, width: 40 }), {
		handled: true,
		render: true,
		owner: "globex",
	});
	assert.equal(acme.length, 1, "the other owner never sees acme's row");
	assert.equal(globex.length, 1, "and acme never sees globex's row");
});
