/**
 * The session entry: the code that attaches this package to Gentle Shell.
 *
 * Everything this module installs already exists as a leaf; this file decides the ONE order they are
 * installed in, and nothing else. That order is not cosmetic — each step is a prerequisite of the
 * next one:
 *
 * 1. **the selection reader** (`installToolDesignSelectionStore`). Every switch the bridge draws —
 *    tool designs, message designs, card styles — reads and writes the user's choice through the
 *    contract's one seam (`src/contract/selections.ts`, `Symbol.for`-keyed). It is installed FIRST and
 *    exactly once, before any provider that reads a switch exists, so no row, resolver or adoption
 *    pass can catch the seam empty and answer `no-reader` for a choice the user already made.
 * 2. **the row interception** (`armShellApi` → `./capture.ts`). The host's customize menu is reachable
 *    in one place: the `rows.map(...)` inside the factory handed to `ui.custom`
 *    (`lib/visual-customize-view.ts:387`). Arming it before the rail means the row side works even when
 *    the rail cannot be reached at all, and it is what makes "the rows are off" a single, reportable
 *    fact (`./arm.ts`).
 * 3. **the section visibility reader, then the rail and its rendering**
 *    (`installSectionVisibilityOverride` + `installSectionRail` + `armSidebar`). The visibility reader
 *    is installed FIRST because both the rail and the `Sections` rows ask whether a section is shown:
 *    without it the contract's render only sees `defaultVisible`, so a section a user turned on in the
 *    `Sections` page (which reads the store directly) would still be dropped from the rail. The rail
 *    contributor needs no `tui`, so it is registered before the tui hunt; the backend that intercepts
 *    the host's rail map needs a `tui`, and Pi hands one out in exactly one place — the component
 *    factory passed to `ctx.ui.setWidget` (`docs/extensions.md`). Nothing in step 4 depends on a `tui`;
 *    everything in step 4 is repaired by it, which is why the rail comes before them.
 * 4. **the design wirings** (`Sections` rows, card-style rows and switch, tool designs, message
 *    designs, and the ONE tool-renderer resolver). These are the rows a user sees and the resolvers
 *    that apply a design to a card, so they come after the two interception points they feed.
 * 5. **the status lines** (`installPluginStatus`). The INTEGRATIONS line reports what actually armed, so
 *    it is installed LAST: a line painted before its surfaces exist would claim a readiness that is
 *    not there, and the plugins that registered before this session get painted here for the first
 *    time.
 *
 * A missing host seam is recorded, never thrown: a `ctx.ui` without `setWidget` costs the rail and
 * keeps the rows (`./sidebar.ts` `noteSidebarUnavailable`), a `pi` without `registerToolRenderer`
 * keeps every other design surface (`./tool-design-wiring.ts`), and a `ctx.ui` without `setStatus`
 * reports the INTEGRATIONS feature as unavailable (`./plugin-lines.ts`). Nothing in this module may
 * take a session down.
 *
 * ## State, and why it is not on module scope
 *
 * Pi rebuilds `ctx.ui` on every bind and every plugin inlines its own copy of this package, so the
 * session's own bookkeeping (which arm is current, the rail retry, and what this session installed) is
 * on ONE process-global `Symbol.for` slot, read at use time. A retry armed by copy A is ended by copy
 * B's arm, and a shutdown from either copy disposes what the session installed — no second copy can
 * run a stale timer over a dead `tui`, and no module scope can disagree with the slot.
 *
 * ## Shutdown
 *
 * `session_shutdown` restores everything this session patched: the status lines are cleared, the rail
 * map's own methods and rails are put back, the row providers are withdrawn, and the host's `custom`
 * is returned to the exact function it had. The records survive (they describe the process, not the
 * session) so the next `session_start` paints the same keys again.
 *
 * Importing this module has NO side effect: the handlers are registered by the exported factory, and
 * `package.json` declares `sideEffects: false`.
 */

import { armShellApi, type ArmResult } from "./arm.ts";
import { installCardStyleRows, installCardStyleSwitchRows } from "./card-style-rows.ts";
import { installCardStyleTransform, installRailCardStyleTransform } from "./card-style-wiring.ts";
import { disableCaptureBackend } from "./capture.ts";
import { isRecord } from "../contract/input.ts";
import type { Disposer } from "../contract/types.ts";
import { flushNotices, recordNotice } from "./notices.ts";
import { checkGentleShell, warnMissingGentleShell } from "./presence.ts";
import { clearPluginStatus, installPluginStatus } from "./plugin-lines.ts";
import { requestSurfaceRepaint, setRepaintHost } from "./repaint.ts";
import { installSectionRows } from "./sections-rows.ts";
import { installMessageDesignRows } from "./message-design-rows.ts";
import { setSectionTheme } from "./section-panel.ts";
import { SECTION_RAIL_OWNER, installSectionRail } from "./sidebar-render.ts";
import {
	disableSidebarBackend,
	installSidebarBackend,
	noteSidebarUnavailable,
	setRailContributor,
	type SidebarTuiLike,
} from "./sidebar.ts";
import { installToolDesignRows } from "./tool-design-rows.ts";
import { installToolDesignResolver, installToolDesignSelectionStore } from "./tool-design-wiring.ts";
import { installSectionVisibilityOverride } from "./visibility.ts";
import type { ShellExtensionApi, ShellSessionContext, ShellUiSurface } from "./host-types.ts";

/**
 * Key of the widget whose only purpose is to receive the host's `tui`. Namespaced by the package, so a
 * second plugin that wants the same hand-out cannot silently take this one's key.
 */
export const SIDEBAR_WIDGET_KEY = "pi-gentle-shell-api.sidebar";

/** Why a rail wired from a retry asks for one frame: the rail must show the sections now. */
const LATE_RAIL_MAP_CAUSE =
	"the host published its rail map after Pi mounted the sidebar widget, so the sections were wired late";

/**
 * How often, and how long, an install that found no rail map is retried. Gentle Shell polls its own
 * layout rebind at the same cadence (`lib/shell-sidebar-layout.ts:540-541`: `setInterval(attach, 100)`
 * then `timer.unref()`, re-verified on the host checkout 25e0b0df1), and the host publishes its rail
 * map within the first frames of a session, so ~5 s covers a slow start without a timer that outlives
 * its reason.
 */
const RAIL_RETRY_DELAY_MS = 100;
const RAIL_RETRY_ATTEMPTS = 50;

/** What one sidebar wiring attempt achieved. */
export type SidebarArmOutcome =
	| "widget-installed"
	| "awaiting-factory"
	| "no-set-widget"
	| "set-widget-threw";

export interface SidebarArmResult {
	outcome: SidebarArmOutcome;
	/** Present when nothing could be installed. */
	reason?: string;
}

// ---------------------------------------------------------------------------------------------
// The session's own state: one slot for every copy of this package
// ---------------------------------------------------------------------------------------------

const SESSION_STATE: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/session");

interface SessionState {
	/** Which arm is current. A retry or a widget render from an older arm checks it before it reads a tui. */
	generation: number;
	/** The retry the CURRENT arm started, if any: it reads a `tui` that dies with that session. */
	retry?: ReturnType<typeof setInterval>;
	/** What the current arm installed, so any copy's shutdown can dispose it. */
	disposers: Disposer[];
}

const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

function isSessionState(value: unknown): value is SessionState {
	return isRecord(value) && typeof value["generation"] === "number" && Array.isArray(value["disposers"]);
}

function sessionState(): SessionState {
	const existing = holder()[SESSION_STATE];
	if (isSessionState(existing)) return existing;
	const created: SessionState = { generation: 0, disposers: [] };
	holder()[SESSION_STATE] = created;
	return created;
}

/**
 * End the current arm's retry and make every older generation stale. Called by a re-arm (the previous
 * session's tui must not be read again) and by shutdown.
 */
function stopRailRetry(): void {
	const state = sessionState();
	state.generation += 1;
	if (state.retry !== undefined) clearInterval(state.retry);
	state.retry = undefined;
}

// ---------------------------------------------------------------------------------------------
// Reaching the rail
// ---------------------------------------------------------------------------------------------

/**
 * Reach the sidebar rail through Pi's one documented hand-out of a `tui`.
 *
 * Pi has no `tui` getter: `ExtensionUIContext` hands `TUI` out only as a factory parameter
 * (`dist/core/extensions/types.d.ts:119` `setWidget`, `:138` `custom`). Re-verified on the host checkout
 * (25e0b0df1): Gentle Shell's own parts obtain one exactly this way
 * (`extensions/gentle-agents.ts:2572` `ui?.setWidget(AGENTS_WIDGET_KEY, (tui, theme) => {`). So: register
 * a widget factory, keep the `tui` it receives, and return a component that renders NO rows.
 *
 * UNCONFIRMED: whether a widget whose component renders zero rows leaves the editor area visually
 * untouched has not been observed in a real Pi TUI. It is the reason this component paints nothing at
 * all rather than a small marker.
 *
 * Failure paths are recorded, never thrown: a missing `setWidget` or a factory the host never runs
 * records why the rail could not be reached, and the row side keeps working.
 */
export function armSidebar(ui: unknown): SidebarArmResult {
	let captured: SidebarTuiLike | undefined;
	// A re-arm replaces the session: the previous session's retry must not outlive its tui.
	stopRailRetry();
	const generation = sessionState().generation;
	try {
		// Reading `setWidget` can itself throw (a getter on the host's UI object), so the whole
		// acquisition happens inside this guard: a broken accessor must never escape the session
		// handler and take the row side with it.
		const surface = isRecord(ui) ? (ui as ShellUiSurface) : undefined;
		const setWidget = surface?.setWidget;
		if (surface === undefined || typeof setWidget !== "function") {
			noteSidebarUnavailable("ctx.ui has no setWidget, so a tui cannot be acquired");
			return { outcome: "no-set-widget" };
		}

		// `this` matters: Pi's setWidget is a method on the UI context.
		//
		// The factory's SECOND argument is Pi's theme (`@earendil-works/pi-coding-agent`
		// `dist/core/extensions/types.d.ts:118-121`: `setWidget(key, (tui: TUI, theme: Theme) => Component)`),
		// the same documented hand-out Gentle Shell's own parts take their theme from
		// (`extensions/gentle-agents.ts:2572`). The bridge keeps it so a section header and its rows paint
		// in the host's roles instead of the terminal's defaults.
		setWidget.call(surface, SIDEBAR_WIDGET_KEY, (tui: unknown, theme?: unknown) => {
			captured = isRecord(tui) ? (tui as SidebarTuiLike) : undefined;
			setSectionTheme(theme);
			// The renderer and the interception are installed from inside the factory: that is the first
			// moment a `tui` exists, and the contributor registration is idempotent per owner, so a
			// re-mount cannot double a card.
			installSectionRail();
			let wired = installSidebarBackend(() => captured).installed;
			// The same hand-out is the only way to the conversation component and to the rail component,
			// so both card-style wrappers arm here too — never at module load, never twice (their own
			// marker decides), and every absence is a reported outcome instead of a throw inside the
			// host's factory. The captured `tui` is also what a repaint request is made through, so it is
			// remembered first: a later rail attach (the fullscreen layout may not be mounted yet) reads
			// it from there.
			setRepaintHost(captured);
			installCardStyleTransform(captured);
			installRailCardStyleTransform(captured);
			// Pi mounts this widget BEFORE Gentle Shell's own rail parts register, so the attempt above
			// legitimately finds no map and the whole session would stay unwired. Measured on pi 1.9.0 at
			// 140x45: the map exists later in the session, while this widget's `render` is called only
			// during the first frames — so `render` alone is not a reliable trigger. One bounded retry
			// therefore repeats the attempt until the map appears; the frame it succeeds in is asked for
			// explicitly, exactly the pair the host's own part owners perform, and the retry stops for
			// good once wired. Nothing else about the widget changes: it still paints no rows.
			const wire = (): boolean => {
				if (wired) return true;
				// This arm's session is over: its tui is not read again.
				if (generation !== sessionState().generation) return false;
				if (!installSidebarBackend(() => captured).installed) return false;
				wired = true;
				requestSurfaceRepaint({ cause: LATE_RAIL_MAP_CAUSE, surfaces: ["rail"] });
				return true;
			};
			let attempts = wired ? 0 : RAIL_RETRY_ATTEMPTS;
			if (!wired && generation === sessionState().generation) {
				const retry = setInterval(() => {
					if (wire() || --attempts <= 0) {
						clearInterval(retry);
						const state = sessionState();
						if (state.retry === retry) state.retry = undefined;
					}
				}, RAIL_RETRY_DELAY_MS);
				// Never hold Pi's process open for a host that never publishes a rail map.
				retry.unref?.();
				sessionState().retry = retry;
			}
			return {
				// A frame is the free second trigger: a host that publishes the map between two retries is
				// wired before the rows are drawn, and the retry above stops on its next tick.
				render: () => {
					wire();
					return [];
				},
				invalidate: () => {},
			};
		});
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		noteSidebarUnavailable(`setWidget threw: ${reason}`);
		return { outcome: "set-widget-threw", reason };
	}

	if (captured === undefined) {
		// The host accepted the factory but has not run it yet: there is nothing to intercept until it
		// does, and the reason is recorded instead of guessed.
		noteSidebarUnavailable("the setWidget factory has not run yet, so no tui is available");
		return { outcome: "awaiting-factory" };
	}
	return { outcome: "widget-installed" };
}

// ---------------------------------------------------------------------------------------------
// The old bridge: reported in the user's own channel
// ---------------------------------------------------------------------------------------------

/** The one sentence each coexistence is reported with, so the notice and a test quote the same text. */
export function oldBridgeNotice(state: "loaded" | "wrapped"): string {
	return state === "wrapped"
		? "pi-gentle-shell-api: the old odd-worktree shell API already wraps ctx.ui.custom, so these " +
				"rows are not armed a second time and no menu can receive them twice. Disable one of the two " +
				"packages to see this one's rows."
		: "pi-gentle-shell-api: the old odd-worktree shell API is loaded in this process. This package " +
				"arms beside it, so both packages' rows and sections can appear in the same session.";
}

function reportCoexistence(armed: ArmResult, ui: unknown): void {
	if (armed.oldBridge === undefined) return;
	recordNotice(oldBridgeNotice(armed.oldBridge), "warning");
	// The notice this arming just produced is delivered NOW. The flush at the top of this handler ran
	// before the arm, and waiting for the next `session_start` would tell the user too late to act.
	flushNotices(ui);
}

// ---------------------------------------------------------------------------------------------
// Arming and disarming the whole session
// ---------------------------------------------------------------------------------------------

/** Install the surfaces that need no `tui`, and the ONE resolver, in the order the module comment states. */
function installDesignWirings(pi: ShellExtensionApi): Disposer[] {
	return [
		// The `Sections` toggle rows: they need no `tui`, so a user can still see and toggle a section when
		// the rail cannot be reached. Registering twice replaces the provider in place.
		installSectionRows(),
		// The bridge's own `API card style` line (only while the host's own line cannot be extended) and
		// its `Card style` switch: rows that decide their shape when the menu is built.
		//
		// The switch is asked for here, unconditionally, because at this point no build has seen a host
		// menu yet. The RULE that keeps it from being a second line is in `./card-style-rows.ts`: the
		// package never paints a line under the host's own setting name while the host paints one, so the
		// registration is withdrawn by the first build that locates the host's own `Card style` line and
		// comes back only when the host has none of its own.
		installCardStyleRows(),
		installCardStyleSwitchRows(),
		// The per-tool DESIGN bus: the customize rows need no `tui`, and the ONE
		// `pi.registerToolRenderer` resolver is installed here and nowhere else. Pi resolves renderers
		// when it CONSTRUCTS a card, so this is early enough for every card of the session; returning
		// `next()` composes with Gentle Shell instead of replacing it. Both are idempotent through
		// process-global markers, so a second load or a rebind registers neither twice.
		installToolDesignRows(),
		// The MESSAGE-design lines, at this same point and for the same reason.
		installMessageDesignRows(),
	];
}

/**
 * Put the host back the way it was and withdraw everything this session installed. Called from
 * `session_shutdown`, and safe to call twice or from a second copy of the package.
 */
function disposeSession(): void {
	// The retry first: nothing below may be read by a timer that is still ticking.
	stopRailRetry();
	// The status lines: every key this package set is cleared with `undefined`, and the records survive
	// so the next session paints the same keys again.
	clearPluginStatus();
	// The rail: the host's own map methods and rails come back, and this package's contributor goes.
	setRailContributor(SECTION_RAIL_OWNER, undefined);
	disableSidebarBackend();
	// The row surfaces this session registered. Each disposer belongs to whatever copy installed the
	// provider and withdraws it through the shared slot, so one that throws must not keep the rest of
	// the shutdown from running.
	for (const dispose of sessionState().disposers.splice(0)) {
		try {
			dispose();
		} catch {
			// Already withdrawn by another copy: the session is going away either way.
		}
	}
	// The row interception last, so nothing above reads a half-disabled backend.
	disableCaptureBackend();
}

/**
 * The extension factory Pi calls once per load. It registers the two session handlers and arms
 * nothing: everything that touches the host belongs to `session_start`, where a `ctx` exists.
 */
export default function shellApiExtension(pi: ShellExtensionApi): void {
	pi.on("session_start", (_event, ctx: ShellSessionContext) => {
		// Without a UI there is no customize menu to reach, so there is nothing to arm. There is also no
		// `notify` to show a buffered notice with: those stay pending for the next UI session.
		if (ctx.hasUI !== true) return;

		// The REQUIRED host, checked at RUNTIME and BEFORE anything is armed. Every extension is loaded
		// before `session_start`, so this answer is real; the check runs again on every later event,
		// which is how a host that appears late is picked up (and how one that disappears is reported).
		// `checkGentleShell` records the answer and decides the warning budget: a missing host warns once
		// per absence and then stays silent.
		const presence = checkGentleShell(pi);
		// The in-TUI diagnostics channel: a notice produced at module load or by a previous arming has
		// been waiting for this moment. Delivered notices stay in the buffer afterwards.
		flushNotices(ctx.ui);
		if (!presence.present) {
			// Nothing below this line runs: no capture, no rows, no resolver, no widget, no status line.
			if (presence.warnNow) {
				warnMissingGentleShell(ctx.ui, presence.reason ?? "the host does not advertise Gentle Shell");
			}
			return;
		}

		// 1. The one selection reader, before any surface that reads a switch exists.
		installToolDesignSelectionStore();
		// 2. The row interception. A `ui` the old v1 bridge already wrapped is reported instead of
		// wrapped again; the rail and the designs below still install, because they are reached through
		// other seams and the notice names what is off.
		const armed = armShellApi(ctx.ui);
		reportCoexistence(armed, ctx.ui);
		// 3. The one visibility reader, before anything paints a section: the rail and the `Sections` rows
		// both read it, and without it a section whose stored flag is on would still be dropped.
		installSectionVisibilityOverride();
		// Then the rail contributor, then the tui hand-out that installs the rail backend and the
		// card-style wrappers inside the factory.
		installSectionRail();
		armSidebar(ctx.ui);
		// 4. The row surfaces and the ONE resolver.
		const disposers = installDesignWirings(pi);
		installToolDesignResolver(pi);
		// 5. The INTEGRATIONS lines, last: they report what actually armed.
		installPluginStatus(ctx.ui);
		// This arm's disposers replace whatever a previous arm recorded: the providers are shared through
		// the contract's registry, so the newest install is the one that owns the withdrawal.
		sessionState().disposers = disposers;
	});

	pi.on("session_shutdown", () => {
		disposeSession();
	});
}

/** Test-only seam; deliberately not re-exported from `./index.ts`. */
export function resetBridgeArmStateForTests(): void {
	stopRailRetry();
	const state = sessionState();
	state.disposers.length = 0;
	delete holder()[SESSION_STATE];
}
