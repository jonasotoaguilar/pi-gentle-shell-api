// The worked example, driven end to end: what a plugin author copies and what a user sees (S2, S8).
//
// Ported from the `example-*` suites of `odd-worktree/tests/shell-api/` (12e9b9a) — the oracle's
// consumer was `docs/shell-api/examples/bash-card.ts`, ONE extension contributing a tool design, a card
// style, a sidebar section and a demo page of rows. The example source is not part of this repository
// (the package ships no examples), so the worked consumer lives in this file: it is loaded exactly as
// Pi loads a plugin (`pi.on("session_start", …)` first, then this package's entry), reaches the
// contract only through `createShellApi({ owner })`, and every assertion below is about what a user
// sees — the menu page, the rail card, the value a design line carries, and the card the resolver
// draws.
//
// ## What v2 answers differently, per ported case
//
// - **No handshake.** `example-bash-identity` and `example-designs` spend their first cases on the
//   oracle's runtime meeting: the plugin reads `Symbol.for("odd-worktree/shell-api/v1")` in its own
//   `session_start`, listens for `"odd-worktree:shell-ready"`, and treats an absent or incompatible
//   object as "register nothing". S4 removed the meeting: a v2 plugin IMPORTS the contract and
//   declares itself, so both load orders are the same order and there is no publication to wait for.
//   The property they were protecting — registering works from the plugin's own handler, whatever
//   order the two loaded in — is asserted here directly (case 1), with the plugin loaded FIRST.
// - **The store.** The oracle's example wrote its demo state through `createStore("bash-card")`. A v2
//   plugin has no store surface (reported as a defect in `./api.test.ts`), so the demo state lives in
//   the example's own closure. What is ported is the observable claim: a press persists the demo
//   toggle and the next render paints it, and the button's count is read live.
// - **`plain` is a frame, not a rewrite.** The oracle's `plain` style re-drew every tool card with its
//   own gutter. The package's card-style transform is what applies a frame, and its wiring is
//   `tests/bridge/card-style-wiring.test.ts` (13 cases, including "a selected style repaints the live
//   conversation"). What is asserted here is the consumer half: the style registers, its value is on
//   the style line once, and selecting it selects THAT style.
//
// ## Deliberately NOT ported, and why
//
// - `example-plain-style` (50 KB), `example-neon-transform` and the matrix half of
//   `example-bash-matrix`: they assert the example's own byte-exact output against the HOST's
//   conversation-card fixtures (`tests/shell-api/fake-transcript.ts`: `BASH_MINIMAL_FLOAT_CALL`, the
//   neon outline, the `neon`/`float` × `minimal`/`default` matrix). Neither that fixture set nor the
//   example's frame implementation is in this repository, and reproducing Pi's card bytes here would
//   be inventing a fixture rather than porting one. The package's side of that claim — a style's frame
//   is applied to the host's rows, clipped to the width, and passes through untouched when native —
//   is `tests/bridge/card-style-wiring.test.ts`.
// - `example-bash-identity`'s "nothing is ever written to stdout/stderr": the oracle's plugin could
//   write because a late-bound handshake gave it a channel to complain on. A v2 plugin registers
//   through a direct import and a refusal is recorded on its report, so there is no console path to
//   guard; `tests/entries.test.ts` pins the leaf-import rule instead.
// - `example-designs`' "the design's `Cards` line appears with no extra wiring" is ported inside case
//   1 rather than as its own test: the line and the page arrive in the same build.
//
// ## RED evidence
//
// The example drives code that already existed and was green, so no failing-first cycle was available
// for the ports. The file was re-run against a copied source tree with `installToolDesignResolver(pi)`
// removed from the session entry, and the design-selection case failed as intended; the observed
// failure is in the task report.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
	SIDEBAR_RAIL_KEY,
	disableCaptureBackend,
	disableSidebarBackend,
	resetCaptureStateForTests,
	resetCardStyleRowStateForTests,
	resetCardStyleTransformForTests,
	resetCardStyleWiringForTests,
	resetMessageDesignAdoptionForTests,
	resetMessageDesignRowStateForTests,
	resetPluginLinesForTests,
	resetSectionFailuresForTests,
	resetSectionPanelForTests,
	resetSectionPointerForTests,
	resetSidebarStateForTests,
	resetToolDesignRowStateForTests,
	resetToolDesignWiringForTests,
	shellApiExtension,
	snapshotProviders,
} from "../../src/bridge/index.ts";
import { resetBridgeArmStateForTests } from "../../src/bridge/extension.ts";
import { resetBridgeBusStateForTests } from "../../src/bridge/bus.ts";
import { resetNoticesForTests } from "../../src/bridge/notices.ts";
import { resetPresenceForTests } from "../../src/bridge/presence.ts";
import { resetRepaintForTests } from "../../src/bridge/repaint.ts";
import { resetSharedSectionsPreviewForTests } from "../../src/bridge/sections-preview.ts";
import { CONTRACT_VERSION, createShellApi, renderSections, SELECTION_STORE, SHELL_API } from "../../src/contract/index.ts";
import type { Disposer, Row, ShellApi } from "../../src/contract/index.ts";
import type { ShellExtensionApi, ShellSessionContext } from "../../src/bridge/host-types.ts";
import { createFakeHost, type FakeHost } from "./fake-host.ts";

const SIDEBAR_STATE: symbol = Symbol.for("gentle-pi.experimental-sidebar.state");
const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;
const THEME = { fg: (_role: string, text: string) => text, bold: (text: string) => text };

let configHome: string;
let previousConfigHome: string | undefined;

test.before(() => {
	configHome = mkdtempSync(join(tmpdir(), "pi-gentle-shell-api-example-"));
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
	delete holder()[SHELL_API];
	delete holder()[SELECTION_STORE];
	resetBridgeArmStateForTests();
	resetBridgeBusStateForTests();
	resetCaptureStateForTests();
	resetSidebarStateForTests();
	resetSectionFailuresForTests();
	resetSectionPanelForTests();
	resetSectionPointerForTests();
	resetSharedSectionsPreviewForTests();
	resetCardStyleRowStateForTests();
	resetCardStyleWiringForTests();
	resetCardStyleTransformForTests();
	resetToolDesignRowStateForTests();
	resetToolDesignWiringForTests();
	resetMessageDesignRowStateForTests();
	resetMessageDesignAdoptionForTests();
	resetRepaintForTests();
	resetPresenceForTests();
	resetNoticesForTests();
	resetPluginLinesForTests();
	disableCaptureBackend();
	disableSidebarBackend();
});

test.afterEach(() => {
	disableCaptureBackend();
	disableSidebarBackend();
	delete holder()[SHELL_API];
	delete holder()[SELECTION_STORE];
});

// ---------------------------------------------------------------------------------------------
// The worked example: one extension, four contributions, its own state
// ---------------------------------------------------------------------------------------------

/** The plugin's identity, declared once (S4). */
const OWNER = "bash-card";
/** Its INTEGRATIONS line name; a copied single-file extension names itself because no package.json does. */
const PLUGIN_NAME = "Card bash";
/** Stable across loads, so `/reload` replaces each registration instead of stacking one. */
const DESIGN_ID = "bash-card.bash-heading";
const DESIGN_LABEL = "bash heading";
const STYLE_ID = "bash-card.plain";
const STYLE_LABEL = "plain";
const SECTION_ID = "bash-card.status";
const SECTION_TITLE = "CARD BASH";
const SECTION_ROW_LABEL = "card bash";
const DEMO_PROVIDER_ID = "bash-card.demo";
const DEMO_PAGE = { id: "bash-card.demo", title: "Card bash" } as const;
const DEMO_TOGGLE_SETTING = "Demo toggle";
const DEMO_BUTTON_LABEL = "Demo button";

/** The example's own state: a toggle and a press count, where the oracle kept them in its store file. */
interface ExampleState {
	toggle: string;
	presses: number;
}

interface Example {
	/** The contract handle the example declared in its own `session_start`. */
	api(): ShellApi;
	state(): ExampleState;
	/** Withdraw every registration this load made. */
	dispose(): void;
}

/** The example's `apply`: the host's card, headed `bash` instead of the shell prompt. */
const bashHeading = (lines: readonly string[]): readonly string[] =>
	lines.map((line) => (line.includes("$ ") ? line.replace("$ ", "bash ") : line));

const exampleRows = (state: ExampleState): Row[] => [
	...["on", "off"].map((value): Row => ({
		label: DEMO_TOGGLE_SETTING,
		choice: { setting: DEMO_TOGGLE_SETTING, value, current: () => state.toggle === value },
		preview: () => ({ title: `${DEMO_TOGGLE_SETTING} ${value}`, sample: `the demo toggle is ${value}` }),
		action: () => {
			state.toggle = value;
		},
	})),
	{
		label: DEMO_BUTTON_LABEL,
		preview: () => ({ title: DEMO_BUTTON_LABEL, sample: `the demo button was pressed ${state.presses} times` }),
		action: () => {
			state.presses += 1;
		},
	},
];

/**
 * Load the example the way Pi does: the plugin registers its own `session_start` handler FIRST, and
 * only there does it declare itself and contribute. Nothing of this package's entry has run yet.
 */
const loadExample = (pi: ShellExtensionApi): Example => {
	const disposers: Disposer[] = [];
	let api: ShellApi | undefined;
	let state: ExampleState | undefined;

	pi.on("session_start", () => {
		const shell = createShellApi({ owner: OWNER, contract: CONTRACT_VERSION });
		const own: ExampleState = { toggle: "on", presses: 0 };

		disposers.push(
			shell.toolDesigns.register({
				tool: "bash",
				id: DESIGN_ID,
				name: PLUGIN_NAME,
				label: DESIGN_LABEL,
				preview: () => ({ title: `Cards · ${DESIGN_LABEL}`, sample: `${DESIGN_LABEL}: heads the bash card instead of $` }),
				apply: (lines: readonly string[], ctx) => (ctx.tool === "bash" ? bashHeading(lines) : lines),
			}),
			shell.cardStyles.register({
				id: STYLE_ID,
				label: STYLE_LABEL,
				name: PLUGIN_NAME,
				order: 1,
				// A full frame: the contract allows each callback on its own, and the bridge's projection
				// drops a partial one (reported as a defect in `./e2e.test.ts`).
				frame: {
					top: (ctx) => `╭${"─".repeat(Math.max(0, ctx.width - 2))}╮`,
					line: (ctx) => `▏ ${ctx.text}`,
					bottom: (ctx) => `╰${"─".repeat(Math.max(0, ctx.width - 2))}╯`,
				},
			}),
			shell.sections.register({
				id: SECTION_ID,
				title: SECTION_TITLE,
				name: PLUGIN_NAME,
				rowLabel: SECTION_ROW_LABEL,
				// The header's count is the LIVE design, which is the state a reload must not lose.
				meta: () => {
					const selection = shell.toolDesigns.resolve("bash");
					return selection.kind === "design" ? selection.design.label : "default";
				},
				lines: () => [
					{ label: "demo toggle", meta: own.toggle },
					{
						label: "demo presses",
						meta: String(own.presses),
						onClick: () => {
							own.presses += 1;
							shell.repaint();
						},
					},
				],
			}),
			shell.rows.register({
				id: DEMO_PROVIDER_ID,
				name: PLUGIN_NAME,
				page: { own: DEMO_PAGE },
				rows: () => exampleRows(own),
			}),
		);

		api = shell;
		state = own;
	});

	return {
		api() {
			assert.ok(api !== undefined, "the example registers from session_start, so the handle exists after start()");
			return api;
		},
		state() {
			assert.ok(state !== undefined, "and so does its own state");
			return state;
		},
		dispose() {
			for (const disposer of disposers.splice(0)) disposer();
		},
	};
};

// ---------------------------------------------------------------------------------------------
// The world: a fake host and a fake Pi, with the plugin loaded first
// ---------------------------------------------------------------------------------------------

interface World {
	host: FakeHost;
	resolvers: unknown[];
	start(): void;
	shutdown(): void;
	railLines(width?: number): string[];
}

const nativeFooter = () => {
	const lines = ["▾ FOOTER", "FOOTER row"];
	return {
		render: () => [...lines],
		cardGroups: () => ({ groups: [{ start: 0, end: lines.length }] }),
		digest: () => "footer:native",
	};
};

/** Load one plugin through its own `session_start`, then this package's entry, as Pi does. */
const createWorld = (plugin: (pi: ShellExtensionApi) => void): World => {
	const host = createFakeHost();
	const ui = host.ui as Record<string, unknown>;
	const widgets: Array<{ key: string; tui: Record<string, unknown> }> = [];
	const resolvers: unknown[] = [];
	const sessionHandlers: Array<(event: unknown, ctx: ShellSessionContext) => void> = [];
	const shutdownHandlers: Array<(event: unknown, ctx: ShellSessionContext) => void> = [];

	ui.notify = () => {};
	ui.setStatus = () => {};
	const terminal: Record<string | symbol, unknown> = { columns: 160, rows: 40, isTTY: true };
	terminal[SIDEBAR_STATE] = { active: true, parts: new Map([["footer", nativeFooter()]]) };
	const tui = { terminal, requestRender: () => {} };
	ui.setWidget = (key: string, factory: (tui: unknown, theme?: unknown) => unknown) => {
		widgets.push({ key, tui });
		factory(tui, THEME);
	};

	const pi: ShellExtensionApi = {
		on(event, handler) {
			if (event === "session_start") sessionHandlers.push(handler);
			else shutdownHandlers.push(handler);
		},
		getCommands: () => [{ name: "gentle:customize" }],
		registerToolRenderer: (resolver) => {
			resolvers.push(resolver);
		},
	};
	plugin(pi);
	shellApiExtension(pi);

	let shutDown = false;
	return {
		host,
		resolvers,
		start() {
			const context: ShellSessionContext = { hasUI: true, ui };
			for (const handler of sessionHandlers) handler({}, context);
		},
		shutdown() {
			if (shutDown) return;
			shutDown = true;
			const context: ShellSessionContext = { hasUI: true, ui };
			for (const handler of shutdownHandlers) handler({}, context);
		},
		railLines(width = 80) {
			const state = widgets[0]?.tui["terminal"] as Record<symbol, unknown> | undefined;
			const sidebar = state?.[SIDEBAR_STATE] as { parts: Map<string, { render(width: number): string[] }> } | undefined;
			return sidebar?.parts.get(SIDEBAR_RAIL_KEY)?.render(width) ?? [];
		},
	};
};

const rowLabel = (row: { label: unknown }): string => (typeof row.label === "function" ? (row.label as () => string)() : String(row.label));

// ---------------------------------------------------------------------------------------------
// The example's surfaces
// ---------------------------------------------------------------------------------------------

test("the example registers from its own session_start, and its page, design line, style and card all reach the user", () => {
	let example: Example | undefined;
	const world = createWorld((pi) => {
		example = loadExample(pi);
	});
	world.start();
	world.host.buildMenu();

	assert.ok(example !== undefined);
	// Everything the example declared is one registration on a surface of its own handle.
	assert.deepEqual(example.api().report().accepted, {
		"tool-designs": 1,
		"card-styles": 1,
		sections: 1,
		pages: 1,
		rows: 1,
	}, "one registration per surface, under the owner the plugin declared");
	assert.deepEqual(example.api().report().refused, [], "and nothing was refused");

	// Its own page, with the demo's two values and its button.
	const page = world.host.liveRows().filter((row) => row.category === DEMO_PAGE.title);
	assert.deepEqual(
		page.map(rowLabel),
		[DEMO_TOGGLE_SETTING, DEMO_TOGGLE_SETTING, DEMO_BUTTON_LABEL],
		"one page of its own, carrying a toggle pair and a button row",
	);
	assert.deepEqual(
		world.host.toggleLines().find((line) => line.startsWith(DEMO_TOGGLE_SETTING)),
		`${DEMO_TOGGLE_SETTING} ● on ○ off`,
		"the demo toggle starts on the value its own state holds",
	);

	// Its design line, its style value, and the rail card.
	assert.deepEqual(
		world.host.toggleLines().find((line) => line.startsWith("Card bash")),
		`Card bash ● default ○ ${DESIGN_LABEL}`,
		"the design is a value of the tool's own line, and default is current until the user picks",
	);
	assert.equal(world.host.liveRows().filter((row) => row.choice?.value === STYLE_LABEL).length, 1, "its style is one value on the style line");
	assert.ok(
		snapshotProviders().some((provider) => provider.owner === OWNER && provider.id === DEMO_PROVIDER_ID),
		"its provider is the one the host built the page from",
	);

	const rail = world.railLines();
	const heading = rail.find((line) => line.includes(`▾ ${SECTION_TITLE}`));
	assert.ok(heading !== undefined, `its section reached the rail: ${rail.join(" | ")}`);
	assert.match(heading, /default/u, "and reports the live design, which nobody has selected yet");
	assert.ok(rail.some((line) => line.includes("demo toggle") && line.includes("on")), "its own state is painted on the card");
});

test("installing the example changes no rendering until the user picks the design", () => {
	const world = createWorld((pi) => void loadExample(pi));
	world.start();
	world.host.buildMenu();

	// Pi resolves renderers ONCE per card, so this object is the card the user is looking at.
	const resolved = resolveBash(world);
	assert.notEqual(resolved, undefined, "the tool's card is wrapped, because a design claims it");
	assert.deepEqual(renderCall(resolved), BASH_CARD, "with no selection the host's rows come back byte for byte");
});

test("choosing the design repaints the card already drawn, and choosing default puts the host's card back", async () => {
	const world = createWorld((pi) => void loadExample(pi));
	world.start();
	world.host.buildMenu();
	const resolved = resolveBash(world);
	assert.deepEqual(renderCall(resolved), BASH_CARD, "built with nothing selected");

	await world.host.pressRow((row) => row.choice?.value === DESIGN_LABEL);
	assert.deepEqual(renderCall(resolved), DESIGNED_BASH_CARD, "the SAME card now shows the selected design");

	await world.host.pressRow((row) => row.choice?.setting === "Card bash" && row.choice?.value === "default");
	assert.deepEqual(renderCall(resolved), BASH_CARD, "deselecting brings the host's rows back");
});

test("the section follows the live design, and a press persists before the next render paints it", async () => {
	let example: Example | undefined;
	const world = createWorld((pi) => {
		example = loadExample(pi);
	});
	world.start();
	world.host.buildMenu();
	assert.ok(example !== undefined);
	assert.equal(example.state().toggle, "on", "the example's own state starts on its default");

	await world.host.pressRow((row) => row.choice?.value === DESIGN_LABEL);
	assert.match(
		world.railLines().find((line) => line.includes(`▾ ${SECTION_TITLE}`)) ?? "",
		new RegExp(DESIGN_LABEL, "u"),
		"the header's count is the value the user just picked",
	);

	await world.host.pressRow((row) => rowLabel(row) === DEMO_TOGGLE_SETTING && row.choice?.value === "off");
	assert.equal(example.state().toggle, "off", "the press persisted into the example's own state");
	assert.deepEqual(
		world.host.toggleLines().find((line) => line.startsWith(DEMO_TOGGLE_SETTING)),
		`${DEMO_TOGGLE_SETTING} ○ on ● off`,
		"and the same menu repaints onto it",
	);

	await world.host.pressRow((row) => rowLabel(row) === DEMO_BUTTON_LABEL);
	assert.equal(example.state().presses, 1, "the button ran the plugin's action once");
	assert.match(
		world.railLines().find((line) => line.includes("demo presses")) ?? "",
		/1/u,
		"and the card paints the live count, not a snapshot taken at registration",
	);
});

test("disposing the example's handles leaves neither surface behind", () => {
	let example: Example | undefined;
	const world = createWorld((pi) => {
		example = loadExample(pi);
	});
	world.start();
	world.host.buildMenu();
	assert.ok(world.host.rendered().includes(DEMO_BUTTON_LABEL), "the page is on the menu");
	assert.ok(world.railLines().some((line) => line.includes(SECTION_TITLE)), "and the card is on the rail");
	assert.ok(example !== undefined);

	example.dispose();

	assert.equal(
		snapshotProviders().some((provider) => provider.owner === OWNER),
		false,
		"the example's provider is withdrawn, so its page and design line are gone",
	);
	assert.deepEqual(renderSections({ theme: "", width: 40 }), [], "and its section is gone from the render");
	assert.equal(
		world.railLines().some((line) => line.includes(SECTION_TITLE)),
		false,
		"which the rail paints on its next frame, with no reinstall",
	);
});

// ---------------------------------------------------------------------------------------------
// The host's card, and the resolver Pi hands us
// ---------------------------------------------------------------------------------------------

/** The four rows the host's quiet bash card draws, ANSI and padding included. */
const BASH_CARD = [
	"╭─ ✿ bash card ───────────── ctrl+o ╮",
	"│ \u001b[36m$ ls -la\u001b[0m                ",
	"│ total 4                           ",
	"╰───────────────────────────────────╯",
];

/** `BASH_CARD` with only the prompt rewritten: what the example's own `apply` draws. */
const DESIGNED_BASH_CARD = [BASH_CARD[0] ?? "", (BASH_CARD[1] ?? "").replace("$ ", "bash "), BASH_CARD[2] ?? "", BASH_CARD[3] ?? ""];

interface Renderers {
	renderShell?: unknown;
	renderCall?: unknown;
	renderResult?: unknown;
	[member: string]: unknown;
}

const bashRenderers = (): Renderers => ({
	renderShell: "default",
	renderCall: () => ({ render: (_width: number) => [...BASH_CARD] }),
	renderResult: () => ({ render: (_width: number) => ["╭─ ✿ bash ─╮", "│ done", "╰──────────╯"] }),
});

/** What Pi does once per card: ask the ONE resolver the entry registered for this tool's renderers. */
const resolveBash = (world: World): Renderers => {
	const resolver = world.resolvers[0];
	assert.equal(typeof resolver, "function", "the session entry registered the ONE tool-renderer resolver");
	return (resolver as (tool: string, next: () => Renderers) => Renderers)("bash", bashRenderers);
};

/** Call the call renderer the way Pi does, and render the component it answers. */
function renderCall(renderers: Renderers): string[] {
	const renderer = renderers["renderCall"];
	assert.equal(typeof renderer, "function", "the host's call renderer is carried over");
	const component = (renderer as (args: unknown, theme: unknown, ctx: unknown) => { render(width: number): string[] })(
		{ command: "ls -la" },
		THEME,
		{ args: { command: "ls -la" } },
	);
	return component.render(80);
}
