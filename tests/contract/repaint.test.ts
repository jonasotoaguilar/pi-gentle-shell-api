// T7 / S2: `repaint()` asks the host for one differential frame and reports whether it happened.
//
// The original API's `requestRepaint()` recorded `repainted` or `unavailable` with a reason, so a
// plugin could make a toggle visible without waiting for the next unrelated rebuild and could tell
// whether it worked. Three properties make that a fact rather than a hope. The request is ONE call
// into one host-provided function, reached through a `Symbol.for` slot, so a bundle that evaluates
// this module twice still has one handler and a second evaluation cannot erase the installed one.
// Every outcome is a result object, never a throw, because a throwing host must not land in plugin
// code. And the request reads no state: it asks for a frame, it never drops a cache or re-runs a
// provider.

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
	CONTRACT_VERSION,
	REPAINT_HANDLER,
	SHELL_API,
	buildRows,
	createShellApi,
	registerRows,
	registerSection,
	renderSections,
	repaint,
	setRepaintHandler,
} from "../../src/contract/index.ts";
import * as repaintEntry from "../../src/contract/repaint.ts";
import type { RepaintResult, RowContext, SectionContext } from "../../src/contract/index.ts";

type SymbolHolder = { [key: symbol]: unknown };

function holder(): SymbolHolder {
	return globalThis as unknown as SymbolHolder;
}

function reset(): void {
	delete holder()[REPAINT_HANDLER];
	delete holder()[SHELL_API];
}

beforeEach(() => {
	reset();
});

// ---------------------------------------------------------------------------------------------
// Outcomes: a result object with one closed reason per failure, never a throw
// ---------------------------------------------------------------------------------------------

test("a shell with no installed handler reports the reason instead of throwing", () => {
	assert.deepEqual(repaint(), { repainted: false, reason: "no-handler" }, "no handler is a reported outcome");
	assert.doesNotThrow(() => repaint(), "a missing host seam never reaches plugin code as a throw");
});

test("a value on the slot that is not a function is reported, never called", () => {
	holder()[REPAINT_HANDLER] = "not-a-function";
	assert.deepEqual(repaint(), { repainted: false, reason: "no-handler" }, "the slot is read defensively, like the registry");
});

test("an installed handler runs exactly once and the request reports one frame", () => {
	let calls = 0;
	setRepaintHandler(() => {
		calls += 1;
	});
	assert.deepEqual(repaint(), { repainted: true }, "the handler ran and did not throw");
	assert.equal(calls, 1, "one request asks the host for one frame");
	assert.deepEqual(repaint(), { repainted: true });
	assert.equal(calls, 2, "a second request is one call more, not a repeat of the first");
});

test("a throwing handler is reported and the throw never reaches plugin code", () => {
	let calls = 0;
	setRepaintHandler(() => {
		calls += 1;
		throw new Error("the host refused the frame");
	});
	let result: RepaintResult | undefined;
	assert.doesNotThrow(() => {
		result = repaint();
	}, "a throwing host seam is a reported outcome, not an exception");
	assert.deepEqual(result, { repainted: false, reason: "handler-threw" });
	assert.equal(calls, 1, "a throw is reported once and never retried: one call, one frame");
});

// ---------------------------------------------------------------------------------------------
// The seam: one process-wide handler, however many times this module is evaluated
// ---------------------------------------------------------------------------------------------

test("a second module evaluation shares the one handler and never erases it", async () => {
	let calls = 0;
	setRepaintHandler(() => {
		calls += 1;
	});

	const specifier = "../../src/contract/repaint.ts?second-copy";
	const second = (await import(specifier)) as typeof repaintEntry;
	assert.notEqual(second.repaint, repaint, "the query suffix evaluates a fresh module instance");
	assert.deepEqual(second.repaint(), { repainted: true }, "evaluating the module again keeps the installed handler");
	assert.equal(calls, 1, "the second instance called the handler the first one installed");

	second.setRepaintHandler(() => {
		calls += 10;
	});
	assert.deepEqual(repaint(), { repainted: true }, "the first instance reaches the handler the second one installed");
	assert.equal(calls, 11, "one slot, so the last installation is the one every copy calls");
});

// ---------------------------------------------------------------------------------------------
// What a repaint is not: it rebuilds and drops nothing
// ---------------------------------------------------------------------------------------------

test("a repaint calls no provider, rebuilds no page and re-renders no section", () => {
	const shell = createShellApi({ owner: "acme", contract: CONTRACT_VERSION });
	let rowBodies = 0;
	let sectionBodies = 0;
	shell.rows.register({
		id: "notes",
		name: "Notes",
		page: { own: { id: "notes", title: "Notes" } },
		rows: () => {
			rowBodies += 1;
			return [];
		},
	});
	shell.sections.register({
		id: "notes",
		title: "Notes",
		lines: () => {
			sectionBodies += 1;
			return ["body"];
		},
	});
	const registered = shell.report();
	assert.equal(registered.accepted["rows"], 1, "the row provider is registered");
	assert.equal(registered.accepted["sections"], 1, "the section is registered");
	assert.deepEqual(registered.refused, [], "both registrations were accepted, so the counters below mean something");

	let frames = 0;
	setRepaintHandler(() => {
		frames += 1;
	});
	assert.deepEqual(shell.repaint(), { repainted: true });
	assert.equal(frames, 1, "the host was asked for one frame");
	assert.equal(rowBodies, 0, "a repaint does not call `rows(ctx)`");
	assert.equal(sectionBodies, 0, "a repaint does not call `lines(ctx)`");
	assert.deepEqual(shell.report().accepted, registered.accepted, "no cache was dropped and nothing was unregistered");

	// The providers do run when something really builds, so the zeroes above are a fact about
	// `repaint()` and not about a provider that cannot be called at all.
	const rowContext: RowContext = { theme: undefined, configHome: "/tmp/contract-repaint" };
	const sectionContext: SectionContext = { theme: "dark", width: 40 };
	buildRows({ owner: "acme", id: "notes" }, rowContext);
	renderSections(sectionContext);
	assert.equal(rowBodies, 1, "a build calls `rows(ctx)` once");
	assert.equal(sectionBodies, 1, "a render calls `lines(ctx)` once");
});

// ---------------------------------------------------------------------------------------------
// The handle: `repaint` belongs to it, needs no owner and is frozen like the rest
// ---------------------------------------------------------------------------------------------

test("the handle carries a frozen repaint that takes no owner and one frame paints every owner", () => {
	const app = createShellApi({ owner: "app", contract: CONTRACT_VERSION });
	const beta = createShellApi({ owner: "beta", contract: CONTRACT_VERSION });
	assert.equal(typeof app.repaint, "function", "repaint is on the handle");
	assert.equal(app.repaint.length, 0, "the handle already declared the owner, so the request takes no argument");
	assert.ok(Object.isFrozen(app), "the handle is frozen like the rest of its surface");
	assert.equal(Reflect.set(app, "repaint", () => {}), false, "a plugin cannot replace the frame request");
	assert.equal(app.repaint, beta.repaint, "the frame request is process-wide, so one frame paints both owners");

	let frames = 0;
	setRepaintHandler(() => {
		frames += 1;
	});
	assert.deepEqual(app.repaint(), { repainted: true });
	assert.deepEqual(beta.repaint(), { repainted: true });
	assert.equal(frames, 2, "each owner's request reaches the one handler, and neither is dropped");
});
