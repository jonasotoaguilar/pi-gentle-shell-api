// The bridge's repaint half: one differential frame, asked of the host the widget factory handed us.
//
// Ported from `odd-worktree/tests/shell-api/repaint-api.test.ts` (12e9b9a). Two changes are forced
// by the v2 contract: a plugin's request is `shell.repaint()` (the contract's `repaint()`), so the
// last oracle test asserts the host half THROUGH the contract seam (`setRepaintHandler`) instead of
// the old published object; and a host with no frame request is reported by the contract's own
// `handler-threw` because the contract has exactly two reasons.

import assert from "node:assert/strict";
import test from "node:test";

import {
	HOST_SIDEBAR_CACHE,
	getRepaintDiagnostics,
	requestRepaint,
	requestSurfaceRepaint,
	resetRepaintForTests,
	setRepaintHost,
} from "../../src/bridge/repaint.ts";
import { createShellApi } from "../../src/contract/shell.ts";

interface HostCall {
	readonly name: "invalidate" | "requestRender";
	readonly args: readonly unknown[];
}

function recordingTui(options: { requestRender?: "present" | "absent" | "throws"; invalidate?: "present" | "throws" } = {}): {
	calls: HostCall[];
	host: Record<string, unknown>;
} {
	const calls: HostCall[] = [];
	const mode = options.requestRender ?? "present";
	const host: Record<string, unknown> = {
		terminal: {},
	};
	if (mode !== "absent") {
		host.requestRender = (force?: boolean): void => {
			calls.push({ name: "requestRender", args: force === undefined ? [] : [force] });
			if (mode === "throws") throw new Error("the host refused a frame");
		};
	}
	if (options.invalidate === "throws") {
		host.invalidate = (): void => {
			calls.push({ name: "invalidate", args: [] });
			throw new Error("this component refused to drop its frame");
		};
	}
	return { calls, host };
}

test.beforeEach(() => {
	resetRepaintForTests();
});

// The contract seam is process-wide and its handler is installed by the first captured host, so this
// case must run before any `setRepaintHost` in this file: a fresh process answers `no-handler`, and
// after a capture the same request is `handler-threw` with the reason recorded below.
test("shell.repaint() before any host is captured is the contract's no-handler", () => {
	const shell = createShellApi({ owner: "acme", contract: 2 });

	assert.deepEqual(shell.repaint(), { repainted: false, reason: "no-handler" });
});


test("requestRepaint asks for ONE differential frame and drops no cache", () => {
	const tui = recordingTui();
	setRepaintHost(tui.host);

	const trigger = requestRepaint();

	assert.deepEqual(
		tui.calls.map((call) => call.name),
		["requestRender"],
		"no tui.invalidate(): a plugin's wrapper reads its value on every pass",
	);
	assert.deepEqual(tui.calls[0]?.args, [], "a differential frame, not a forced full redraw");
	assert.deepEqual(trigger, {
		cause: "a plugin asked for a repaint",
		surfaces: ["conversation", "rail"],
		outcome: "repainted",
	});
	assert.deepEqual(getRepaintDiagnostics().lastTrigger, trigger);

	const terminal = tui.host.terminal as Record<symbol, { revision: number } | undefined>;
	assert.equal(terminal[HOST_SIDEBAR_CACHE]?.revision, 1, "invalidateSidebar(tui)'s one step");
});

test("a shell-api-owned surface asks for one differential frame plus the sidebar revision", () => {
	const tui = recordingTui();
	setRepaintHost(tui.host);

	const trigger = requestSurfaceRepaint({ cause: "card style → neon", surfaces: ["conversation"] });

	assert.deepEqual(tui.calls.map((call) => call.name), ["requestRender"]);
	assert.deepEqual(tui.calls[0]?.args, []);
	const terminal = tui.host.terminal as Record<symbol, { revision: number } | undefined>;
	assert.equal(terminal[HOST_SIDEBAR_CACHE]?.revision, 1, "invalidateSidebar(tui)'s step is kept");
	assert.deepEqual(trigger, {
		cause: "card style → neon",
		surfaces: ["conversation"],
		outcome: "repainted",
	});
	assert.deepEqual(getRepaintDiagnostics().lastTrigger, trigger);
});

test("with no host captured the request is reported, not thrown", () => {
	const trigger = requestRepaint();

	assert.deepEqual(trigger, {
		cause: "a plugin asked for a repaint",
		surfaces: ["conversation", "rail"],
		outcome: "unavailable",
		reason: "no tui has been captured, so no surface can be repainted",
	});
	assert.equal(getRepaintDiagnostics().hostCaptured, false);
	assert.deepEqual(getRepaintDiagnostics().lastTrigger, trigger);
});

test("a host whose own invalidate() throws cannot cost either path a frame", () => {
	const hostile = recordingTui({ invalidate: "throws" });
	setRepaintHost(hostile.host);

	assert.equal(requestSurfaceRepaint({ cause: "card style → neon", surfaces: ["rail"] }).outcome, "repainted");
	assert.deepEqual(hostile.calls.map((call) => call.name), ["requestRender"], "the tree is never walked");
	assert.deepEqual(hostile.calls[0]?.args, []);
});

test("a captured object with no requestRender() is reported as unavailable", () => {
	setRepaintHost({ terminal: {} });

	const trigger = requestRepaint();

	assert.equal(trigger.outcome, "unavailable");
	assert.equal(trigger.reason, "the captured tui has no requestRender(), so no frame can be asked for");
});

test("a requestRender() that throws is reported, because the write landed and the screen did not", () => {
	const failing = recordingTui({ requestRender: "throws" });
	setRepaintHost(failing.host);

	const trigger = requestRepaint();

	assert.equal(trigger.outcome, "unavailable");
	assert.match(trigger.reason ?? "", /requestRender threw: the host refused a frame/u);
});

// ---------------------------------------------------------------------------------------------
// The contract seam: `shell.repaint()` reaches this host half
// ---------------------------------------------------------------------------------------------

test("a plugin's shell.repaint() reaches the captured host through the contract seam", () => {
	const tui = recordingTui();
	setRepaintHost(tui.host);
	const shell = createShellApi({ owner: "acme", contract: 2 });

	const result = shell.repaint();

	assert.deepEqual(result, { repainted: true }, "the contract reports the frame that happened");
	assert.deepEqual(tui.calls.map((call) => call.name), ["requestRender"]);
	const terminal = tui.host.terminal as Record<symbol, { revision: number } | undefined>;
	assert.equal(terminal[HOST_SIDEBAR_CACHE]?.revision, 1);
	assert.equal(getRepaintDiagnostics().lastTrigger?.outcome, "repainted", "the bridge's record agrees");
});

test("shell.repaint() on a host with no frame request is reported, never silently repainted", () => {
	setRepaintHost({ terminal: {} });
	const shell = createShellApi({ owner: "acme", contract: 2 });

	const result = shell.repaint();

	assert.deepEqual(result, { repainted: false, reason: "handler-threw" });
	assert.equal(getRepaintDiagnostics().lastTrigger?.outcome, "unavailable", "and the bridge names why");
});
