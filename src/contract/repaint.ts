// T7 / S2: one differential frame, asked of the host through a seam this module never touches itself.
//
// The original API's `requestRepaint()` was the only way a plugin could make a change it had just
// stored visible without waiting for the next unrelated rebuild, and it recorded whether the frame
// happened. Here that is two functions and one slot. `setRepaintHandler` is how a host installs the
// one function that can ask for a frame; `repaint()` calls it once and reports the outcome as a
// result object, because a plugin that had to catch a host's exception would be carrying the host's
// problem into its own code.
//
// The slot is `Symbol.for`, not module scope, for the same reason the registry is: an inlined bundle
// evaluates this source more than once, and every copy must meet at one handler. Nothing is written
// while this module is evaluated, so importing it again can never erase what a host installed.
//
// A frame is process-wide on purpose. The requesters are the handles of several plugins in one
// process, and one frame paints all of them, so two owners share one frame request and neither
// loses its request by asking second.

import type { RepaintHandler, RepaintResult } from "./types.ts";

/** Process-wide, versioned key a host reaches with `Symbol.for`, not with an import. */
export const REPAINT_HANDLER = Symbol.for("gentle-pi.shell-api/v2/repaint");

type SymbolHolder = { [key: symbol]: unknown };

/**
 * Install the one function that asks the host for a frame. A host (or the package's host seam) calls
 * this once; a later installation replaces the earlier one, because a process has one place to ask.
 */
export function setRepaintHandler(handler: RepaintHandler): void {
	(globalThis as unknown as SymbolHolder)[REPAINT_HANDLER] = handler;
}

/**
 * What sits on the slot, read defensively: a value that is not a function is not a handler, so it is
 * never called. The slot is shared with every other evaluation of this module, so anything may be
 * on it, and trusting it would turn a foreign value into a TypeError in plugin code.
 */
function repaintHandler(): RepaintHandler | undefined {
	const current = (globalThis as unknown as SymbolHolder)[REPAINT_HANDLER];
	return typeof current === "function" ? (current as RepaintHandler) : undefined;
}

/**
 * Ask the host for one differential frame. The outcome is returned, never thrown: a host with no
 * seam installed is reported as `no-handler`, and a host that refuses is reported as `handler-threw`
 * after exactly one call, so a frame the host declined is never asked for twice. Nothing is rebuilt
 * and no cache is dropped here: what a frame redraws belongs to the host that paints it.
 */
export function repaint(): RepaintResult {
	const handler = repaintHandler();
	if (handler === undefined) return { repainted: false, reason: "no-handler" };
	try {
		handler();
	} catch {
		return { repainted: false, reason: "handler-threw" };
	}
	return { repainted: true };
}
