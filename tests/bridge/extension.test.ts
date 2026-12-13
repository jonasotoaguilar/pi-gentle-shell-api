// The session entry: what the package attaches to Gentle Shell, in the order it attaches it.
//
// Ported from `odd-worktree/tests/shell-api/extension.test.ts` (12e9b9a) — all five of its tests — and
// from the entry-level halves that T14 set aside verbatim because they need the backends:
//
// - `odd-worktree/tests/shell-api/presence.test.ts`: `present: session_start arms every surface`,
//   `present: a second session_start changes nothing`, `absent: nothing is armed, one warning per
//   absence, and the report says missing`, `absent: a plugin's registrations still succeed and never
//   throw`, `a late session_start after gentle-pi appears enables the shell API exactly once`;
// - `odd-worktree/tests/shell-api/notices.test.ts`: the buffered notice reaching `ctx.ui.notify` ONCE
//   at `session_start`.
//
// What changed and why, per port:
// - the host is Gentle Shell, so the oracle's `GENTLE_PI_COMMAND` is `gentle:customize` and the
//   warning names `Gentle Shell` (`./presence.ts`);
// - a provider is `registerRows(owner, { id, page, rows })` on the v2 contract, not the oracle's
//   category-carrying provider;
// - `armShellApi` has no hook backend to report (T17: this host has no customize row-provider
//   registry), so the arm outcome asserted here is the capture one;
// - the oracle's `registerCommand` assertions are dropped: `ShellExtensionApi` has no such member in
//   this package, and the claim they carried (the factory registers no command of its own) is
//   asserted on its own terms — the factory arms nothing and registers no resolver.
//
// Set aside, with the owning unit: `shell-ready.test.ts` and the publication half of `api.test.ts`
// drive the oracle's `api.ts` handshake (`Symbol.for("odd-worktree/shell-api/v1")` and
// `odd-worktree:shell-ready`). This package has no second handshake — the contract publishes its
// object at `Symbol.for("gentle-pi.shell-api/v2")` from `src/contract/`, and the bridge's only
// handshake job is the old-bridge DETECTION asserted at the bottom of this file.
//
// Assertions that need a host seam this checkout does not have: none. Every surface asserted below
// (`ui.custom`, `ui.setWidget`, `ui.setStatus`, `ui.notify`, `pi.registerToolRenderer`) is a seam the
// backends already install against, and each is driven through the fake host of `./fake-host.ts`.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { snapshotNotices, recordNotice, resetNoticesForTests } from "../../src/bridge/notices.ts";
import { getGentleShellPresence, resetPresenceForTests } from "../../src/bridge/presence.ts";
import { getCaptureDiagnostics, resetCaptureStateForTests } from "../../src/bridge/capture.ts";
import { resetCardStyleRowStateForTests } from "../../src/bridge/card-style-rows.ts";
import { resetCardStyleTransformForTests, resetCardStyleWiringForTests } from "../../src/bridge/card-style-wiring.ts";
import { resetMessageDesignRowStateForTests } from "../../src/bridge/message-design-rows.ts";
import { resetMessageDesignAdoptionForTests } from "../../src/bridge/message-design-adoption.ts";
import {
	getPluginLineReport,
	resetPluginLinesForTests,
} from "../../src/bridge/plugin-lines.ts";
import { resetRepaintForTests } from "../../src/bridge/repaint.ts";
import { resetSectionFailuresForTests } from "../../src/bridge/sidebar-render.ts";
import { SECTION_ROWS_PROVIDER_ID } from "../../src/bridge/sections-rows.ts";
import { resetSharedSectionsPreviewForTests } from "../../src/bridge/sections-preview.ts";
import { resetSectionPanelForTests } from "../../src/bridge/section-panel.ts";
import { resetSectionPointerForTests } from "../../src/bridge/section-pointer.ts";
import {
	disableSidebarBackend,
	getSidebarDiagnostics,
	resetSidebarStateForTests,
} from "../../src/bridge/sidebar.ts";
import { resetBridgeBusStateForTests, snapshotProviders } from "../../src/bridge/bus.ts";
import { resetToolDesignRowStateForTests } from "../../src/bridge/tool-design-rows.ts";
import { resetToolDesignWiringForTests } from "../../src/bridge/tool-design-wiring.ts";
import shellApiExtension, {
	SIDEBAR_WIDGET_KEY,
	resetBridgeArmStateForTests,
	armSidebar,
} from "../../src/bridge/extension.ts";
import type { ShellExtensionApi, ShellSessionContext, ShellSessionHandler } from "../../src/bridge/host-types.ts";
import { registerRows } from "../../src/contract/rows.ts";
import { registerSection } from "../../src/contract/sections.ts";
import { SELECTION_STORE, setSelectionStore } from "../../src/contract/selections.ts";
import { setSectionVisible } from "../../src/bridge/visibility.ts";
import type { Row } from "../../src/contract/types.ts";
import { V1_BRIDGE_API_SLOT, V1_BRIDGE_CAPTURE_MARKER } from "../../src/bridge/arm.ts";
import { createFakeHost, type CustomFactory, type FakeHost } from "./fake-host.ts";

const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const CAPTURE_WRAPPED = Symbol.for("gentle-pi.shell-api/v2/bridge/capture/wrapped");
const HOST_SIDEBAR_STATE: symbol = Symbol.for("gentle-pi.experimental-sidebar.state");

const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

/** The owner a test plugin registers under, so its INTEGRATIONS line is one of the painted keys. */
const OWNER = "acme";

/** The theme Pi hands a widget factory; only the roles a section header paints are needed. */
const THEME = {
	fg: (_role: string, text: string) => text,
	bold: (text: string) => text,
};

const row = (label: string): Row => ({
	label,
	preview: () => ({ title: label, sample: `${label}: what this row reads` }),
	action: () => {},
});

const probeProvider = (...labels: string[]) => ({
	id: "acme.probe",
	page: { host: "Cards" } as const,
	rows: () => labels.map(row),
});

// ---------------------------------------------------------------------------------------------
// The world: a fake Pi, the fake host's ui, and the surfaces the entry touches
// ---------------------------------------------------------------------------------------------

interface WidgetHandout {
	key: string;
	factory: (tui: unknown, theme?: unknown) => unknown;
	/** The `tui` Pi handed the factory: the object a later rail map appears on. */
	tui: Record<string, unknown>;
	component: unknown;
}

interface WorldOptions {
	/** `null` models a bare harness with no command surface at all; default: Gentle Shell present. */
	commands?: (() => unknown) | null;
	/** `none` models a `tui` whose rail map the host has not published yet. */
	rail?: "published" | "none";
	/** `false` models a host with no `setWidget` seam. */
	setWidget?: boolean;
	/** `false` models a host with no `setStatus` seam. */
	setStatus?: boolean;
	/** Runs inside `setWidget`, before the factory is invoked — the moment a real Pi mounts the widget. */
	onWidget?: () => void;
	/** Reuse a host's ui: two copies of this package in one process share the object Pi rebuilt. */
	host?: FakeHost;
}

interface World {
	pi: ShellExtensionApi;
	host: FakeHost;
	ui: Record<string, unknown>;
	warnings: string[];
	statuses: Array<{ key: string; text?: string }>;
	resolvers: unknown[];
	widgets: WidgetHandout[];
	/** How many handlers of each kind the factory registered. */
	readonly sessionHandlerCount: number;
	readonly shutdownHandlerCount: number;
	start(): void;
	/** `ctx.hasUI !== true`: outside the TUI there is no menu to reach and no `notify` to show a notice. */
	startWithoutUi(): void;
	shutdown(): void;
}

/** The rail one native part renders: only what the backend and the layout read. */
const nativeRail = (title: string) => {
	const lines = [`▾ ${title}`, `${title} row`];
	return {
		render: () => [...lines],
		cardGroups: () => ({ groups: [{ start: 0, end: lines.length }] }),
		digest: () => `${title.toLowerCase()}:native`,
	};
};

/** A `tui` whose terminal carries the host's own rail state, as `sidebarState(tui)` leaves it. */
const fakeTui = (published: boolean): Record<string, unknown> => {
	const terminal: Record<string | symbol, unknown> = { columns: 160, rows: 40, isTTY: true };
	if (published) {
		terminal[HOST_SIDEBAR_STATE] = { active: true, parts: new Map([["footer", nativeRail("FOOTER")]]) };
	}
	return {
		terminal,
		requestRender: () => {},
	};
};

const worlds: World[] = [];

const createWorld = (options: WorldOptions = {}): World => {
	const warnings: string[] = [];
	const statuses: Array<{ key: string; text?: string }> = [];
	const resolvers: unknown[] = [];
	const widgets: WidgetHandout[] = [];
	const sessionHandlers: ShellSessionHandler[] = [];
	const shutdownHandlers: ShellSessionHandler[] = [];
	const host = options.host ?? createFakeHost();
	const ui = host.ui as Record<string, unknown>;

	ui.notify = (message: string, level?: string) => {
		warnings.push(`${level ?? "info"}: ${message}`);
	};
	if (options.setStatus !== false) {
		ui.setStatus = (key: string, text?: string) => {
			statuses.push(text === undefined ? { key } : { key, text });
		};
	}
	if (options.setWidget !== false) {
		// One terminal per session: Pi rebuilds the widget, not the terminal the host hangs its rail state on.
		const tui = fakeTui(options.rail !== "none");
		ui.setWidget = (key: string, factory: (tui: unknown, theme?: unknown) => unknown) => {
			options.onWidget?.();
			// Pi mounts the widget: the factory runs and its component is what the layout calls.
			widgets.push({ key, factory, tui, component: factory(tui, THEME) });
		};
	}

	const pi: ShellExtensionApi = {
		on(event, handler) {
			if (event === "session_start") sessionHandlers.push(handler);
			else shutdownHandlers.push(handler);
		},
		registerToolRenderer(resolver) {
			resolvers.push(resolver);
		},
	};
	if (options.commands !== null) {
		const getCommands = options.commands ?? (() => [{ name: "gentle:customize" }]);
		pi.getCommands = getCommands as () => readonly { name?: string }[];
	}

	shellApiExtension(pi);

	let shutDown = false;
	const world: World = {
		pi,
		host,
		ui,
		warnings,
		statuses,
		resolvers,
		widgets,
		get sessionHandlerCount() {
			return sessionHandlers.length;
		},
		get shutdownHandlerCount() {
			return shutdownHandlers.length;
		},
		start() {
			const context: ShellSessionContext = { hasUI: true, ui };
			for (const handler of sessionHandlers) handler({}, context);
		},
		startWithoutUi() {
			for (const handler of sessionHandlers) handler({}, { hasUI: false });
		},
		shutdown() {
			if (shutDown) return;
			shutDown = true;
			const context: ShellSessionContext = { hasUI: true, ui };
			for (const handler of shutdownHandlers) handler({}, context);
		},
	};
	worlds.push(world);
	return world;
};

test.beforeEach(() => {
	delete holder()[REGISTRY];
	delete holder()[SELECTION_STORE];
	delete holder()[V1_BRIDGE_API_SLOT];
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
	setSelectionStore(undefined);
	disableSidebarBackend();
});

test.afterEach(() => {
	// Every world is shut down, not only the ones a test shut down itself: an arm that never reached
	// its shutdown must not leave its retry running into the next test.
	for (const world of worlds.splice(0)) world.shutdown();
	delete holder()[REGISTRY];
	delete holder()[SELECTION_STORE];
	delete holder()[V1_BRIDGE_API_SLOT];
	resetBridgeArmStateForTests();
	disableSidebarBackend();
});

// ---------------------------------------------------------------------------------------------
// The factory itself
// ---------------------------------------------------------------------------------------------

test("registers one session_start and one session_shutdown handler, and arms nothing at factory time", () => {
	const world = createWorld();

	assert.equal(world.sessionHandlerCount, 1);
	assert.equal(world.shutdownHandlerCount, 1, "shutdown is how the session's surfaces are disposed");
	assert.deepEqual(world.widgets, [], "the factory hands out no widget");
	assert.deepEqual(world.resolvers, [], "the resolver is installed from the session, not the factory");
	assert.equal(getCaptureDiagnostics().armedTargets, 0, "the factory arms no capture target");
});

test("a session_start without UI arms nothing", () => {
	registerRows(OWNER, probeProvider("Must not appear"));
	const world = createWorld();

	world.startWithoutUi();

	assert.equal(getCaptureDiagnostics().armedTargets, 0, "nothing is armed outside the TUI");
	assert.deepEqual(world.widgets, [], "no widget is handed out");
	assert.deepEqual(world.statuses, [], "and no footer line is painted");
	world.host.buildMenu();
	assert.deepEqual(world.host.rendered().slice(4), [], "a menu built without an armed session injects nothing");
});

test("two session_start events with UI arm once and inject once", () => {
	const world = createWorld();
	registerRows(OWNER, probeProvider("Once"));

	world.start();
	world.start();

	assert.equal(getCaptureDiagnostics().armedTargets, 1, "one wrapper across two events");
	world.host.buildMenu();
	assert.deepEqual(
		world.host.rendered().filter((label) => label === "Once"),
		["Once"],
	);
	assert.equal(world.host.invalidateCount(), 1);
});

test("loading the extension twice still arms the same ui once", () => {
	const first = createWorld();
	registerRows(OWNER, probeProvider("Once"));
	// The second copy of this package in one process: its own factory, the same ui Pi rebuilt.
	const second = createWorld({ host: first.host });

	first.start();
	second.start();

	assert.equal(getCaptureDiagnostics().armedTargets, 1);
	first.host.buildMenu();
	assert.deepEqual(
		first.host.rendered().filter((label) => label === "Once"),
		["Once"],
	);
});

test("session_start installs the INTEGRATIONS surface on the session's ui", () => {
	registerRows(OWNER, probeProvider("Row"));
	const world = createWorld();

	assert.equal(
		getPluginLineReport().availability,
		"not-armed",
		"before session_start no ui exists to paint a plugin line with",
	);

	world.start();

	assert.equal(
		getPluginLineReport().availability,
		"installed",
		"session_start installs the INTEGRATIONS surface on the host's own setStatus",
	);
	const keys = world.statuses.map((entry) => entry.key);
	assert.ok(
		keys.some((key) => key.startsWith("pi-gentle-shell-api.plugin.") && key.includes("acme")),
		`a plugin's own line is painted: ${keys.join(", ")}`,
	);
});

test("a host whose ui has no setStatus reports the surface as unavailable instead of throwing", () => {
	const world = createWorld({ setStatus: false });

	assert.doesNotThrow(() => world.start());
	assert.equal(getPluginLineReport().availability, "unavailable");
	assert.deepEqual(world.statuses, []);
});

// ---------------------------------------------------------------------------------------------
// The arm order (rule 1): the selection reader, then capture, then the rail, then the designs
// ---------------------------------------------------------------------------------------------

test("the selection reader and the capture wrapper exist before the tui's rail is wired", () => {
	const observations: Array<{ capture: number; reader: unknown; rail: number }> = [];
	const world = createWorld({
		onWidget: () => {
			observations.push({
				capture: getCaptureDiagnostics().armedTargets,
				reader: (holder()[SELECTION_STORE] as { reader?: unknown } | undefined)?.reader,
				rail: getSidebarDiagnostics().interceptedMaps,
			});
		},
	});

	world.start();

	assert.equal(observations.length, 1, "Pi mounted the widget the entry registered");
	const [observed] = observations;
	assert.equal(observed?.capture, 1, "the capture backend is armed before the rail is reached");
	assert.equal(
		typeof observed?.reader,
		"function",
		"the one selection reader is installed before any surface that reads a switch",
	);
	assert.equal(observed?.rail, 0, "the rail interception happens INSIDE the factory, not before it");
	assert.equal(getSidebarDiagnostics().interceptedMaps, 1, "and it happened once the factory ran");
});

test("the rail is reached through the one setWidget hand-out, and its rendering installs with it", () => {
	const world = createWorld();

	world.start();

	assert.deepEqual(
		world.widgets.map((handout) => handout.key),
		[SIDEBAR_WIDGET_KEY],
		"one widget factory, under the package's own key",
	);
	assert.ok(world.widgets[0]?.component !== undefined, "the factory returned a component to the host");
	const diagnostics = getSidebarDiagnostics();
	assert.equal(diagnostics.interceptedMaps, 1, "the host's rail map is intercepted");
	assert.equal(diagnostics.rail, "wrapped", "the part the sections draw in is already there");
});

test("a tui that arrives before the host publishes its rail map is wired by the widget's next frame", () => {
	const world = createWorld({ rail: "none" });
	world.start();

	assert.equal(
		getSidebarDiagnostics().interceptedMaps,
		0,
		"the first attempt legitimately finds no map: it is a reported outcome, not an error",
	);
	assert.equal(getSidebarDiagnostics().lastOutcome, "no-sidebar-state");
	assert.equal(getCaptureDiagnostics().armedTargets, 1, "the rows keep working while the rail waits");

	// The host publishes its rail map later in the session, and the widget's render is one of the
	// triggers that retries the wiring.
	const handout = world.widgets[0];
	assert.ok(handout !== undefined);
	(handout.tui.terminal as Record<string | symbol, unknown>)[HOST_SIDEBAR_STATE] = {
		active: true,
		parts: new Map([["footer", nativeRail("FOOTER")]]),
	};
	const component = handout.component as { render?: () => unknown };
	assert.equal(typeof component.render, "function", "the factory returned the component the layout calls");
	component.render?.();

	assert.equal(getSidebarDiagnostics().interceptedMaps, 1, "the frame retried and wired");
});

test("a host without the setWidget seam still gets the rows, the designs and the status line", () => {
	const world = createWorld({ setWidget: false });
	registerRows(OWNER, probeProvider("No rail needed"));

	assert.doesNotThrow(() => world.start());

	assert.equal(getCaptureDiagnostics().armedTargets, 1, "the rows are armed");
	assert.equal(world.resolvers.length, 1, "the ONE tool-design resolver is registered");
	assert.equal(getPluginLineReport().availability, "installed", "the INTEGRATIONS line is installed");
	assert.equal(
		getSidebarDiagnostics().lastOutcome,
		"no-widget-surface",
		"the missing seam is recorded, never thrown",
	);
	assert.ok(
		snapshotProviders().some((provider) => provider.id === SECTION_ROWS_PROVIDER_ID),
		"the Sections rows need no tui, so the user can still toggle a section",
	);

	world.host.buildMenu();
	assert.ok(
		world.host.rendered().includes("No rail needed"),
		"a plugin's row reaches the host's menu without a rail",
	);
});

// ---------------------------------------------------------------------------------------------
// Presence (set aside by T14, driven here through the real entry)
// ---------------------------------------------------------------------------------------------

test("present: session_start arms every surface", () => {
	const world = createWorld();
	registerRows(OWNER, probeProvider("Probe row"));

	world.start();

	assert.equal(getCaptureDiagnostics().armedTargets, 1, "the row backend is armed");
	assert.equal(world.resolvers.length, 1, "the ONE tool-design resolver is registered");
	assert.equal(world.widgets.length, 1, "the sidebar widget factory is handed to the host");
	assert.equal(
		getPluginLineReport().availability,
		"installed",
		"the footer status surface is installed, so a plugin's INTEGRATIONS line is painted",
	);
	assert.deepEqual(world.warnings, [], "a present host needs no warning");
	assert.deepEqual(getGentleShellPresence(), { present: true }, "the record answers present");

	world.host.buildMenu();
	assert.ok(world.host.rendered().includes("Probe row"), "a plugin's row reaches the host's menu");
});

test("present: a second session_start changes nothing (arming stays idempotent)", () => {
	const world = createWorld();
	registerRows(OWNER, probeProvider("Probe row"));

	world.start();
	world.start();

	assert.equal(getCaptureDiagnostics().armedTargets, 1);
	assert.equal(world.resolvers.length, 1, "one resolver, however many times the event fires");
	assert.equal(world.widgets.length, 2, "the host is handed the same widget factory each time");
	assert.equal(getSidebarDiagnostics().interceptedMaps, 1, "and the rail map is intercepted once");
	assert.equal(
		getPluginLineReport().availability,
		"installed",
		"a second event re-installs the same surface, it does not duplicate it",
	);
});

test("absent: nothing is armed, one warning per absence, and the report says missing", () => {
	const world = createWorld({ commands: null });
	registerRows(OWNER, probeProvider("Probe row"));

	world.start();
	world.start();
	world.start();

	assert.equal(world.warnings.length, 1, "exactly one warning for the same absence");
	assert.match(world.warnings[0] ?? "", /Gentle Shell/u, "the warning names the missing host");
	assert.match(world.warnings[0] ?? "", /missing/u);

	assert.equal(getCaptureDiagnostics().armedTargets, 0, "no wrapper is armed");
	assert.equal(world.resolvers.length, 0, "no tool-design resolver is registered");
	assert.equal(world.widgets.length, 0, "no sidebar widget factory is handed out");
	assert.deepEqual(world.statuses, [], "no footer line: the bridge never claims readiness");
	assert.equal(
		getPluginLineReport().availability,
		"not-armed",
		"the INTEGRATIONS surface is never installed, so no plugin is told 'ready'",
	);

	world.host.buildMenu();
	assert.equal(
		world.host.rendered().filter((label) => label === "Probe row").length,
		0,
		"a plugin's row is recorded but never reaches the menu",
	);

	assert.deepEqual(
		getGentleShellPresence(),
		{ present: false, reason: "the host has no getCommands()" },
		"the record names the absence and why",
	);
});

test("absent: a plugin's registrations still succeed and never throw", () => {
	const world = createWorld({ commands: null });

	assert.doesNotThrow(() => registerRows(OWNER, probeProvider("Offline")));

	world.start();
	world.host.buildMenu();

	assert.equal(getCaptureDiagnostics().armedTargets, 0);
	assert.equal(world.resolvers.length, 0);
	assert.equal(world.host.rendered().includes("Offline"), false);
});

test("a late session_start after Gentle Shell appears enables the entry exactly once", () => {
	let commands: unknown[] = [];
	const world = createWorld({ commands: () => commands });
	registerRows(OWNER, probeProvider("Late row"));

	world.start();
	assert.equal(getCaptureDiagnostics().armedTargets, 0, "the first event finds no host");
	assert.equal(world.warnings.length, 1, "and says so once");

	commands = [{ name: "gentle:customize" }];
	world.start();
	world.start();

	assert.equal(getCaptureDiagnostics().armedTargets, 1, "the host that appeared is armed once");
	assert.equal(world.resolvers.length, 1);
	assert.equal(world.warnings.length, 1, "the same absence is not warned again");
	world.host.buildMenu();
	assert.ok(world.host.rendered().includes("Late row"));
});

// ---------------------------------------------------------------------------------------------
// Notices (set aside by T14): the buffered channel reaches the UI exactly once
// ---------------------------------------------------------------------------------------------

test("a notice buffered before any session is delivered through ctx.ui.notify once", () => {
	recordNotice("buffered before the UI existed", "warning");
	const world = createWorld();

	world.start();
	world.start();

	const delivered = world.warnings.filter((warning) => warning.includes("buffered before the UI existed"));
	assert.deepEqual(delivered, ["warning: buffered before the UI existed"], "delivered once, not per event");
	assert.equal(snapshotNotices().entries[0]?.emitted, true, "and the record says it was emitted");
});

test("an unavailable host still flushes the buffer: the warning and the notice both reach the ui", () => {
	recordNotice("buffered before the UI existed", "warning");
	const world = createWorld({ commands: null });

	world.start();

	assert.ok(
		world.warnings.some((warning) => warning.includes("buffered before the UI existed")),
		"the buffered notice is delivered even though nothing was armed",
	);
	assert.ok(
		world.warnings.some((warning) => warning.includes("Gentle Shell is missing")),
		"and the one absence warning rides with it",
	);
});

// ---------------------------------------------------------------------------------------------
// Shutdown: every handler returns or disposes cleanly (rule 3)
// ---------------------------------------------------------------------------------------------

test("session_shutdown clears the status lines, disables the rail and restores what was patched", () => {
	const world = createWorld();
	registerRows(OWNER, probeProvider("Probe row"));
	const hostCustom = world.ui.custom;

	world.start();
	assert.equal(getCaptureDiagnostics().armedTargets, 1);
	assert.equal(getSidebarDiagnostics().interceptedMaps, 1);
	const painted = world.statuses.filter((entry) => entry.text !== undefined);
	assert.ok(painted.length > 0, "the session painted at least one line");

	world.shutdown();

	const cleared = new Set(
		world.statuses
			.filter((entry) => entry.text === undefined && entry.key.startsWith("pi-gentle-shell-api.plugin."))
			.map((entry) => entry.key),
	);
	for (const entry of painted) {
		assert.ok(cleared.has(entry.key), `the status line ${entry.key} was cleared`);
	}
	assert.equal(getSidebarDiagnostics().interceptedMaps, 0, "the host's rail map methods are restored");
	assert.equal(getCaptureDiagnostics().armedTargets, 0, "the host's own custom is back in place");
	assert.equal(world.ui.custom, hostCustom, "the exact function the host had, not a copy of it");
	assert.equal(
		snapshotProviders().some((provider) => provider.id === SECTION_ROWS_PROVIDER_ID),
		false,
		"the rows this session installed are withdrawn",
	);
});

test("a session_start after a shutdown arms again, once", () => {
	const world = createWorld();
	registerRows(OWNER, probeProvider("Probe row"));

	world.start();
	world.shutdown();
	world.start();

	assert.equal(getCaptureDiagnostics().armedTargets, 1);
	world.host.buildMenu();
	assert.deepEqual(
		world.host.rendered().filter((label) => label === "Probe row"),
		["Probe row"],
	);
});

// ---------------------------------------------------------------------------------------------
// The old bridge (S3): detected and reported, never silently fought
// ---------------------------------------------------------------------------------------------

test("an old v1 bridge already wrapping custom is reported and never wrapped a second time", () => {
	const world = createWorld();
	registerRows(OWNER, probeProvider("Not a second copy"));
	const hostCustom = world.ui.custom as CustomFactory;
	const v1Wrapper = (factoryArg: CustomFactory, theme: unknown, ...rest: unknown[]) =>
		hostCustom(factoryArg, theme, ...rest);
	world.ui.custom = v1Wrapper;
	Object.defineProperty(world.ui, V1_BRIDGE_CAPTURE_MARKER, {
		value: v1Wrapper,
		enumerable: false,
		configurable: true,
	});

	world.start();

	assert.equal(world.ui.custom, v1Wrapper, "the old bridge's wrapper is left where it is");
	assert.equal(getCaptureDiagnostics().armedTargets, 0, "nothing of ours wrapped anything");
	assert.ok(
		world.warnings.some((warning) => /old .*shell API|odd-worktree/u.test(warning)),
		`the coexistence is reported to the user: ${world.warnings.join(" | ")}`,
	);
	world.host.buildMenu();
	assert.equal(world.host.rendered().includes("Not a second copy"), false);
});

// ---------------------------------------------------------------------------------------------
// The section visibility reader: installed by the entry, read by the rail
// ---------------------------------------------------------------------------------------------

/** The rows the host's rail paints right now, through the wrapped footer part it really reads. */
const railRows = (world: World, width = 40): string[] => {
	const handout = world.widgets[0];
	assert.ok(handout !== undefined, "the session mounted the rail widget");
	const terminal = handout.tui.terminal as Record<string | symbol, unknown>;
	const state = terminal[HOST_SIDEBAR_STATE] as { parts?: Map<string, { render: (width: number) => string[] }> } | undefined;
	const footer = state?.parts?.get("footer");
	assert.ok(footer !== undefined, "the host's footer part is the one the sections draw in");
	return footer.render(width);
};

test("the entry installs the section visibility reader, so a stored flag beats defaultVisible", () => {
	// The store is the bridge's own file under the config home: isolate it from the real home.
	const configHome = mkdtempSync(join(tmpdir(), "gsb-entry-visibility-"));
	const previousConfigHome = process.env.GENTLE_PI_CONFIG_HOME;
	process.env.GENTLE_PI_CONFIG_HOME = configHome;
	try {
		registerSection(OWNER, { id: "quiet", title: "QUIET", defaultVisible: false, lines: () => ["quiet body"] });
		const world = createWorld();
		world.start();

		assert.equal(
			railRows(world).some((row) => row.includes("QUIET")),
			false,
			"no stored flag keeps the section's own default, so the rail paints nothing for it",
		);

		setSectionVisible(OWNER, "quiet", true);

		assert.equal(
			railRows(world).some((row) => row.includes("QUIET")),
			true,
			"the stored choice wins only because the entry installed the visibility reader",
		);
	} finally {
		if (previousConfigHome === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
		else process.env.GENTLE_PI_CONFIG_HOME = previousConfigHome;
		rmSync(configHome, { recursive: true, force: true });
	}
});

// ---------------------------------------------------------------------------------------------
// armSidebar on its own: the factory's own failure paths
// ---------------------------------------------------------------------------------------------

test("armSidebar reports a ui without setWidget, a factory that has not run, and a throwing setWidget", () => {
	assert.deepEqual(armSidebar(undefined), { outcome: "no-set-widget" });
	assert.deepEqual(getSidebarDiagnostics().lastOutcome, "no-widget-surface");

	const holding = {
		setWidget: () => {
			// Pi accepted the factory but has not mounted the widget yet.
		},
	};
	assert.deepEqual(armSidebar(holding), { outcome: "awaiting-factory" });

	const throwing = {
		setWidget: () => {
			throw new Error("setWidget exploded");
		},
	};
	const thrown = armSidebar(throwing);
	assert.equal(thrown.outcome, "set-widget-threw");
	assert.match(thrown.reason ?? "", /setWidget exploded/u);

	const mounted = {
		setWidget: (_key: string, factory: (tui: unknown, theme?: unknown) => unknown) => factory(fakeTui(true), THEME),
	};
	assert.deepEqual(armSidebar(mounted), { outcome: "widget-installed" });
});
