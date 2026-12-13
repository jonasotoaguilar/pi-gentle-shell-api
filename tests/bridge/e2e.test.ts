// The whole surface, end to end, through the session entry (S2, S3, S8, S5).
//
// Ported from `odd-worktree/tests/shell-api/e2e.test.ts` (12e9b9a), from the entry-level case of
// `odd-worktree/tests/shell-api/api.test.ts` (`a plugin that registers from session_start renders its
// section and its Sections toggle`), and extended with the two cross-unit cases T24 exists for: the
// old `odd-worktree` bridge beside this one (S3) and the visible-name collisions the original left
// unguarded (S5).
//
// Unlike every backend suite, nothing here reaches into a backend: the assertion is always what the
// USER sees — the page a row is on, the card the rail paints, the value on a style line, the value a
// design line carries, and what `resolve` answers after a press. `createShellApi({ owner })` is the
// only write entry and `shellApiExtension(pi)` the only arming entry, so a passing file is a consumer
// install, not an internal one.
//
// ## What v2 answers differently, per ported case
//
// - `two providers reach one menu build through registerRows, in subscription order` — the order is
//   the contract's `(order, owner, id)`, never subscription order: a reload that reorders module
//   evaluation must not reorder the menu. The case keeps the oracle's claim (two providers, one
//   build) and asserts the deterministic answer instead.
// - `a throwing provider loses only its rows…` — the record is the contract's `RowProviderFailure`
//   (`owner`, `provider`, `detail`) instead of the oracle's `providerId`/`message`/`rowsDropped`,
//   because v2 keys a provider by `(owner, id)` and a bare id is no longer an identity.
// - `row placement survives the real entry` — `{ after }` names a provider id on the SAME page, and
//   `placement` is registration data on the provider (v2) instead of a per-row field.
// - `S8 end to end: action persists first and the repaint shows the new bullet` — the oracle persisted
//   through its own `createStore`. A v2 plugin has no store surface (reported as a defect in
//   `./api.test.ts`), so the state lives in the example's own closure: what is ported is the ONE
//   ordering claim, that the action writes before the host repaints and the same menu shows it.
//
// ## Deliberately NOT ported, and why
//
// - `the hook registry is preferred through the entry` and `the hook backend orders by S2…`: T17
//   established that this host has no customize row-provider registry (0 hits for the symbol, no name
//   variant, absent from its history), so there is no second backend to prefer. Logged as L18.
// - `Array.prototype.map identity survives success, a throwing factory and a non-row array`: asserted
//   by `tests/bridge/capture.test.ts` at the backend level, three cases, and the entry adds no second
//   wrapper between them — repeating it would test the same function twice.
// - `two session_start events through the entry arm once: one injection, one invalidate`: asserted by
//   `tests/bridge/extension.test.ts` (`two session_start events with UI arm once and inject once`) and
//   `tests/bridge/arm.test.ts` (one wrapper across two arms).
// - `createStore writes atomically under the real config-home override` and `a malformed store file
//   falls back…`: the per-owner store is `tests/contract/store.test.ts` (9 cases, atomic write and
//   read-only repair included). The oracle's `createStore(pluginId)` has no v2 equivalent on the
//   handle at all, which is the defect `./api.test.ts` reports.
// - `the public entry exports exactly the contract surface…` and `the documented values and types are
//   reachable…`: ported in `./api.test.ts`, where the surface lives.
//
// ## RED evidence
//
// The ported cases pin behaviour that already existed and was green; there was no honest failing-first
// cycle to run for the ports. They are not vacuous: the file was re-run against a copied source tree
// with (a) `disableCaptureBackend()` removed from `disposeSession` and (b) `installToolDesignRows()`
// removed from `installDesignWirings`, and the observed failures are in the task report.
//
// The three cases at the end of this file were written RED first, against the three defects just below
// (`a host that paints its own Card style line keeps ONE line…`, `a host with no Card style line of its
// own still reaches the switch…`, `a card style declaring one frame callback is still a selectable
// value…`). Their observed failures are in the same report.
//
// ## Three defects this file used to assert around, now fixed and pinned here
//
// - A card style declaring only SOME of `frame.top/line/bottom` — which `CardStyleFrame` allows
//   ("Each one is optional on its own") — was dropped by the bridge's projection
//   (`src/bridge/bus.ts` `readFrame` required all three), so it never reached the style line and could
//   never be selected. `readFrame` now reads each callback on its own terms; the last case below selects
//   a `line`-only style through the whole entry. The contract's own answer stays
//   `tests/contract/card-styles.test.ts`.
// - `extendCardStyleLine` had no production caller, so the host's own `Card style` line was never
//   extended and the bridge's `API card style` fallback was what the user always got. The capture
//   backend's build path now extends it (reversibly: a factory that throws restores the host's array),
//   which is why the cases below assert the value on the host's own line.
// - `installCardStyleSwitchRows()` registered a provider on the host's own `Cards` page under the host's
//   own setting name (`CARD_STYLE_SWITCH_SETTING = "Card style"`), so a host that already painted that
//   line rendered two lines (or one line with every value twice) for ONE choice — while the module's own
//   doc explains why that line must not be a provider. The rule now lives in `card-style-rows`: the
//   switch is registered only while the last build could not locate the host's own line, and the cases
//   below pin both halves (with the host's line, and without it).

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
	SHELL_API_ROWS_OWNER,
	SIDEBAR_RAIL_KEY,
	V1_BRIDGE_API_SLOT,
	V1_BRIDGE_CAPTURE_MARKER,
	armShellApi,
	disableCaptureBackend,
	disableSidebarBackend,
	getCaptureDiagnostics,
	getRowNameRejections,
	getSidebarDiagnostics,
	oldBridgeNotice,
	oldBridgeOn,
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
	snapshotCardStyles,
	snapshotProviders,
} from "../../src/bridge/index.ts";
import { resetBridgeArmStateForTests } from "../../src/bridge/extension.ts";
import { resetBridgeBusStateForTests } from "../../src/bridge/bus.ts";
import { resetRepaintForTests } from "../../src/bridge/repaint.ts";
import { resetRowNameRejectionsForTests } from "../../src/bridge/row-names.ts";
import { resetNoticesForTests, snapshotNotices } from "../../src/bridge/notices.ts";
import { resetPresenceForTests } from "../../src/bridge/presence.ts";
import { resetSharedSectionsPreviewForTests } from "../../src/bridge/sections-preview.ts";
import { buildRows, CONTRACT_VERSION, createShellApi, SELECTION_STORE, SHELL_API } from "../../src/contract/index.ts";
import type { Row, RowContext, ToolDesignInput } from "../../src/contract/index.ts";
import type { ShellExtensionApi, ShellSessionContext } from "../../src/bridge/host-types.ts";
import { createFakeHost, type FakeHost, type FakeRow } from "./fake-host.ts";

/** The contract registry and the two process-wide slots a session owns. */
const SIDEBAR_STATE: symbol = Symbol.for("gentle-pi.experimental-sidebar.state");
const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

/** The owner every plugin in this file registers under, unless a case needs a second one. */
const OWNER = "acme";
const OTHER = "zeta";

/** The theme Pi hands a widget factory; only the roles a section header paints are read. */
const THEME = { fg: (_role: string, text: string) => text, bold: (text: string) => text };

let configHome: string;
let previousConfigHome: string | undefined;

test.before(() => {
	configHome = mkdtempSync(join(tmpdir(), "pi-gentle-shell-api-e2e-"));
	previousConfigHome = process.env.GENTLE_PI_CONFIG_HOME;
	process.env.GENTLE_PI_CONFIG_HOME = configHome;
});

test.after(() => {
	if (previousConfigHome === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
	else process.env.GENTLE_PI_CONFIG_HOME = previousConfigHome;
	rmSync(configHome, { recursive: true, force: true });
});

function resetWorldState(): void {
	delete holder()[SHELL_API];
	delete holder()[SELECTION_STORE];
	delete holder()[V1_BRIDGE_API_SLOT];
	resetBridgeArmStateForTests();
	resetBridgeBusStateForTests();
	resetRepaintForTests();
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
	resetRowNameRejectionsForTests();
	disableCaptureBackend();
	disableSidebarBackend();
}

test.beforeEach(() => {
	rmSync(join(configHome, "gentle-shell"), { recursive: true, force: true });
	resetWorldState();
});

test.afterEach(() => {
	disableCaptureBackend();
	disableSidebarBackend();
	delete holder()[SHELL_API];
	delete holder()[SELECTION_STORE];
	delete holder()[V1_BRIDGE_API_SLOT];
});

// ---------------------------------------------------------------------------------------------
// The world: a fake host, a fake Pi, and the surfaces the entry touches
// ---------------------------------------------------------------------------------------------

const shell = (owner: string = OWNER) => createShellApi({ owner, contract: CONTRACT_VERSION });

/** The rows in, the rows out: what a design applies. */
const apply = (lines: readonly string[]): readonly string[] => [...lines];

const preview = () => ({ title: "Cards · value", sample: "what this value paints" });

const fullFrame = {
	top: (ctx: { width: number }) => `╭${"─".repeat(Math.max(0, ctx.width - 2))}╮`,
	line: (ctx: { text: string }) => `▏ ${ctx.text}`,
	bottom: (ctx: { width: number }) => `╰${"─".repeat(Math.max(0, ctx.width - 2))}╯`,
};

/** The host's own `Card style` rows, shaped the way the real host pushes them. */
const hostStyleRow = (value: "neon" | "float"): FakeRow => ({
	category: "Cards",
	label: () => `Card style: ${value}`,
	preview: () => ({ title: `Cards · ${value}`, sample: `${value} chrome + prompt` }),
	action: () => {},
	choice: { setting: "Card style", value, current: () => value === "float", hint: "How conversation cards are drawn" },
});

/** The rail one of the host's own parts renders. */
const nativeRail = (title: string) => {
	const lines = [`▾ ${title}`, `${title} row`];
	return {
		render: () => [...lines],
		cardGroups: () => ({ groups: [{ start: 0, end: lines.length }] }),
		digest: () => `${title.toLowerCase()}:native`,
	};
};

interface WidgetHandout {
	key: string;
	tui: Record<string, unknown>;
}

interface WorldOptions {
	/** A host the test re-uses: two copies of this package share the object Pi rebuilt. */
	host?: FakeHost;
	/** The host's own menu rows; the default is the fake host's four. */
	hostRows?: FakeRow[];
	/** `none` models a host that has not published its rail state yet. */
	rail?: "published" | "none";
	/** `false` models a host with no `setStatus` seam. */
	setStatus?: boolean;
	/** Runs before the entry's own `session_start`, as a plugin that loaded first does. */
	onSessionStart?: (ctx: ShellSessionContext) => void;
}

interface World {
	host: FakeHost;
	ui: Record<string, unknown>;
	warnings: string[];
	statuses: Array<{ key: string; text?: string }>;
	resolvers: unknown[];
	widgets: WidgetHandout[];
	start(): void;
	shutdown(): void;
	/** The lines the rail's section contributor draws, as the layout asks for them. */
	railLines(width?: number): string[];
	/** How many rows on the whole menu carry this choice value (0, 1, or a collision). */
	valuesNamed(value: string): number;
}

const worlds: World[] = [];

const fakeTerminal = (published: boolean): Record<string | symbol, unknown> => {
	const terminal: Record<string | symbol, unknown> = { columns: 160, rows: 40, isTTY: true };
	if (published) {
		terminal[SIDEBAR_STATE] = { active: true, parts: new Map([["footer", nativeRail("FOOTER")]]) };
	}
	return terminal;
};

const createWorld = (options: WorldOptions = {}): World => {
	const host = options.host ?? createFakeHost(options.hostRows === undefined ? {} : { rows: options.hostRows });
	const ui = host.ui as Record<string, unknown>;
	const warnings: string[] = [];
	const statuses: Array<{ key: string; text?: string }> = [];
	const resolvers: unknown[] = [];
	const widgets: WidgetHandout[] = [];
	const sessionHandlers: Array<(event: unknown, ctx: ShellSessionContext) => void> = [];
	const shutdownHandlers: Array<(event: unknown, ctx: ShellSessionContext) => void> = [];

	ui.notify = (message: string, level?: string) => {
		warnings.push(`${level ?? "info"}: ${message}`);
	};
	if (options.setStatus !== false) {
		ui.setStatus = (key: string, text?: string) => {
			statuses.push(text === undefined ? { key } : { key, text });
		};
	}
	// Pi's one documented hand-out of a `tui` (`dist/core/extensions/types.d.ts:118-121`).
	const terminal = fakeTerminal(options.rail !== "none");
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
	shellApiExtension(pi);

	let shutDown = false;
	const world: World = {
		host,
		ui,
		warnings,
		statuses,
		resolvers,
		widgets,
		start() {
			const context: ShellSessionContext = { hasUI: true, ui };
			// A plugin that loaded before this package registers from its own handler first.
			options.onSessionStart?.(context);
			for (const handler of sessionHandlers) handler({}, context);
		},
		shutdown() {
			if (shutDown) return;
			shutDown = true;
			const context: ShellSessionContext = { hasUI: true, ui };
			for (const handler of shutdownHandlers) handler({}, context);
		},
		railLines(width = 80) {
			const handout = widgets[0];
			const state = handout?.tui["terminal"] as Record<symbol, unknown> | undefined;
			const sidebar = state?.[SIDEBAR_STATE] as { parts: Map<string, { render(width: number): string[] }> } | undefined;
			return sidebar?.parts.get(SIDEBAR_RAIL_KEY)?.render(width) ?? [];
		},
		valuesNamed(value: string) {
			return host.liveRows().filter((row) => row.choice?.value === value).length;
		},
	};
	worlds.push(world);
	return world;
};

test.afterEach(() => {
	for (const world of worlds.splice(0)) world.shutdown();
});

/** Two consecutive rows of one setting: what the host's renderer coalesces into one line. */
const togglePair = (setting: string, current: () => string, set: (value: string) => void): Row[] =>
	["activity", "output"].map((value) => ({
		label: setting,
		choice: { setting, value, current: () => current() === value },
		preview: () => ({ title: `${setting} · ${value}`, sample: `${setting}: ${value}` }),
		action: () => set(value),
	}));

const rowContext = (): RowContext => ({ theme: undefined, configHome });

// ---------------------------------------------------------------------------------------------
// The whole surface, end to end (S2, S8)
// ---------------------------------------------------------------------------------------------

test("one plugin's whole surface reaches the user: its page, its rail card, the style line and both design lines", async () => {
	let stored = "activity";
	const api = shell();
	api.rows.register({
		id: "banner-source",
		name: "Banner",
		page: { own: { id: "loon", title: "LOON" } },
		rows: () => togglePair("Banner source", () => stored, (value) => (stored = value)),
	});
	api.sections.register({ id: "music", title: "MUSIC", meta: () => "1 playing", lines: () => ["track  one"] });
	api.cardStyles.register({ id: "plain", label: "plain", frame: fullFrame });
	api.toolDesigns.register({ tool: "bash", id: "bash-heading", label: "bash heading", preview, apply });
	api.messageDesigns.register({ customType: "gentle-pi.exploration-budget", id: "budget", label: "budget", preview, apply });

	const world = createWorld({
		hostRows: [...createFakeHost().liveRows(), hostStyleRow("neon"), hostStyleRow("float")],
	});
	const hostCustom = world.ui.custom;
	world.start();
	world.host.buildMenu();

	// 1. The rows: the plugin's own page is a new page, and the host's own pages keep their rows.
	const pages = world.host.liveRows().map((row) => row.category);
	assert.ok(pages.includes("LOON"), `the plugin's page is on the menu: ${pages.join(", ")}`);
	assert.deepEqual(
		world.host.liveRows().filter((row) => row.category === "LOON").map((row) => row.choice?.setting),
		["Banner source", "Banner source"],
		"both values of its one setting line are on that page",
	);
	assert.deepEqual(world.host.rendered().slice(0, 4), ["Card bash: builtin", "Card output: builtin", "Banner: builtin", "Layout: builtin"], "the host's own rows come first, untouched");
	assert.deepEqual(world.host.toggleLines().find((line) => line.startsWith("Banner source")), "Banner source ● activity ○ output");

	// 2. The rail card, drawn by the host's own frame from the contributor it paints.
	const rail = world.railLines();
	const heading = rail.find((line) => line.includes("▾ MUSIC"));
	assert.ok(heading !== undefined, `the section reached the rail: ${rail.join(" | ")}`);
	assert.match(heading, /1 playing/u, "meta() is the right-aligned count on the header");
	assert.ok(rail.includes("track  one"), "and lines() is the body");

	// 3. The style line: the plugin's value appears exactly once and is selectable.
	assert.equal(world.valuesNamed("plain"), 1, "one value named plain on the style line");
	assert.equal(api.cardStyles.resolve().kind, "native", "nothing is selected until the user picks");
	await world.host.pressRow((row) => row.choice?.value === "plain");
	const selection = api.cardStyles.resolve();
	assert.equal(selection.kind, "design", "pressing the value selects the style the host repaints with");
	assert.equal(selection.kind === "design" ? selection.style.id : "", "plain", "and the style it selected is the plugin's own");

	// 4. Both design lines, and what a press on each one answers.
	assert.equal(world.valuesNamed("bash heading"), 1, "the tool design's value is on its line, once");
	await world.host.pressRow((row) => row.choice?.value === "bash heading");
	assert.equal(api.toolDesigns.resolve("bash").kind, "design");
	await world.host.pressRow((row) => row.choice?.value === "budget");
	assert.equal(api.messageDesigns.resolve("gentle-pi.exploration-budget").kind, "design");
	const designLines = world.host.toggleLines();
	assert.ok(designLines.some((line) => line.startsWith("Card bash")), "the tool design line is named the way the host names its lines");
	assert.ok(designLines.some((line) => line.startsWith("Message exploration budget")));

	// 5. Shutdown puts the host back, exactly.
	const painted = world.statuses.filter((entry) => entry.text !== undefined);
	world.shutdown();
	assert.equal(world.ui.custom, hostCustom, "the exact function the host had, not a copy of it");
	assert.equal(getCaptureDiagnostics().armedTargets, 0, "the row interception is withdrawn");
	assert.equal(getSidebarDiagnostics().interceptedMaps, 0, "the rail map's own methods are restored");
	const cleared = new Set(world.statuses.filter((entry) => entry.text === undefined).map((entry) => entry.key));
	for (const entry of painted) assert.ok(cleared.has(entry.key), `the status line ${entry.key} was cleared`);
	// What the SESSION installed is withdrawn; the plugin's own registrations belong to the plugin, so
	// they stay in the contract's registry and simply cannot reach a menu any more.
	assert.equal(
		snapshotProviders().some((provider) => provider.owner === SHELL_API_ROWS_OWNER),
		false,
		"the package's own session surfaces are withdrawn",
	);
	// A menu built after the shutdown is the host's own: the wrapper is gone, so nothing is injected.
	const laterHost = createFakeHost();
	laterHost.buildMenu();
	assert.equal(laterHost.rendered().includes("Banner source"), false, "no row is injected into a menu built after shutdown");
});

test("choosing the host's own value on a design line puts the host's card back", async () => {
	const api = shell();
	api.toolDesigns.register({ tool: "bash", id: "bash-heading", label: "bash heading", preview, apply });
	const world = createWorld();
	world.start();
	world.host.buildMenu();

	await world.host.pressRow((row) => row.choice?.value === "bash heading");
	assert.equal(api.toolDesigns.resolve("bash").kind, "design");
	await world.host.pressRow((row) => row.choice?.setting === "Card bash" && row.choice?.value === "default");
	assert.deepEqual(api.toolDesigns.resolve("bash"), { kind: "native" }, "the reserved value means the host's own card, never a design");
	assert.deepEqual(world.host.toggleLines().find((line) => line.startsWith("Card bash")), "Card bash ● default ○ bash heading", "one bullet, on the value the user picked");
});

// ---------------------------------------------------------------------------------------------
// Ported: the menu's order, a throwing provider, placement, and the press/repaint pair
// ---------------------------------------------------------------------------------------------

test("two owners' providers on one page keep the contract's order, never the load order", () => {
	// The second owner loads first: a reload reorders module evaluation, and the menu must not move.
	const zeta = shell(OTHER);
	zeta.rows.register({
		id: "zeta.rows",
		page: { host: "Cards" },
		rows: () => [{ label: "Zeta row", preview, action: () => {} }],
	});
	const acme = shell(OWNER);
	acme.rows.register({
		id: "acme.rows",
		page: { host: "Cards" },
		order: 1,
		rows: () => [{ label: "Acme row", preview, action: () => {} }],
	});
	// A finite `order` still comes first: registration data outranks the owner tie-break.
	const early = shell("alpha");
	early.rows.register({
		id: "alpha.rows",
		page: { host: "Cards" },
		order: 0,
		rows: () => [{ label: "Alpha row", preview, action: () => {} }],
	});

	const world = createWorld();
	world.start();
	world.host.buildMenu();

	// The host's own four rows keep their places; the three blocks land at the end of that page, in the
	// contract's order (`order` first, then owner).
	const added = world.host.rendered().filter((label) => label.endsWith(" row") && label !== "Card output: builtin");
	assert.deepEqual(added, ["Alpha row", "Acme row", "Zeta row"], "order, then owner: the load order decided nothing");
	assert.deepEqual(
		world.host.liveRows().filter((row) => row.label === "Zeta row" || row.label === "Acme row" || row.label === "Alpha row").map((row) => row.category),
		["Cards", "Cards", "Cards"],
		"all three draw into the host's own page",
	);
});

test("a throwing provider loses only its rows, and the failure names its owner and its provider", () => {
	const api = shell();
	api.rows.register({ id: "before", page: { host: "Cards" }, rows: () => [{ label: "Before ok", preview, action: () => {} }] });
	api.rows.register({
		id: "boom",
		page: { host: "Cards" },
		rows: () => {
			throw new Error("e2e provider exploded");
		},
	});
	api.rows.register({ id: "after", page: { host: "Cards" }, rows: () => [{ label: "After ok", preview, action: () => {} }] });

	const world = createWorld();
	world.start();
	world.host.buildMenu();

	const rendered = world.host.rendered();
	assert.deepEqual(
		rendered.filter((label) => ["Before ok", "After ok"].includes(label)),
		// Blocks on one page are ordered by `(order, owner, id)`, never by declaration order, so
		// `after` draws before `before` — deterministic, and it is what a reload must not change.
		["After ok", "Before ok"],
		"the menu still renders, and only the broken block is gone",
	);
	const failures = getCaptureDiagnostics().lastFailures;
	assert.equal(failures.length, 1, "the frame records the one failure");
	assert.deepEqual(
		failures.map((failure) => [failure.owner, failure.provider, failure.detail]),
		[[OWNER, "boom", "e2e provider exploded"]],
		"the record names the (owner, id) pair, so two owners' `boom` can be told apart",
	);
});

test("row placement survives the real entry: start and after land inside the page", () => {
	const api = shell();
	api.rows.register({
		id: "loon.top",
		page: { host: "Cards" },
		placement: "start",
		rows: () => [{ label: "Loon top", preview, action: () => {} }],
	});
	api.rows.register({
		id: "loon.next",
		page: { host: "Cards" },
		placement: { after: "loon.top" },
		rows: () => [{ label: "Loon next", preview, action: () => {} }],
	});

	const world = createWorld();
	world.start();
	world.host.buildMenu();

	const rows = world.host.rendered();
	assert.deepEqual(rows.slice(0, 2), ["Loon top", "Loon next"], "start is before the page's first host row");
	assert.deepEqual(
		rows.slice(2, 6),
		["Card bash: builtin", "Card output: builtin", "Banner: builtin", "Layout: builtin"],
		"and the host's own rows keep their place behind the placed block",
	);
});

test("a row's action persists first, and the same menu repaints onto the new bullet", async () => {
	let stored = "activity";
	const api = shell();
	api.rows.register({
		id: "loon.banner-source",
		page: { host: "Banner" },
		rows: () => togglePair("Loon banner source", () => stored, (value) => (stored = value)),
	});

	const world = createWorld();
	world.start();
	world.host.buildMenu();
	const line = () => world.host.toggleLines().find((entry) => entry.startsWith("Loon banner source"));
	assert.deepEqual(line(), "Loon banner source ● activity ○ output");

	await world.host.pressRow((row) => row.choice?.value === "output");

	assert.equal(stored, "output", "the action persisted before the host repainted");
	assert.deepEqual(line(), "Loon banner source ○ activity ● output", "the same menu repaints onto the new value");
	assert.equal(world.host.factoryCallCount(), 1, "no second menu build was needed");
});

test("a plugin that registers from its own session_start reaches the page, the rail and the Sections toggle", () => {
	const world = createWorld({
		onSessionStart: () => {
			const api = shell();
			api.rows.register({
				id: "banner-source",
				page: { host: "Cards" },
				rows: () => [{ label: "Loon banner source", preview, action: () => {} }],
			});
			api.sections.register({ id: "music", title: "MUSIC", lines: () => ["track  one"] });
		},
	});

	world.start();
	world.host.buildMenu();

	assert.ok(world.host.rendered().includes("Loon banner source"), "the provider's rows reached the menu");
	assert.ok(world.railLines().some((line) => line.includes("▾ MUSIC")), "the section reached the rail");
	const toggle = world.host.toggleLines().find((line) => line.startsWith("music"));
	assert.deepEqual(toggle, "music ● shown ○ hidden", "and its toggle reached the Sections page, with no row written by the plugin");
});

// ---------------------------------------------------------------------------------------------
// The old odd-worktree bridge: detected and reported, never fought (S3)
// ---------------------------------------------------------------------------------------------

/** A ui the v1 bridge already armed: its wrapper is the live `custom`, and its own marker names it. */
const v1ArmedHost = (host: FakeHost): { wrapper: unknown } => {
	const hostCustom = host.ui.custom as (factory: unknown, theme: unknown, ...rest: unknown[]) => unknown;
	const wrapper = (factory: unknown, theme: unknown, ...rest: unknown[]) => hostCustom(factory, theme, ...rest);
	host.ui.custom = wrapper;
	Object.defineProperty(host.ui, V1_BRIDGE_CAPTURE_MARKER, { value: wrapper, enumerable: false, configurable: true });
	return { wrapper };
};

test("an old v1 bridge already wrapping custom costs this package its rows and nothing else", () => {
	const host = createFakeHost();
	const { wrapper } = v1ArmedHost(host);
	const api = shell();
	api.rows.register({ id: "not-a-second-copy", page: { host: "Cards" }, rows: () => [{ label: "Not a second copy", preview, action: () => {} }] });

	const world = createWorld({ host });
	assert.equal(oldBridgeOn(world.ui), "wrapped", "the live v1 wrapper is recognised BEFORE anything is armed");
	world.start();

	assert.equal(world.ui.custom, wrapper, "the old bridge's wrapper is left exactly where it was");
	assert.equal(getCaptureDiagnostics().armedTargets, 0, "nothing of ours wrapped anything");
	world.host.buildMenu();
	assert.equal(world.host.rendered().includes("Not a second copy"), false, "no row is drawn twice into one menu");

	// The rest of the session still installs: the notice names what is off, and the surfaces reached
	// through other seams keep working instead of being sacrificed with the rows.
	assert.ok(
		world.warnings.includes(`warning: ${oldBridgeNotice("wrapped")}`),
		`the coexistence is reported verbatim to the user: ${world.warnings.join(" | ")}`,
	);
	assert.equal(getSidebarDiagnostics().interceptedMaps, 1, "the rail is still reached");
	assert.equal(world.resolvers.length, 1, "the ONE tool-design resolver is still registered");
	assert.ok(world.statuses.length > 0, "and the INTEGRATIONS lines are still painted");
});

test("an old v1 bridge that is loaded but not wrapping this ui is reported, and this package arms beside it", () => {
	const v1Api = { schema: "odd-worktree/shell-api", version: 1 };
	holder()[V1_BRIDGE_API_SLOT] = v1Api;
	const api = shell();
	api.rows.register({ id: "armed-beside", page: { host: "Cards" }, rows: () => [{ label: "Armed beside", preview, action: () => {} }] });

	const world = createWorld();
	assert.equal(oldBridgeOn(world.ui), "loaded", "the published v1 object is the other evidence");
	world.start();

	assert.equal(holder()[V1_BRIDGE_API_SLOT], v1Api, "the v1 object is left exactly as it was: this package does not clear another's slot");
	assert.equal(getCaptureDiagnostics().armedTargets, 1, "and the rows are armed, because the target is not wrapped");
	assert.ok(
		world.warnings.includes(`warning: ${oldBridgeNotice("loaded")}`),
		`the coexistence is reported once: ${world.warnings.join(" | ")}`,
	);
	assert.equal(world.warnings.filter((warning) => warning.includes("odd-worktree")).length, 1, "delivered once, not per event");

	world.host.buildMenu();
	assert.ok(world.host.rendered().includes("Armed beside"), "both packages' rows can appear in one session");
});

// ---------------------------------------------------------------------------------------------
// Host-reserved names and visible-name collisions (S5)
// ---------------------------------------------------------------------------------------------

test("two owners may print one visible name: sections and pages are disambiguated, a duplicate design value is refused", () => {
	const acme = shell(OWNER);
	const zeta = shell(OTHER);
	acme.sections.register({ id: "music", title: "MUSIC", lines: () => ["acme row"] });
	zeta.sections.register({ id: "music", title: "MUSIC", lines: () => ["zeta row"] });
	acme.rows.register({ id: "loon", page: { own: { id: "loon", title: "LOON" } }, rows: () => [{ label: "Acme loon", preview, action: () => {} }] });
	zeta.rows.register({ id: "loon", page: { own: { id: "loon", title: "LOON" } }, rows: () => [{ label: "Zeta loon", preview, action: () => {} }] });

	// Two owners, one label, one page: both rows stay (a label is UI text, identity is `(owner, id)`).
	acme.rows.register({ id: "same", page: { host: "Cards" }, rows: () => [{ label: "Same label", preview, action: () => {} }] });
	zeta.rows.register({ id: "same", page: { host: "Cards" }, rows: () => [{ label: "Same label", preview, action: () => {} }] });

	// Two owners, one value name on one switch: the second is REFUSED, never printed twice.
	acme.cardStyles.register({ id: "cute", label: "cute", frame: fullFrame });
	zeta.cardStyles.register({ id: "cute", label: "cute", frame: fullFrame });
	acme.toolDesigns.register({ line: "cards", tools: ["read"], id: "acme.read", label: "reads", preview, apply });
	zeta.toolDesigns.register({ line: "cards", tools: ["grep"], id: "zeta.grep", label: "reads", preview, apply });

	const world = createWorld();
	world.start();
	world.host.buildMenu();

	// Sections: two cards, the second carrying its owner, and each its own body.
	const headings = world.railLines().filter((line) => line.includes("MUSIC"));
	assert.equal(headings.length, 2, `two owners' same title renders two cards: ${world.railLines().join(" | ")}`);
	assert.equal(headings[0]?.includes("·"), false, "the owner that sorts first keeps the plain name");
	assert.match(headings[1] ?? "", /MUSIC\s+·\s+zeta/iu, "the other reads its own owner, so no heading is printed twice unchanged");
	assert.ok(world.railLines().includes("acme row") && world.railLines().includes("zeta row"), "and both bodies survive");

	// Pages: two owned pages with one title, the second disambiguated, each with its own rows.
	const pages = world.host.liveRows().map((row) => row.category);
	assert.ok(pages.includes("LOON"), `the plain page title is kept by one owner: ${pages.join(", ")}`);
	assert.ok(pages.some((page) => typeof page === "string" && /LOON\s+·\s+zeta/u.test(page)), "the other owner's page carries its owner");
	assert.ok(world.host.rendered().includes("Acme loon") && world.host.rendered().includes("Zeta loon"), "both rows draw, on their own pages");

	// A shared row label is a duplication the build REPORTS, never a silent sabotage of either side.
	const duplicates = buildRows({ host: "Cards" }, rowContext()).duplicates;
	assert.deepEqual(
		duplicates.map((duplicate) => [duplicate.label, duplicate.owners]),
		[["Same label", ["acme", "zeta"]]],
		"both owners are named, so the duplication can never be silent",
	);
	assert.equal(world.host.rendered().filter((label) => label === "Same label").length, 2, "and both rows are still drawn");

	// A duplicate visible value is refused, with both owners in the record.
	assert.deepEqual(
		zeta.report().refused.map((entry) => [entry.surface, entry.key, entry.code]),
		[
			["card-styles", "cute", "duplicate-value"],
			["tool-designs", "zeta.grep", "duplicate-value"],
		],
		"the second claim on a visible value is refused, not merged and not printed twice",
	);
	assert.match(zeta.report().refused[0]?.detail ?? "", /"acme"/u, "and the refusal names the owner that keeps it");
	assert.equal(world.valuesNamed("cute"), 1, "the style line carries the value once");
	assert.equal(world.valuesNamed("reads"), 1, "and so does the design line");
});

test("the package claims only its own owner and its own ids, and a plugin cannot take the host's reserved names", () => {
	const api = shell();
	api.rows.register({
		id: "keys",
		page: { host: "Keymaps" },
		rows: () => [{ label: "Key row", preview, action: () => {} }],
	});
	api.cardStyles.register({ id: "ours", label: "neon", frame: fullFrame });
	api.toolDesigns.register({ tool: "read", id: "native", label: "ours", preview, apply });

	const world = createWorld();
	world.start();
	world.host.buildMenu();

	// The host's reserved page: `Keymaps` captures keys itself, so a plugin row there would promise
	// `Enter assign` and never honour it. Nothing is drawn, and the refusal is recorded verbatim.
	assert.equal(world.host.rendered().includes("Key row"), false, "no plugin row lands on the host's reserved page");
	assert.deepEqual(
		getRowNameRejections().map((rejection) => [rejection.id, rejection.field, rejection.rule]),
		[["keys", "category", "reserved category"]],
		"the refusal is recorded against the provider, with the rule it broke",
	);

	// The host's own values: `native`/`neon`/`float` are its card style values and `native`/`default`
	// its design values, so a plugin may not claim them as its own.
	assert.deepEqual(
		api.report().refused.map((entry) => [entry.surface, entry.code]),
		[
			["card-styles", "reserved-label"],
			["tool-designs", "reserved-label"],
		],
		"both reserved claims are refused with the reason",
	);

	// The package's OWN registrations: its owner, its `shell-api.` ids, and never a reserved page.
	const packageProviders = snapshotProviders().filter((provider) => provider.owner === SHELL_API_ROWS_OWNER);
	assert.ok(packageProviders.length > 0, "the package contributes its own surfaces");
	for (const provider of packageProviders) {
		assert.match(provider.id, /^shell-api\./u, `the package's own provider ids are namespaced: ${provider.id}`);
		const page = "host" in provider.page ? provider.page.host : "";
		assert.notEqual(page, "Keymaps", "the package never claims the host's reserved page");
		assert.ok(
			["Cards", "Sections"].includes(page),
			`the package joins only the host pages it feeds, never a plugin's: ${provider.id} → ${page}`,
		);
	}
	for (const provider of packageProviders) {
		assert.notEqual(provider.owner, OWNER, "the package never registers under a plugin's owner");
	}
	assert.deepEqual(snapshotCardStyles(), [], "the package declares no card style of its own: the line's `native` value is the host's word, not a registration");
});

// ---------------------------------------------------------------------------------------------
// The host's own `Card style` line: extended by the session, never duplicated (D2 and D4)
// ---------------------------------------------------------------------------------------------

/** The `Card style` lines the host would draw right now, the host's own and the package's fallback. */
const styleLines = (world: World): string[] =>
	world.host.toggleLines().filter((line) => /^(?:API card style|Card style) /u.test(line));

test("a host that paints its own Card style line keeps ONE line, with the plugin's value on it", async () => {
	// D2 and D4 meet on this one line: the session extends the host's own `Card style` line with the
	// registered style (D2) and withdraws the package's own `neon`/`float` switch, which would otherwise
	// paint the same choice a second time under the host's own setting name (D4).
	const api = shell();
	api.cardStyles.register({ id: "plain", label: "plain", frame: fullFrame });

	const world = createWorld({ hostRows: [...createFakeHost().liveRows(), hostStyleRow("neon"), hostStyleRow("float")] });
	world.start();
	world.host.buildMenu();

	assert.deepEqual(
		styleLines(world),
		["Card style ○ neon ● float ○ plain"],
		"one line, the host's own values in the host's own order, the plugin's value appended to that line",
	);
	assert.equal(world.valuesNamed("neon"), 1, "the host's own value is not repeated by the package's switch");
	assert.equal(world.valuesNamed("float"), 1, "and neither is the default");
	assert.equal(world.valuesNamed("plain"), 1, "the plugin's value appears exactly once");

	// The value the user picks from that line is the plugin's own design.
	await world.host.pressRow((row) => row.choice?.value === "plain");
	const selection = api.cardStyles.resolve();
	assert.equal(selection.kind, "design", "pressing the value on the host's line selects the style");
	assert.equal(selection.kind === "design" ? selection.style.id : "", "plain");

	// And pressing a host value is still the way back.
	await world.host.pressRow((row) => row.choice?.value === "float");
	assert.equal(api.cardStyles.resolve().kind, "native", "the host's own value puts the host's card back");
	assert.deepEqual(styleLines(world), ["Card style ○ neon ● float ○ plain"], "still one line, one bullet");
});

test("a host with no Card style line of its own still reaches the switch, beside the fallback line", () => {
	// The other half of the D4 rule: where the host paints no such line, the package's own switch is the
	// only way to reach the host's `neon`/`float` choice, so it is kept — as its own line, beside the
	// bridge's `API card style` line for the registered styles.
	const api = shell();
	api.cardStyles.register({ id: "plain", label: "plain", frame: fullFrame });

	const world = createWorld();
	world.start();
	world.host.buildMenu();

	assert.deepEqual(
		styleLines(world),
		["Card style ○ neon ● float", "API card style ● native ○ plain"],
		"the host's choice stays reachable, and the registered style has its own line",
	);
	assert.equal(world.valuesNamed("plain"), 1, "the fallback value appears once");
});

test("a card style declaring one frame callback is still a selectable value on the line", async () => {
	// D1 end to end: a `line`-only style is a style (`CardStyleFrame` makes each callback optional on its
	// own), so it must reach the line the user picks from — not be dropped by the host-side projection.
	const api = shell();
	api.cardStyles.register({ id: "plain", label: "plain", frame: { line: (ctx) => `▏ ${ctx.text}` } });

	const world = createWorld({
		hostRows: [...createFakeHost().liveRows(), hostStyleRow("neon"), hostStyleRow("float")],
	});
	world.start();
	world.host.buildMenu();

	assert.deepEqual(styleLines(world), ["Card style ○ neon ● float ○ plain"], "the line carries it");
	await world.host.pressRow((row) => row.choice?.value === "plain");
	assert.equal(api.cardStyles.resolve().kind, "design", "and pressing it selects it");
});

// ---------------------------------------------------------------------------------------------
// Moving only moves the focus; Enter applies (A1-A4)
// ---------------------------------------------------------------------------------------------
//
// The user's report, against the real Gentle Shell: a plugin's `Off  On` line changed its value the
// moment ←/→ touched it, while the host's own `Task summary` line moved the cursor and applied on
// Enter. The host's rule is per row (`visual-customize-view.ts:552-566`), so every row this package
// puts on the customize menu is asserted surface by surface: `focus` lands on the current value,
// `arrow` steps the cursor, `enter` runs the action. A surface that already deferred to Enter keeps
// its case anyway, so a later change cannot regress it silently.

/** The setting line that carries a value, so a case never hard-codes a generated line name. */
const settingOf = (host: FakeHost, value: string): string => {
	const row = host.liveRows().find((candidate) => candidate.choice?.value === value);
	assert.ok(row?.choice !== undefined, `a choice row carries the value ${JSON.stringify(value)}`);
	return row.choice.setting;
};

test("a plugin's own choice row defers to Enter, and an explicit applyOnMove still applies on the move", async () => {
	let stored = "off";
	let live = "one";
	const api = shell();
	api.rows.register({
		id: "worktrees",
		page: { host: "Cards" },
		rows: () => [
			{
				label: "Worktrees",
				preview,
				choice: { setting: "Worktrees", value: "Off", current: () => stored === "off" },
				action: () => {
					stored = "off";
				},
			},
			{
				label: "Worktrees",
				preview,
				choice: { setting: "Worktrees", value: "On", current: () => stored === "on" },
				action: () => {
					stored = "on";
				},
			},
			{
				label: "Live switch",
				preview,
				choice: { setting: "Live switch", value: "one", current: () => live === "one", applyOnMove: true },
				action: () => {
					live = "one";
				},
			},
			{
				label: "Live switch",
				preview,
				choice: { setting: "Live switch", value: "two", current: () => live === "two", applyOnMove: true },
				action: () => {
					live = "two";
				},
			},
		],
	});

	const world = createWorld();
	world.start();
	world.host.buildMenu();

	// One line per setting, the current value marked — the shape the user reads as `Off  On`.
	const lines = world.host.toggleLines();
	assert.deepEqual(lines.find((line) => line.startsWith("Worktrees")), "Worktrees ● Off ○ On");
	assert.deepEqual(lines.find((line) => line.startsWith("Live switch")), "Live switch ● one ○ two");

	// The reported defect: no `applyOnMove` means the cursor moves and nothing applies.
	world.host.focus("Worktrees");
	const before = world.host.actions();
	await world.host.arrow(1);
	assert.equal(world.host.actions(), before, "moving applies no action");
	assert.equal(stored, "off", "the value did not change on the move");
	assert.deepEqual(world.host.toggleLines().find((line) => line.startsWith("Worktrees")), "Worktrees ● Off ○ On");
	await world.host.enter();
	assert.equal(stored, "on", "Enter applies the focused value");
	assert.deepEqual(world.host.toggleLines().find((line) => line.startsWith("Worktrees")), "Worktrees ○ Off ● On");

	// A row that ASKS for apply-on-move keeps the host's own behaviour.
	world.host.focus("Live switch");
	await world.host.arrow(1);
	assert.equal(live, "two", "an explicit applyOnMove applies on the move");
});

test("the Sections toggle moves with ←/→ and applies only on Enter", async () => {
	const api = shell();
	api.sections.register({ id: "music", title: "MUSIC", lines: () => ["track  one"] });

	const world = createWorld();
	world.start();
	world.host.buildMenu();

	const setting = settingOf(world.host, "shown");
	assert.deepEqual(world.host.toggleLines().find((line) => line.startsWith(setting)), "music ● shown ○ hidden");
	world.host.focus(setting);
	assert.equal(world.host.focused().choice?.applyOnMove, false, "the library's own toggle defers to Enter (explicit false)");

	const before = world.host.actions();
	await world.host.arrow(1);
	assert.equal(world.host.actions(), before, "moving the cursor applies nothing");
	assert.deepEqual(world.host.toggleLines().find((line) => line.startsWith(setting)), "music ● shown ○ hidden");
	await world.host.enter();
	assert.deepEqual(world.host.toggleLines().find((line) => line.startsWith(setting)), "music ○ shown ● hidden");
});

test("the card-style line moves with ←/→ and applies only on Enter", async () => {
	const api = shell();
	api.cardStyles.register({ id: "plain", label: "plain", frame: fullFrame });

	const world = createWorld();
	world.start();
	world.host.buildMenu();

	const setting = settingOf(world.host, "plain");
	const plain = world.host.liveRows().find((row) => row.choice?.value === "plain");
	assert.equal(plain?.choice?.applyOnMove, false, "a style value defers to Enter (explicit false)");
	assert.deepEqual(world.host.toggleLines().find((line) => line.startsWith(setting)), "API card style ● native ○ plain");

	world.host.focus(setting);
	await world.host.arrow(1);
	assert.equal(api.cardStyles.resolve().kind, "native", "walking the values selects nothing");
	assert.deepEqual(world.host.toggleLines().find((line) => line.startsWith(setting)), "API card style ● native ○ plain");
	await world.host.enter();
	assert.equal(api.cardStyles.resolve().kind, "design", "Enter selects the focused style");
	assert.deepEqual(world.host.toggleLines().find((line) => line.startsWith(setting)), "API card style ○ native ● plain");
});

test("a message-design line moves with ←/→ and applies only on Enter", async () => {
	const api = shell();
	api.messageDesigns.register({ customType: "gentle-pi.exploration-budget", id: "budget", label: "budget", preview, apply });

	const world = createWorld();
	world.start();
	world.host.buildMenu();

	const setting = settingOf(world.host, "budget");
	world.host.focus(setting);
	await world.host.arrow(1);
	assert.deepEqual(api.messageDesigns.resolve("gentle-pi.exploration-budget"), { kind: "native" }, "the move selects nothing");
	await world.host.enter();
	assert.equal(api.messageDesigns.resolve("gentle-pi.exploration-budget").kind, "design", "Enter selects the focused design");
});

test("a tool-design line moves with ←/→ and applies only on Enter", async () => {
	const api = shell();
	api.toolDesigns.register({ tool: "bash", id: "bash-heading", label: "bash heading", preview, apply });

	const world = createWorld();
	world.start();
	world.host.buildMenu();

	const setting = settingOf(world.host, "bash heading");
	world.host.focus(setting);
	await world.host.arrow(1);
	assert.deepEqual(api.toolDesigns.resolve("bash"), { kind: "native" }, "the move selects nothing");
	await world.host.enter();
	assert.equal(api.toolDesigns.resolve("bash").kind, "design", "Enter selects the focused design");
});
