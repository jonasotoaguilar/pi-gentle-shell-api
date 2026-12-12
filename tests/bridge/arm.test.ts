// Arming: the one entry point that puts the row interception on a `ctx.ui`, and reports what it did.
//
// Ported from `odd-worktree/tests/shell-api/arm.test.ts` (12e9b9a). Three of its tests are NOT ported,
// because the backend they drive does not exist on this host — recorded here instead of weakened:
//
// - `selects the hook backend and patches nothing on ui`,
// - `an unusable hook shape falls back to capture and records why`,
// - `the same providers produce the same rows through either backend`
//
// all drive the oracle's `hook.ts`, which installs into the host's customize row-provider registry
// (`Symbol.for("gentle-pi.customize-row-providers")`). T17 established that this registry does not
// exist upstream: 0 hits for the symbol, no name variant and no trace in the host's history. This
// package therefore ships the capture backend ONLY, and there is no second backend to compare with.
//
// What the v2 contract changes in the remaining ports: a row provider is
// `registerRows(owner, { id, page, rows })` instead of the oracle's category-carrying provider, and the
// capture marker is this package's own `Symbol.for` slot, so a second evaluated copy of the module
// already resolves to `already-armed` without any guard in `arm.ts`.
//
// The two new cases the oracle did not have are the ones T24a is for: a SECOND evaluated copy of this
// package arms nothing twice (S3), and the old `odd-worktree` v1 bridge is detected and reported
// instead of being wrapped a second time (the migration of T11 is real, so coexistence is real).

import assert from "node:assert/strict";
import test from "node:test";

import { armShellApi, oldBridgeOn, V1_BRIDGE_API_SLOT, V1_BRIDGE_CAPTURE_MARKER } from "../../src/bridge/arm.ts";
import { getCaptureDiagnostics, resetCaptureStateForTests } from "../../src/bridge/capture.ts";
import { resetBridgeBusStateForTests } from "../../src/bridge/bus.ts";
import { registerRows } from "../../src/contract/rows.ts";
import type { Row } from "../../src/contract/types.ts";
import { createFakeHost, type CustomFactory } from "./fake-host.ts";

const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const CAPTURE_WRAPPED = Symbol.for("gentle-pi.shell-api/v2/bridge/capture/wrapped");

const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

/** The owner every provider in this suite registers under. */
const OWNER = "acme";

/**
 * The specifier of a second evaluation of the arm module: a query string re-evaluates it only, which
 * is what "two inlined copies of this package" looks like. Computed so `tsc` types it as a dynamic
 * import instead of resolving a URL query on disk.
 */
const armCopySpecifier = "../../src/bridge/arm.ts?second-copy";
const captureCopySpecifier = "../../src/bridge/capture.ts?second-copy";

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

test.beforeEach(() => {
	delete holder()[REGISTRY];
	resetBridgeBusStateForTests();
	resetCaptureStateForTests();
});

test.afterEach(() => {
	delete holder()[V1_BRIDGE_API_SLOT];
});

// ---------------------------------------------------------------------------------------------
// What arming installs, and what it reports
// ---------------------------------------------------------------------------------------------

test("arms capture on a ui that owns custom, and the rows reach the menu", () => {
	const host = createFakeHost();
	registerRows(OWNER, probeProvider("Captured row"));

	const result = armShellApi(host.ui);

	assert.deepEqual(result, { outcome: "capture-armed", backend: "capture" });
	assert.equal(getCaptureDiagnostics().armedTargets, 1);
	host.buildMenu();
	assert.deepEqual(host.rendered().slice(4), ["Captured row"]);
});

test("two session_start arms wrap once and inject once", () => {
	const host = createFakeHost();
	registerRows(OWNER, probeProvider("Once"));

	const first = armShellApi(host.ui);
	const second = armShellApi(host.ui);

	assert.deepEqual(first, { outcome: "capture-armed", backend: "capture" });
	assert.deepEqual(second, { outcome: "already-armed", backend: "capture" });
	assert.equal(getCaptureDiagnostics().armedTargets, 1, "one wrapper, not two");

	host.buildMenu();
	assert.deepEqual(
		host.rendered().filter((label) => label === "Once"),
		["Once"],
	);
	assert.equal(host.invalidateCount(), 1, "one invalidate per menu build");

	host.buildMenu();
	assert.deepEqual(
		host.rendered().filter((label) => label === "Once"),
		["Once"],
		"a second build of the same menu still injects once",
	);
	assert.equal(host.invalidateCount(), 1);
});

test("a prototype-only ui wraps where custom was found, and a second arm is a no-op", () => {
	const host = createFakeHost({ customShape: "prototype" });
	registerRows(OWNER, probeProvider("Proto row"));

	const first = armShellApi(host.ui);
	const second = armShellApi(host.ui);

	assert.deepEqual(first, { outcome: "capture-armed", backend: "capture" });
	assert.deepEqual(second, { outcome: "already-armed", backend: "capture" });
	assert.equal(Object.hasOwn(host.ui, "custom"), false, "the instance gained no own custom");
	const proto: object | null = Object.getPrototypeOf(host.ui) as object | null;
	assert.equal(
		proto === null ? false : Object.hasOwn(proto, CAPTURE_WRAPPED),
		true,
		"the prototype carries the wrapper",
	);

	host.buildMenu();
	assert.deepEqual(
		host.rendered().filter((label) => label === "Proto row"),
		["Proto row"],
	);
	assert.equal(host.invalidateCount(), 1);
});

test("a no-UI context is a reported no-op, not a throw", () => {
	assert.deepEqual(armShellApi(undefined), {
		outcome: "no-ui",
		backend: "none",
		reason: "ui-missing",
	});
	assert.deepEqual(armShellApi(null), {
		outcome: "no-ui",
		backend: "none",
		reason: "ui-missing",
	});
	assert.deepEqual(armShellApi({}), {
		outcome: "no-ui",
		backend: "none",
		reason: "custom-missing",
	});
});

test("importing the arm module has no side effects", async () => {
	const armedBefore = getCaptureDiagnostics().armedTargets;
	const mapBefore = Array.prototype.map;

	const fresh: typeof import("../../src/bridge/arm.ts") = await import(armCopySpecifier);

	assert.equal(getCaptureDiagnostics().armedTargets, armedBefore, "import arms nothing");
	assert.equal(Array.prototype.map, mapBefore, "import patches nothing");
	assert.equal(typeof fresh.armShellApi, "function");

	// A menu built without arming must show no provider rows: nothing armed itself on import.
	const host = createFakeHost();
	registerRows(OWNER, probeProvider("Must not appear"));
	host.buildMenu();
	assert.deepEqual(host.rendered().slice(4), []);
});

// ---------------------------------------------------------------------------------------------
// S3 — several copies in one process arm once
// ---------------------------------------------------------------------------------------------

test("a second evaluated copy of this package reports already-armed and stacks no wrapper", async () => {
	const host = createFakeHost();
	registerRows(OWNER, probeProvider("Once"));

	assert.deepEqual(armShellApi(host.ui), { outcome: "capture-armed", backend: "capture" });

	const freshArm: typeof import("../../src/bridge/arm.ts") = await import(armCopySpecifier);
	const freshCapture: typeof import("../../src/bridge/capture.ts") = await import(captureCopySpecifier);

	assert.deepEqual(freshArm.armShellApi(host.ui), { outcome: "already-armed", backend: "capture" });
	assert.deepEqual(
		freshCapture.installCaptureBackend(host.ui),
		{ armed: false, target: "instance", outcome: "already-armed" },
		"the marker is a Symbol.for slot on the target, so it is the same marker for every copy",
	);
	assert.equal(getCaptureDiagnostics().armedTargets, 1, "one wrapper across every copy");

	host.buildMenu();
	assert.deepEqual(
		host.rendered().filter((label) => label === "Once"),
		["Once"],
		"one copy of the rows, not one per copy",
	);
});

// ---------------------------------------------------------------------------------------------
// The old bridge: detected and reported, never fought
// ---------------------------------------------------------------------------------------------

/** The marker the v1 capture backend leaves on the target it wrapped (`odd-worktree` 12e9b9a). */
const V1_WRAPPED = V1_BRIDGE_CAPTURE_MARKER;

/**
 * A ui the old bridge already armed: its wrapper is the live `custom`, and the v1 marker names that
 * exact function — the shape `odd-worktree/lib/shell-api/capture.ts` leaves behind.
 */
const v1ArmedHost = () => {
	const host = createFakeHost();
	const hostCustom = host.ui.custom as CustomFactory;
	const wrapper = (factoryArg: CustomFactory, theme: unknown, ...rest: unknown[]) =>
		hostCustom(factoryArg, theme, ...rest);
	host.ui.custom = wrapper;
	Object.defineProperty(host.ui, V1_WRAPPED, { value: wrapper, enumerable: false, configurable: true });
	return { host, wrapper };
};

test("an old v1 bridge already wrapping custom is detected and reported, not wrapped again", () => {
	const { host, wrapper } = v1ArmedHost();
	registerRows(OWNER, probeProvider("Not a second copy"));

	assert.equal(oldBridgeOn(host.ui), "wrapped", "the live wrapper is recognised");

	const result = armShellApi(host.ui);

	assert.deepEqual(result, {
		outcome: "old-bridge",
		backend: "none",
		oldBridge: "wrapped",
	});
	assert.equal(host.ui.custom, wrapper, "the old bridge's wrapper is left exactly where it was");
	assert.equal(getCaptureDiagnostics().armedTargets, 0, "nothing of ours wrapped anything");
	host.buildMenu();
	assert.equal(
		host.rendered().includes("Not a second copy"),
		false,
		"the rows are not drawn twice into one menu",
	);
});

test("a stale v1 marker does not count as the old bridge", () => {
	const host = createFakeHost();
	// What a v1 wrapper retained by foreign code looks like after a disable: the marker survives, the
	// wrapper is not the live `custom` any more.
	const stale = (factoryArg: CustomFactory, theme: unknown, ...rest: unknown[]) =>
		(host.ui.custom as CustomFactory)(factoryArg, theme, ...rest);
	Object.defineProperty(host.ui, V1_WRAPPED, { value: stale, enumerable: false, configurable: true });

	assert.equal(oldBridgeOn(host.ui), "absent", "the marker alone names no live wrapper");
	assert.deepEqual(armShellApi(host.ui), { outcome: "capture-armed", backend: "capture" });
});

test("an old bridge loaded but not yet armed is reported beside the arm", () => {
	holder()[V1_BRIDGE_API_SLOT] = { schema: "odd-worktree/shell-api", contract: 1 };
	const host = createFakeHost();
	registerRows(OWNER, probeProvider("Armed beside"));

	assert.equal(oldBridgeOn(host.ui), "loaded", "the published v1 object is the other evidence");
	assert.deepEqual(armShellApi(host.ui), {
		outcome: "capture-armed",
		backend: "capture",
		oldBridge: "loaded",
	});
	assert.deepEqual(armShellApi(host.ui), {
		outcome: "already-armed",
		backend: "capture",
		oldBridge: "loaded",
	});
	assert.equal(getCaptureDiagnostics().armedTargets, 1);
});

test("no v1 bridge means no coexistence field at all", () => {
	const host = createFakeHost();

	assert.equal(oldBridgeOn(host.ui), "absent");
	assert.equal(Object.hasOwn(armShellApi(host.ui), "oldBridge"), false);
});
