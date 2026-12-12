/**
 * Arming: one entry point that puts the row interception on a `ctx.ui`, and reports what it did.
 *
 * Pi keeps ONE `ctx.ui` object per runner but rebuilds it on every bind, so the bridge arms from
 * `session_start` — possibly more than once per process, and against a fresh UI object each rebind.
 * Arming is therefore idempotent per TARGET, and the marker that makes it so lives on the target
 * itself (`./capture.ts`, `Symbol.for("gentle-pi.shell-api/v2/bridge/capture/wrapped")`), not on
 * module scope: a second evaluated copy of this package — every plugin inlines its own, so N copies
 * in one process is the normal case, not the exception — finds the first copy's wrapper and answers
 * `already-armed` without stacking a second one. This module adds no guard layer of its own for that;
 * a second marker would be a second thing to keep in agreement.
 *
 * ## The one backend
 *
 * The oracle (`odd-worktree/lib/shell-api/arm.ts`, 12e9b9a) chose between a hook backend that pushed
 * into the host's customize row-provider registry and this capture backend. T17 established that the
 * registry does not exist upstream: 0 hits for `Symbol.for("gentle-pi.customize-row-providers")`, no
 * name variant, and no trace in the host's history. This package therefore ships the capture backend
 * only — there is nothing to choose and nothing to fall back from.
 *
 * ## The old bridge is detected, never fought
 *
 * The v1 shell API published with `odd-worktree` wraps the same `ui.custom` with its own marker
 * (`Symbol.for("odd-worktree.capture.wrapped.v1")`) and publishes its object at
 * `Symbol.for("odd-worktree/shell-api/v1")`. Wrapping over it would inject both packages' rows into one
 * menu: two copies of every row, two framings, no way for either side to know. So arming reads the v1
 * evidence BEFORE it touches anything and reports it (`oldBridge`):
 *
 * - `wrapped` — the v1 wrapper is the live `custom`: nothing is armed, and the caller says why;
 * - `loaded` — the old package is in the process but this target is not wrapped (yet): arming is safe,
 *   and the coexistence is reported so a double menu is explainable instead of mysterious.
 *
 * Nothing here runs at import time: importing this module (or the package entry that calls it) has no
 * side effect on the host.
 */

import { installCaptureBackend } from "./capture.ts";

/** Which interception is active after arming. The capture backend is the only one this host has. */
export type ArmBackend = "capture" | "none";

/**
 * What arming decided. `status` reports this verbatim, so every branch that ends in "no rows
 * appeared" has a name here.
 */
export type ArmOutcome = "capture-armed" | "already-armed" | "no-ui" | "old-bridge";

export type ArmReason = "ui-missing" | "custom-missing";

/**
 * What the old v1 bridge of `odd-worktree` is doing in this process:
 * `absent`, loaded but not wrapping this target (`loaded`), or the live wrapper (`wrapped`).
 */
export type OldBridgeState = "absent" | "loaded" | "wrapped";

/** Where the v1 bridge publishes its object (`odd-worktree/lib/shell-api/api.ts:119`). */
export const V1_BRIDGE_API_SLOT: symbol = Symbol.for("odd-worktree/shell-api/v1");

/** The own-property marker the v1 capture backend leaves on the target it wrapped (`capture.ts:124`). */
export const V1_BRIDGE_CAPTURE_MARKER: symbol = Symbol.for("odd-worktree.capture.wrapped.v1");

export interface ArmResult {
	outcome: ArmOutcome;
	backend: ArmBackend;
	/** Present when nothing armed: no UI at all, or a UI without a customize surface. */
	reason?: ArmReason;
	/** Present only when the v1 bridge of `odd-worktree` was found in this process. */
	oldBridge?: Exclude<OldBridgeState, "absent">;
}

const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

/** Read one field without trusting an accessor: the host's object is a trust boundary. */
function readField(target: object, field: string): unknown {
	try {
		return (target as Record<string, unknown>)[field];
	} catch {
		return undefined;
	}
}

/**
 * Whether a marker on `target` names exactly `current`. The identity check is what separates a LIVE
 * wrapper from a stale marker: the v1 module leaves its marker behind after a disable, and a function
 * that is no longer the live `custom` is not wrapping anything.
 */
function markerNames(target: object, current: unknown): boolean {
	let marked: unknown;
	try {
		if (!Object.hasOwn(target, V1_BRIDGE_CAPTURE_MARKER)) return false;
		marked = (target as Record<symbol, unknown>)[V1_BRIDGE_CAPTURE_MARKER];
	} catch {
		return false;
	}
	return marked === current;
}

/**
 * What the old v1 bridge is doing here, read at use time (never cached: a package can be loaded after
 * this one, and a wrapper can be installed later in the session).
 *
 * Both shapes the v1 capture backend can leave are covered, for the same reason `./capture.ts` covers
 * them: when the instance owns `custom` the marker is on the instance, and when `custom` is inherited
 * the v1 backend wrapped the PROTOTYPE, so the marker is there.
 */
export function oldBridgeOn(ui: unknown): OldBridgeState {
	if (ui !== null && typeof ui === "object") {
		const current = readField(ui, "custom");
		if (typeof current === "function") {
			if (markerNames(ui, current)) return "wrapped";
			let proto: unknown;
			try {
				proto = Object.getPrototypeOf(ui);
			} catch {
				proto = undefined;
			}
			if (proto !== null && typeof proto === "object" && markerNames(proto, current)) return "wrapped";
		}
	}
	const published = holder()[V1_BRIDGE_API_SLOT];
	return published !== null && typeof published === "object" ? "loaded" : "absent";
}

/**
 * Arm the bridge against a `ctx.ui`-shaped object and report what happened. Safe to call on every
 * `session_start`, safe to call with a missing UI context, and safe to call from every copy of this
 * package in the process (reported, never thrown).
 */
export function armShellApi(ui: unknown): ArmResult {
	// Read the old bridge FIRST: a wrapper installed by the v1 package is the one case where wrapping
	// again would make the menu worse than not arming at all.
	const oldBridge = oldBridgeOn(ui);
	if (oldBridge === "wrapped") {
		return { outcome: "old-bridge", backend: "none", oldBridge };
	}
	const coexistence: { oldBridge?: "loaded" } = oldBridge === "loaded" ? { oldBridge } : {};

	const capture = installCaptureBackend(ui);
	if (capture.armed) return { outcome: "capture-armed", backend: "capture", ...coexistence };
	if (capture.outcome === "already-armed") {
		return { outcome: "already-armed", backend: "capture", ...coexistence };
	}

	// Nothing to wrap: distinguish "no UI context at all" from "a UI without a customize surface".
	const hasUi = ui !== null && typeof ui === "object";
	return {
		outcome: "no-ui",
		backend: "none",
		reason: hasUi ? "custom-missing" : "ui-missing",
		...coexistence,
	};
}
