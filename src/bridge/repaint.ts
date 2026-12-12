// The host half of a repaint: one DIFFERENTIAL frame, and the frame request a plugin can reach.
//
// The contract's `./contract/repaint.ts` owns the plugin-facing half (`repaint()` reports the
// outcome); this module owns the host half: remembering the `tui` Pi handed a widget factory,
// bumping Gentle Shell's own sidebar revision, asking for one frame, and recording what happened so
// a report can say why a toggle did nothing.
//
// Why a write needs a frame: Gentle Shell repaints a rail part only when its digest changes or when
// the layout's revision counter moves (`/home/jona/dev/upstream/gentle-shell/lib/shell-sidebar-layout.ts:310-350`),
// and the counter is bumped by a part owner:
//
// ```ts
// if (sidebarTui) invalidateSidebar(sidebarTui);   // lib/shell-sidebar-layout.ts:105-107
// host?.requestRender();                           // extensions/gentle-agents.ts:1173
// ```
//
// Both steps are performed against published state, never by importing the host's modules (Pi loads
// every extension through its own loader with `moduleCache: false`):
//
// 1. `invalidateSidebar(tui)` is `tui.terminal[CACHE].revision++`, where `CACHE` is
//    `Symbol.for("gentle-pi.experimental-sidebar.cache")` — the symbol the host declares and reads
//    (`lib/shell-sidebar-layout.ts:97-107`, `Symbol.for` so every loaded copy shares it);
// 2. `tui.requestRender()` — one differential frame (`lib/shell-sidebar-layout.ts:521,549`,
//    `extensions/gentle-agents.ts:1173`).
//
// The tree is deliberately never invalidated: `tui.invalidate()` drops every mounted component's
// frame cache and the next frame re-parses every Markdown message, which measured 753 ms against
// 21 ms at 600 children in the original. Neither is needed, because a wrapper re-applies its value
// to the host's already-rendered rows on every pass.
//
// All state sits on a `Symbol.for` slot: a reload, a rebind or a second inlined copy must meet the
// same record, and nothing runs at import time.

import { isRecord } from "../contract/input.ts";
import { setRepaintHandler } from "../contract/repaint.ts";

/** What a plugin-facing repaint records as its cause, so the diagnostics record reads as a sentence. */
const PLUGIN_REPAINT_CAUSE = "a plugin asked for a repaint";

/** Why nothing could be repainted: no host was captured at all. */
const NO_HOST_REASON = "no tui has been captured, so no surface can be repainted";

/** Why nothing could be repainted: the captured host has no frame request on it. */
const NO_FRAME_REQUEST_REASON = "the captured tui has no requestRender(), so no frame can be asked for";

/** The surfaces a style can paint. Order is the order the report prints. */
export const PAINT_SURFACES = ["conversation", "rail"] as const;

export type PaintSurface = (typeof PAINT_SURFACES)[number];

/**
 * The host's terminal-side frame cache (`lib/shell-sidebar-layout.ts:97-107`). Symbol-keyed, so every
 * separately loaded copy of the host shares one counter per terminal.
 */
export const HOST_SIDEBAR_CACHE: symbol = Symbol.for("gentle-pi.experimental-sidebar.cache");

/** Whether a surface's repaint path was reached, and why not when it was not. */
export interface SurfaceReach {
	reached: boolean;
	/** Only when `reached` is false: the attach outcome, e.g. `no-layout-root`. */
	reason?: string;
}

/** What one request did about the screen, as the diagnostics record prints it. */
export interface RepaintTrigger {
	/** What changed, as a person reads it: `section "acme.music" → hidden`. */
	cause: string;
	/** The surfaces that display it, and whose repaint was requested. */
	surfaces: PaintSurface[];
	outcome: "repainted" | "unavailable";
	/** Only for `unavailable`: why no frame could be requested. */
	reason?: string;
}

export interface RepaintDiagnostics {
	/** Whether a `tui` has been captured yet; without one nothing can be repainted. */
	hostCaptured: boolean;
	reach: Partial<Record<PaintSurface, SurfaceReach>>;
	lastTrigger?: RepaintTrigger;
}

/** The host object Pi hands the widget factory, as far as this module reads it. */
export type RepaintHost = Record<string, unknown>;

interface RepaintState {
	tui?: unknown;
	reach: Partial<Record<PaintSurface, SurfaceReach>>;
	lastTrigger?: RepaintTrigger;
}

/** Process-wide, like every other piece of bridge state. */
const REPAINT_STATE: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/repaint");

function repaintHost(): Record<symbol, RepaintState | undefined> {
	return globalThis as unknown as Record<symbol, RepaintState | undefined>;
}

/**
 * The slot's shape, checked before use so a value another copy or an older load left behind is
 * replaced rather than trusted. `tui` and `lastTrigger` are only ever copied or replaced wholesale,
 * and both readers re-validate what they read.
 */
function isRepaintStateLike(value: unknown): value is RepaintState {
	return isRecord(value) && isRecord(value.reach);
}

function repaintState(): RepaintState {
	const host = repaintHost();
	const existing = host[REPAINT_STATE];
	if (isRepaintStateLike(existing)) return existing;
	const created: RepaintState = { reach: {} };
	host[REPAINT_STATE] = created;
	return created;
}

/**
 * Remember the `tui` Pi handed the widget factory — the one documented hand-out, and the only object
 * whose `requestRender()` reaches the host's render loop.
 *
 * The contract seam is installed here, on the FIRST captured host, and never at import time: before a
 * host exists there is nothing to ask, so the contract's own `no-handler` is the honest answer. The
 * handler reads this slot at call time, so a later `setRepaintHost` (a rebind, another copy) is what
 * it uses — the handler itself never holds a stale `tui`.
 */
export function setRepaintHost(tui: unknown): void {
	repaintState().tui = tui;
	setRepaintHandler(() => {
		const trigger = requestRepaint();
		// The contract reports a refused frame by `handler-threw`, so an unavailable request is thrown
		// with the reason this module recorded. The write landed; the screen did not change, and that
		// difference must not read as success.
		if (trigger.outcome === "unavailable") throw new Error(trigger.reason ?? NO_HOST_REASON);
	});
}

/** The captured `tui`, for a caller that must attempt an attach before asking for a frame. */
export function getRepaintHost(): RepaintHost | undefined {
	const tui = repaintState().tui;
	return isRecord(tui) ? tui : undefined;
}

/** Record whether one surface's repaint path was reached (called where the attach is attempted). */
export function recordSurfaceReach(surface: PaintSurface, reach: SurfaceReach): void {
	repaintState().reach[surface] =
		reach.reached || reach.reason === undefined ? { reached: reach.reached } : { reached: false, reason: reach.reason };
}

/** The reach last recorded for one surface. */
export function getSurfaceReach(surface: PaintSurface): SurfaceReach | undefined {
	const reach = repaintState().reach[surface];
	return reach === undefined ? undefined : { ...reach };
}

/** Diagnostics snapshot for the report and for this module's own tests. */
export function getRepaintDiagnostics(): RepaintDiagnostics {
	const state = repaintState();
	const reach: Partial<Record<PaintSurface, SurfaceReach>> = {};
	for (const surface of PAINT_SURFACES) {
		const recorded = state.reach[surface];
		if (recorded !== undefined) reach[surface] = { ...recorded };
	}
	return {
		hostCaptured: state.tui !== undefined,
		reach,
		...(state.lastTrigger === undefined ? {} : { lastTrigger: { ...state.lastTrigger, surfaces: [...state.lastTrigger.surfaces] } }),
	};
}

/** Test-only seam; deliberately not re-exported from `./index.ts`. */
export function resetRepaintForTests(): void {
	const state = repaintState();
	delete state.tui;
	state.reach = {};
	delete state.lastTrigger;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Bump the host's cache revision exactly as `invalidateSidebar(tui)` does
 * (`lib/shell-sidebar-layout.ts:105-107`): `tui.terminal[CACHE].revision++`, creating the slot the
 * host creates on its first invalidate. Never throws: a terminal that cannot carry the slot is a
 * non-host object, and the `requestRender()` that follows is still worth attempting.
 */
function invalidateHostSidebar(tui: Record<string, unknown>): void {
	try {
		const terminal = tui.terminal;
		if (!isRecord(terminal)) return;
		const slot = terminal as Record<symbol, unknown>;
		const existing = slot[HOST_SIDEBAR_CACHE];
		if (isRecord(existing) && typeof existing.revision === "number") {
			existing.revision += 1;
			return;
		}
		slot[HOST_SIDEBAR_CACHE] = { revision: 1 };
	} catch {
		// A frozen terminal cannot be invalidated; the frame request below is still honest.
	}
}

/**
 * The one place a frame is asked for. Order matters and is asserted by the tests: the host's
 * terminal-side cache revision is bumped first, then one differential frame is requested. Returns the
 * trigger it recorded, including the reason the frame could not be requested.
 */
function requestFrame(input: { cause: string; surfaces: readonly PaintSurface[] }): RepaintTrigger {
	const state = repaintState();
	const record = (outcome: RepaintTrigger["outcome"], reason?: string): RepaintTrigger => {
		const trigger: RepaintTrigger = {
			cause: input.cause,
			surfaces: [...input.surfaces],
			outcome,
			...(reason === undefined ? {} : { reason }),
		};
		state.lastTrigger = trigger;
		return { ...trigger, surfaces: [...trigger.surfaces] };
	};

	const tui = state.tui;
	if (!isRecord(tui)) return record("unavailable", NO_HOST_REASON);
	const requestRender = tui.requestRender;
	if (typeof requestRender !== "function") return record("unavailable", NO_FRAME_REQUEST_REASON);

	invalidateHostSidebar(tui);
	try {
		requestRender.call(tui);
	} catch (error) {
		// A host that refuses a frame is reported, never swallowed: the write DID land, the screen did
		// not change, and only a report can distinguish that from "the toggle is broken".
		return record("unavailable", `requestRender threw: ${errorMessage(error)}`);
	}
	return record("repainted");
}

/**
 * Ask the host for a frame after a write to bridge-owned state. Recorded, never thrown: "the toggle
 * did nothing" must always have an answer.
 */
export function requestSurfaceRepaint(input: { cause: string; surfaces: readonly PaintSurface[] }): RepaintTrigger {
	return requestFrame(input);
}

/**
 * Ask for a repaint of everything the host draws: the bridge's own form of the request behind
 * `shell.repaint()`.
 */
export function requestRepaint(): RepaintTrigger {
	return requestFrame({ cause: PLUGIN_REPAINT_CAUSE, surfaces: PAINT_SURFACES });
}
