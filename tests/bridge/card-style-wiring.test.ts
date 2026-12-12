// Wiring the card-style repaint to a live `tui` (S8): the path, done once, with the same
// marker/generation discipline the rail backend uses.
//
// Ported from `odd-worktree/tests/shell-api/card-style-wiring.test.ts` and the frame half of
// `odd-worktree/tests/shell-api/card-style-transform.test.ts` (12e9b9a), adapted to contract v2:
// the selection is the contract's `resolveCardStyleSelection` (installed through the one
// `setSelectionStore` seam), and the chrome of one card is drawn by the contract's `frameCard`, so
// this unit owns only what the contract cannot: finding the host's float cards in a frame it already
// drew, and clipping what a style returns to the width the host measured.
//
// Set aside verbatim, with the owning unit:
// - `the widget factory that captures the tui is what arms the transform` and its `no setWidget`
//   sibling: the widget factory is the session entry's (`arm`/`extension`, T24a), and `armSidebar` is
//   the rail backend's (T18).
// - every adoption assertion (`tool-design-adoption`, `message-design-adoption`): the wrapper calls
//   them on the conversation pass, and they are ported with T22/T23.
// - the `rowOrigins` half of the transform pass: the origin map is `src/bridge/row-origin.ts` (T9/T22),
//   which does not exist here yet, so the pass is given the width and no map.
//
// Host coupling, re-verified against the Gentle Shell checkout (the oracle's citations had drifted):
// the rail's layout tree is `lib/shell-sidebar-layout.ts:487-495` (the `hstack` host whose ENTRY 1 is
// the rail's `ScrollView`) mounted inside the root's `vstack` (`:499-515`, `:517`), the rail
// `ScrollView` is built at `:233`, and the layout symbol is declared at `:18`. `tui.children[0]` /
// `layoutRoot` are Pi's own members, which this package only reads.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
	cardStyleFrameOutcome,
	clipToWidth,
	disableCardStyleTransform,
	getCardStyleWiringDiagnostics,
	hostColumns,
	installCardStyleTransform,
	installRailCardStyleTransform,
	refreshCardStyleSurfaces,
	resetCardStyleTransformForTests,
	resetCardStyleWiringForTests,
	type CardStyleInstallOutcome,
} from "../../src/bridge/card-style-wiring.ts";
import {
	cardStyleSelectionReader,
	installCardStylePreference,
	resetCardStyleRowStateForTests,
	setCardStyleSelection,
} from "../../src/bridge/card-style-rows.ts";
import { resetRepaintForTests, getSurfaceReach, setRepaintHost } from "../../src/bridge/repaint.ts";
import { registerCardStyle } from "../../src/contract/card-styles.ts";
import { SELECTION_STORE, resolveCardStyleSelection, setSelectionStore } from "../../src/contract/selections.ts";
import { registerTransform } from "../../src/contract/transforms.ts";
import type { CardStyleFrame, CardStyleInput } from "../../src/contract/types.ts";

/** The registry and the selection store are process-global slots, as in every v2 suite. */
const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

/** The layout protocol symbol, exactly as `pi-tui` and the host declare it. */
const LAYOUT_NODE = Symbol.for("@earendil-works/pi-tui/layout-node");

let configHome: string;
let previousConfigHome: string | undefined;

test.before(() => {
	configHome = mkdtempSync(join(tmpdir(), "gsb-card-wiring-"));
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
	delete holder()[SELECTION_STORE];
	setSelectionStore(cardStyleSelectionReader);
	installCardStylePreference(undefined);
	resetCardStyleRowStateForTests();
	resetCardStyleTransformForTests();
	resetCardStyleWiringForTests();
	resetRepaintForTests();
	disableCardStyleTransform();
});

/**
 * One `float` card, width 40: title `read`, hint `ctrl+o`, one body row `config.ts`. Produced by the
 * host's own `lib/shell-card.ts` (`floatRows` / `cardTop` / `cardLine` / `cardBottom`), so the
 * grammar this suite detects is the grammar the host draws — the fixture is `READ_CARD` from
 * `odd-worktree/tests/shell-api/fake-transcript.ts`.
 */
const READ_CARD: readonly string[] = [
	" \u001b[48;5;236m\u001b[90m▎\u001b[39m\u001b[90m                                     \u001b[39m\u001b[49m ",
	" \u001b[48;5;236m\u001b[90m▎\u001b[39m\u001b[90m \u001b[39m\u001b[95m✿ read\u001b[39m\u001b[90m                    \u001b[39m \u001b[2mctrl+o\u001b[39m \u001b[90m  \u001b[39m\u001b[49m ",
	" \u001b[48;5;236m\u001b[90m▎\u001b[39m\u001b[90m                                     \u001b[39m\u001b[49m ",
	" \u001b[48;5;236m\u001b[90m▎\u001b[39m \u001b[39mconfig.ts\u001b[39m                          \u001b[90m \u001b[39m\u001b[49m ",
	" \u001b[48;5;236m\u001b[90m▎\u001b[39m\u001b[90m                                     \u001b[39m\u001b[49m ",
];

/** The frame the oracle's style draws, so the expected rows are the ones it pinned. */
const frame = (): CardStyleFrame => ({
	top: (ctx) => `+${ctx.title ?? ""}${ctx.hint === undefined ? "" : `|${ctx.hint}`}`,
	line: (ctx) => `> ${ctx.text}`,
	bottom: () => "-",
});

/** The three painted rows for `READ_CARD` at width 40 with `frame()` above. */
const PAINTED = ["+read|ctrl+o", "> config.ts", "-"];

const style = (owner: string, input: Partial<CardStyleInput> & { id: string }): (() => void) =>
	registerCardStyle(owner, { label: input.id, frame: frame(), ...input });

/** A component that answers a fixed frame and counts its own renders. */
interface FakeComponent {
	render(width: number): readonly string[];
	renders: number;
}

const component = (lines: readonly string[]): FakeComponent => {
	const built = {
		renders: 0,
		render: (_width: number): readonly string[] => {
			built.renders += 1;
			return [...lines];
		},
	};
	return built;
};

/** Pi's tree: `tui.children[0]` is the document, whose `children[2]` is the conversation. */
interface FakeTui {
	terminal: Record<string, unknown>;
	children?: unknown[];
	layoutRoot?: unknown;
	chat: FakeComponent;
}

const createFakeTranscriptTui = (lines: readonly string[]): FakeTui => {
	const chat = component(lines);
	const document = { children: [{}, {}, chat] };
	const conversationScroll = { [LAYOUT_NODE]: () => ({ type: "scroll", component: document }) };
	const layoutRoot = { [LAYOUT_NODE]: () => ({ type: "vstack", entries: [{ component: conversationScroll }] }) };
	return { terminal: {}, children: [document], layoutRoot, chat };
};

/** The rail's tree: a `vstack` whose `hstack` holds the conversation and the rail's `ScrollView`. */
const createFakeRailTui = (lines: readonly string[]): FakeTui & { rail: FakeComponent } => {
	const chat = component([]);
	const document = { children: [{}, {}, chat] };
	const conversationScroll = { [LAYOUT_NODE]: () => ({ type: "scroll", component: document }) };
	const rail = component(lines);
	const railScroll = { [LAYOUT_NODE]: () => ({ type: "scroll", component: rail }) };
	const hstack = {
		render: () => [],
		[LAYOUT_NODE]: () => ({
			type: "hstack",
			entries: [
				{ component: conversationScroll, basis: 0, grow: 1 },
				{ component: railScroll, basis: 20, grow: 0 },
			],
		}),
	};
	const layoutRoot = {
		[LAYOUT_NODE]: () => ({ type: "vstack", entries: [{ component: hstack, basis: 0, grow: 1 }] }),
	};
	return { terminal: {}, children: [document], layoutRoot, chat, rail };
};

// ---------------------------------------------------------------------------------------------
// The proven path
// ---------------------------------------------------------------------------------------------

test("arming wraps the conversation component found through children[0] → document → children[2]", () => {
	const tui = createFakeTranscriptTui(READ_CARD);
	const originalRender = tui.chat.render;

	const result = installCardStyleTransform(tui);

	assert.deepEqual(result, { installed: true, outcome: "wrapped", component: "chat" });
	assert.notEqual(tui.chat.render, originalRender, "the conversation component is the one wrapped");
	assert.deepEqual(getCardStyleWiringDiagnostics(), { wrapped: 1, component: "chat", lastOutcome: "wrapped" });
});

test("a selected style repaints the live conversation; native is a pass-through", () => {
	const tui = createFakeTranscriptTui(READ_CARD);
	installCardStyleTransform(tui);
	style("loon", { id: "loon.cute", label: "cute" });

	assert.deepEqual(tui.chat.render(40), [...READ_CARD], "native: the host's rows, untouched");
	assert.deepEqual(cardStyleFrameOutcome(), { kind: "pass-through", reason: "native" });

	setCardStyleSelection("loon.cute");

	assert.deepEqual(tui.chat.render(40), PAINTED, "the selected style repainted the card");
	assert.deepEqual(cardStyleFrameOutcome(), {
		kind: "transformed",
		owner: "loon",
		id: "loon.cute",
		cards: 1,
	});
});

test("the layoutRoot hop is the secondary path when children[0] is not the document", () => {
	const mounted = createFakeTranscriptTui(READ_CARD);
	// A host whose mounted children are not the document (an older/plainer renderer), but whose layout
	// root still carries the transcript.
	const tui = { terminal: {}, children: [], layoutRoot: mounted.layoutRoot };

	const result = installCardStyleTransform(tui);

	assert.deepEqual(result, { installed: true, outcome: "wrapped", component: "chat" });
	assert.deepEqual(mounted.chat.render(40), [...READ_CARD], "native through the secondary path");
	setCardStyleSelection("loon.cute");
	style("loon", { id: "loon.cute", label: "cute" });
	assert.deepEqual(mounted.chat.render(40), PAINTED);
});

test("the walk stops at the first shape that is not the document and reports it", () => {
	const mounted = createFakeTranscriptTui(READ_CARD);
	const unrelated = component([]);
	const tui = { terminal: {}, children: [unrelated] };

	assert.deepEqual(installCardStyleTransform(tui), { installed: false, outcome: "no-document" });
	assert.equal(unrelated.renders, 0, "an unrelated tree is never touched");
	assert.notEqual(mounted.chat.render, undefined);
});

// ---------------------------------------------------------------------------------------------
// Every absence is a reported state
// ---------------------------------------------------------------------------------------------

test("no tui is reported, not thrown", () => {
	for (const tui of [undefined, null, 42, "tui", {}]) {
		const result = installCardStyleTransform(tui);
		assert.equal(result.installed, false, `installed must stay false for ${JSON.stringify(tui)}`);
		assert.ok(
			["no-tui", "no-children"].includes(result.outcome),
			`unexpected outcome ${result.outcome} for ${JSON.stringify(tui)}`,
		);
	}
	assert.deepEqual(getCardStyleWiringDiagnostics(), { wrapped: 0, lastOutcome: "no-children" });
});

test("a tui without a document, a conversation, or a render is reported hop by hop", () => {
	const cases: Array<[unknown, CardStyleInstallOutcome]> = [
		[{ terminal: {}, children: [{}] }, "no-document"],
		[{ terminal: {}, children: [{ children: [{}, {}] }] }, "no-conversation"],
		[{ terminal: {}, children: [{ children: [{}, {}, { render: "not a function" }] }] }, "render-missing"],
	];
	for (const [tui, outcome] of cases) {
		assert.deepEqual(installCardStyleTransform(tui), { installed: false, outcome }, `outcome ${outcome}`);
		assert.equal(getCardStyleWiringDiagnostics().lastOutcome, outcome);
	}
});

test("a tui whose children accessor throws is reported with its reason, never thrown", () => {
	const tui = {
		terminal: {},
		get children(): never {
			throw new Error("accessor exploded");
		},
	};

	const result = installCardStyleTransform(tui);

	assert.equal(result.installed, false);
	assert.equal(result.outcome, "wrong-shape");
	assert.match(result.reason ?? "", /accessor exploded/u);
	assert.match(getCardStyleWiringDiagnostics().lastReason ?? "", /accessor exploded/u);
	assert.deepEqual(getSurfaceReach("conversation"), { reached: false, reason: "wrong-shape" });
});

// ---------------------------------------------------------------------------------------------
// Idempotency and the generation guard
// ---------------------------------------------------------------------------------------------

test("a second arm reports already-wrapped and installs nothing new", () => {
	const tui = createFakeTranscriptTui(READ_CARD);
	installCardStyleTransform(tui);
	const wrapped = tui.chat.render;

	const second = installCardStyleTransform(tui);

	assert.deepEqual(second, { installed: true, outcome: "already-wrapped", component: "chat" });
	assert.equal(tui.chat.render, wrapped, "one wrapper, not a stack of them");
	assert.equal(getCardStyleWiringDiagnostics().wrapped, 1);
});

test("after disabling, a wrapper foreign code retained is a pass-through", () => {
	const tui = createFakeTranscriptTui(READ_CARD);
	installCardStyleTransform(tui);
	style("loon", { id: "loon.cute", label: "cute" });
	setCardStyleSelection("loon.cute");
	const retained = tui.chat.render;
	assert.deepEqual(tui.chat.render(40), PAINTED);

	const restored = disableCardStyleTransform();

	assert.equal(restored, 1);
	assert.equal(getCardStyleWiringDiagnostics().wrapped, 0);
	assert.deepEqual(retained(40), [...READ_CARD], "the retained wrapper is inert");
	assert.deepEqual(tui.chat.render(40), [...READ_CARD], "and the host's own render is back");
});

// ---------------------------------------------------------------------------------------------
// A stale selection, and the width discipline
// ---------------------------------------------------------------------------------------------

test("a disposed style degrades to an untouched frame on the next render", () => {
	const tui = createFakeTranscriptTui(READ_CARD);
	installCardStyleTransform(tui);
	const dispose = style("loon", { id: "loon.cute", label: "cute" });
	setCardStyleSelection("loon.cute");
	assert.deepEqual(tui.chat.render(40), PAINTED);

	dispose();

	assert.deepEqual(tui.chat.render(40), [...READ_CARD], "no chrome for a style that no longer exists");
	assert.deepEqual(cardStyleFrameOutcome(), { kind: "pass-through", reason: "missing" });
	assert.equal(resolveCardStyleSelection().kind, "missing");
});

test("a line wider than the host's width is clipped, never emitted as it is", () => {
	const tui = createFakeTranscriptTui(READ_CARD);
	installCardStyleTransform(tui);
	style("loon", {
		id: "loon.wide",
		label: "wide",
		frame: {
			top: (ctx) => `+${"x".repeat(ctx.width + 40)}`,
			line: (ctx) => `> ${ctx.text} ${"y".repeat(200)}`,
			bottom: () => "-",
		},
	});
	setCardStyleSelection("loon.wide");

	const output = tui.chat.render(40);

	assert.equal(output.length, 3);
	for (const line of output) {
		assert.ok(hostColumns(line) <= 40, `${hostColumns(line)} columns must fit 40`);
	}
	assert.equal(output[1], `> config.ts ${"y".repeat(200)}`.slice(0, 40), "clipping only ever removes");
});

test("a row that already fits is returned byte-identical, wide characters included", () => {
	const row = "\u001b[33m日本\u001b[39m abc";
	assert.equal(clipToWidth(row, 40), row, "an ANSI row that fits is not re-emitted");
	assert.equal(hostColumns("\u001b[33m日本\u001b[39m abc"), 8, "two wide characters are two columns each");
	assert.equal(hostColumns("a\tb"), 5, "the host charges a TAB three columns");
	assert.equal(hostColumns("\u001b]8;;https://example.test\u0007link\u001b]8;;\u0007"), 4, "an OSC-8 link is its text");
});

// ---------------------------------------------------------------------------------------------
// The transform pass, after the card style
// ---------------------------------------------------------------------------------------------

test("registered transforms run after the card style, over the styled rows", () => {
	const tui = createFakeTranscriptTui(READ_CARD);
	installCardStyleTransform(tui);
	style("loon", { id: "loon.cute", label: "cute" });
	setCardStyleSelection("loon.cute");
	const seen: string[][] = [];
	registerTransform("pix", {
		id: "pix.mark",
		transform: (lines) => {
			seen.push([...lines]);
			return lines.map((line) => `${line}!`);
		},
	});

	assert.deepEqual(tui.chat.render(40), PAINTED.map((line) => `${line}!`));
	assert.deepEqual(seen, [PAINTED], "the pass is handed the card-style output, never the host's raw frame");
});

// ---------------------------------------------------------------------------------------------
// The rail surface
// ---------------------------------------------------------------------------------------------

test("the rail component behind the layout tree is wrapped, and it sees only the card style", () => {
	const tui = createFakeRailTui([" rail one", " rail two"]);
	style("loon", {
		id: "loon.bars",
		label: "bars",
		frame: { line: (ctx) => `|${ctx.text.trim()}|`, top: () => "<", bottom: () => ">" },
	});
	setCardStyleSelection("loon.bars");
	let transformCalls = 0;
	registerTransform("pix", {
		id: "pix.conversation-only",
		transform: (lines) => {
			transformCalls += 1;
			return lines;
		},
	});

	const result = installRailCardStyleTransform(tui);

	assert.deepEqual(result, { installed: true, outcome: "wrapped", component: "rail" });
	assert.deepEqual(getCardStyleWiringDiagnostics(), {
		wrapped: 0,
		railWrapped: 1,
		lastRailOutcome: "wrapped",
	});
	// The rail's own rows are not a float card, so the card style leaves them exactly as they are.
	assert.deepEqual(tui.rail.render(20), [" rail one", " rail two"]);
	assert.equal(transformCalls, 0, "a plugin's conversation transform never runs on the rail");
});

test("a rail that cannot be reached is an outcome, not a throw", () => {
	const noRoot = createFakeTranscriptTui(READ_CARD);
	Object.assign(noRoot, { layoutRoot: undefined });
	assert.deepEqual(installRailCardStyleTransform(noRoot), { installed: false, outcome: "no-layout-root" });

	const noHstack = { terminal: {}, layoutRoot: { [LAYOUT_NODE]: () => ({ type: "vstack", entries: [] }) } };
	assert.deepEqual(installRailCardStyleTransform(noHstack), { installed: false, outcome: "no-sidebar" });

	const noRender = {
		terminal: {},
		layoutRoot: {
			[LAYOUT_NODE]: () => ({
				type: "vstack",
				entries: [
					{
						component: {
							[LAYOUT_NODE]: () => ({
								type: "hstack",
								entries: [{ component: {} }, { component: { [LAYOUT_NODE]: () => ({ type: "scroll", component: {} }) } }],
							}),
						},
					},
				],
			}),
		},
	};
	assert.deepEqual(installRailCardStyleTransform(noRender), { installed: false, outcome: "no-rail" });
	assert.deepEqual(getSurfaceReach("rail"), { reached: false, reason: "no-rail" });
});

// ---------------------------------------------------------------------------------------------
// Re-attempting, from the tui the repaint half captured
// ---------------------------------------------------------------------------------------------

test("refreshCardStyleSurfaces re-attempts both surfaces on the captured tui", () => {
	const tui = createFakeRailTui(READ_CARD);
	const mounted = createFakeTranscriptTui(READ_CARD);
	setRepaintHost(tui);

	refreshCardStyleSurfaces();

	assert.deepEqual(getCardStyleWiringDiagnostics(), {
		wrapped: 1,
		component: "chat",
		lastOutcome: "wrapped",
		railWrapped: 1,
		lastRailOutcome: "wrapped",
	});
	assert.equal(mounted.chat.renders, 0);

	// No host captured: nothing to re-attempt, and nothing recorded as attempted.
	resetRepaintForTests();
	resetCardStyleWiringForTests();
	refreshCardStyleSurfaces();
	assert.deepEqual(getCardStyleWiringDiagnostics(), { wrapped: 0 });
});
