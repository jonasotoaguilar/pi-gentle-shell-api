// Row-placement regression cases: each one is a defect an independent verifier reproduced, so each
// one stays a test.
//
// Ported from `odd-worktree/tests/shell-api/row-placement-regression.test.ts` (12e9b9a). The
// adaptations, and why:
//
// - identity is `(owner, id)`, so a registration is `registerRows(owner, { id, page, ... })`;
// - a v2 row carries no category of its own, so the oracle's "a row's own category is its block
//   boundary" becomes "the provider's page is its block boundary" (the property it protects — a page
//   is never split, and a block never crosses into another page — is asserted unchanged);
// - a page is anchored to another OWNED page, never to a host page title (`docs/design/
//   identity-and-collisions.md`, decision L12), so the two "unplaced pages" cases now assert the
//   contract's `(order, owner, id)` page order instead of subscription order;
// - a landing's `reason` is the CONTRACT's refusal text, quoted verbatim, instead of the oracle
//   resolver's wording;
// - a diagnostic notice is prefixed with this package's name instead of `odd-worktree`.

import assert from "node:assert/strict";
import test from "node:test";

import { getRowPlacementLandings, resetBridgeBusStateForTests } from "../../src/bridge/bus.ts";
import {
	getCaptureDiagnostics,
	installCaptureBackend,
	resetCaptureStateForTests,
} from "../../src/bridge/capture.ts";
import { resetNoticesForTests, snapshotNotices } from "../../src/bridge/notices.ts";
import { resetRowNameRejectionsForTests } from "../../src/bridge/row-names.ts";
import { registerRows } from "../../src/contract/rows.ts";
import type { Row } from "../../src/contract/types.ts";
import { createFakeHost, type CustomFactory, type FakeRow, type FakeUiTarget } from "./fake-host.ts";

const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

const OWNER = "loon";
/** The prefix every notice from this package carries, so the source is never in doubt. */
const NOTICE_PREFIX = "pi-gentle-shell-api: ";

const row = (label: string): Row => ({
	label,
	preview: () => ({ title: label, sample: `${label}: what this row reads` }),
	action: () => {},
});

const labelText = (candidate: FakeRow): string =>
	typeof candidate.label === "function" ? candidate.label() : (candidate.label ?? "");
const labels = (rows: readonly FakeRow[]): string[] => rows.map(labelText);
const page = (rows: readonly FakeRow[], category: string): string[] =>
	rows.filter((candidate) => (candidate.category ?? "Settings") === category).map(labelText);

const hostRows = (): FakeRow[] => [
	{ category: "Cards", label: "Card bash: builtin", preview: () => ({ title: "Card bash", sample: "the host's own Cards row" }), action: () => {} },
	{ category: "Cards", label: "Card output: builtin", preview: () => ({ title: "Card output", sample: "the host's own Cards row" }), action: () => {} },
	{ category: "Banner", label: "Banner: builtin", preview: () => ({ title: "Banner", sample: "the host's own Banner row" }), action: () => {} },
	{ category: "Layout", label: "Layout: builtin", preview: () => ({ title: "Layout", sample: "the host's own Layout row" }), action: () => {} },
];

/** Call the `custom` a bare test surface currently has, with a factory of the test's own. */
const callCustom = (ui: FakeUiTarget, factory: CustomFactory): unknown => {
	const custom = ui.custom;
	if (typeof custom !== "function") throw new Error("fake host: ui.custom disappeared");
	return custom(factory);
};

/** A throwing early host: the build appends first, then `afterAppend` mutates, then it throws. */
const throwingHostAfter = (providerRows: readonly Row[], afterAppend: (rows: FakeRow[]) => void = () => {}) => {
	const rows = hostRows();
	const originalError = new Error("factory exploded");
	const ui: FakeUiTarget = {
		custom: (factory: CustomFactory): unknown => factory(ui, undefined),
	};
	const host = {
		ui,
		build: (): unknown =>
			callCustom(ui, () => {
				rows.map((candidate) => candidate.category ?? "Settings");
				afterAppend(rows);
				throw originalError;
			}),
	};
	registerRows(OWNER, { id: "loon.injected", page: { host: "Layout" }, rows: () => providerRows });
	installCaptureBackend(host.ui);
	return { rows, host, originalError };
};

/** A host that maps its rows to labels but never derives pages: the late path injects. */
const lateOnlyHost = (rows: FakeRow[]) => {
	const ui: FakeUiTarget = {
		custom: (factory: CustomFactory): unknown => factory(ui, undefined),
	};
	return {
		rows,
		ui,
		build: (): unknown =>
			callCustom(ui, () => {
				rows.map((candidate) => candidate.label);
				return { invalidate: () => {} };
			}),
	};
};

test.beforeEach(() => {
	delete holder()[REGISTRY];
	resetBridgeBusStateForTests();
	resetCaptureStateForTests();
	resetRowNameRejectionsForTests();
	resetNoticesForTests();
});

test("a provider's page is its block boundary, and its rows never cross into another page", () => {
	// CHANGED (was "a row's own category is its block boundary, not the provider's declared
	// category"): a v2 row has no category — the declared page is the block boundary — so what is
	// pinned here is the property the oracle case protected: a page whose host rows are not contiguous
	// still receives one block, whole, and a consumed pair is never split.
	const pair = (label: string, value: string): FakeRow => ({
		category: "Cards",
		label,
		preview: () => ({ title: label, sample: "what this row reads" }),
		action: () => {},
		choice: { setting: "Pair", value, current: () => value === "first", applyOnMove: false },
	});
	// The Cards rows are not contiguous in the host array: the renderer still shows one Cards page.
	const rows: FakeRow[] = [
		pair("First value", "first"),
		{ category: "Banner", label: "Host banner", preview: () => ({ title: "Host banner", sample: "the host's own Banner row" }), action: () => {} },
		pair("Second value", "second"),
		{ category: "Layout", label: "Host layout", preview: () => ({ title: "Host layout", sample: "the host's own Layout row" }), action: () => {} },
	];
	const host = lateOnlyHost(rows);
	registerRows(OWNER, { id: "loon.plain", page: { host: "Cards" }, placement: "start", rows: () => [row("Plain row")] });
	installCaptureBackend(host.ui);

	host.build();

	const cards = page(rows, "Cards");
	assert.deepEqual(cards, ["Plain row", "First value", "Second value"]);
	const pairIndices = cards
		.map((label, index) => (label === "First value" || label === "Second value" ? index : -1))
		.filter((index) => index !== -1);
	assert.equal(pairIndices[1], (pairIndices[0] ?? 0) + 1, "the rendered Cards pair is never split");
	assert.deepEqual(page(rows, "Banner"), ["Host banner"], "the block never leaks into another page");
});

test("a provider that opts into nothing keeps the pre-feature tail append", () => {
	const rows = hostRows();
	const host = lateOnlyHost(rows);
	registerRows(OWNER, { id: "loon.top", page: { host: "Cards" }, placement: "start", rows: () => [row("Start row")] });
	registerRows(OWNER, { id: "loon.plain", page: { host: "Cards" }, rows: () => [row("Plain row")] });
	installCaptureBackend(host.ui);

	host.build();

	assert.deepEqual(labels(rows), [
		"Start row",
		"Card bash: builtin",
		"Card output: builtin",
		"Banner: builtin",
		"Layout: builtin",
		"Plain row",
	]);
	assert.deepEqual(page(rows, "Cards"), ["Start row", "Card bash: builtin", "Card output: builtin", "Plain row"]);
});

test("unplaced pages follow the host's pages in the contract's page order when another provider opts in", () => {
	// CHANGED (was "unplaced pages keep their subscription order"): a v2 page is `(owner, id)` and its
	// position is `(order, owner, id)` (`src/contract/order.ts`), so subscription order is exactly what
	// it must not be. The oracle's property — an unplaced page still appears, and another provider
	// opting in does not move it — is kept.
	const rows = hostRows();
	const host = createFakeHost({ rows });
	registerRows(OWNER, { id: "loon.top", page: { host: "Cards" }, placement: "start", rows: () => [row("Top row")] });
	registerRows(OWNER, { id: "loon.zeta", page: { own: { id: "zeta", title: "Zeta page" } }, rows: () => [row("Zeta row")] });
	registerRows(OWNER, { id: "loon.alpha", page: { own: { id: "alpha", title: "Alpha page" } }, rows: () => [row("Alpha row")] });
	installCaptureBackend(host.ui);

	host.buildMenu();

	assert.deepEqual([...new Set(host.categories())], ["Cards", "Banner", "Layout", "Alpha page", "Zeta page"]);
});

test("with no provider opting in, pages keep the contract's page order", () => {
	const rows = hostRows();
	const host = createFakeHost({ rows });
	registerRows(OWNER, { id: "loon.zeta", page: { own: { id: "zeta", title: "Zeta page" } }, rows: () => [row("Zeta row")] });
	registerRows(OWNER, { id: "loon.alpha", page: { own: { id: "alpha", title: "Alpha page" } }, rows: () => [row("Alpha row")] });
	installCaptureBackend(host.ui);

	host.buildMenu();

	assert.deepEqual([...new Set(host.categories())], ["Cards", "Banner", "Layout", "Alpha page", "Zeta page"]);
});

test("rollback restores a host row object that a provider handed back", async () => {
	const shared: FakeRow = {
		category: "Cards",
		label: "Shared row",
		preview: () => ({ title: "Shared row", sample: "what this row reads" }),
		action: () => {},
		choice: { setting: "Shared setting", value: "on", current: () => true, applyOnMove: false },
	};
	const rows: FakeRow[] = [
		shared,
		{ category: "Cards", label: "Card tail", preview: () => ({ title: "Card tail", sample: "the host's own Cards row" }), action: () => {} },
		{ category: "Banner", label: "Banner: builtin", preview: () => ({ title: "Banner", sample: "the host's own Banner row" }), action: () => {} },
		{ category: "Layout", label: "Layout: builtin", preview: () => ({ title: "Layout", sample: "the host's own Layout row" }), action: () => {} },
	];
	const host = createFakeHost({ rows, factoryResult: "promise" });
	registerRows(OWNER, { id: "loon.shared", page: { host: "Cards" }, rows: () => [row("Shared row")] });
	installCaptureBackend(host.ui);
	const before = [...rows];

	await host.buildMenu();

	assert.equal(rows.length, before.length, "same length");
	assert.ok(
		rows.every((candidate, index) => candidate === before[index]),
		"the host's own row objects come back in the host's own order",
	);
});

test("a read-only index skips the move instead of half-applying it", () => {
	const rows = hostRows();
	Object.defineProperty(rows, "1", {
		value: rows[1],
		writable: false,
		enumerable: true,
		configurable: true,
	});
	const host = lateOnlyHost(rows);
	registerRows(OWNER, { id: "loon.top", page: { host: "Cards" }, placement: "start", rows: () => [row("Placed row")] });
	installCaptureBackend(host.ui);

	assert.doesNotThrow(() => host.build());

	assert.deepEqual(labels(rows), [
		"Card bash: builtin",
		"Card output: builtin",
		"Banner: builtin",
		"Layout: builtin",
		"Placed row",
	]);
	assert.deepEqual(getCaptureDiagnostics().lastOutcome, { kind: "injected", injectedRows: 1 });

	// The landing record is what a status line reads for its `placement start → end` note: the block
	// did not move, and the recorded reason says why instead of repeating the plan.
	const landing = getRowPlacementLandings().find((entry) => entry.providerId === "loon.top");
	assert.equal(landing?.requested, "start");
	assert.equal(landing?.landed, "end");
	assert.match(landing?.reason ?? "", /read-only|would not accept|planned write/);
});

test("a frozen array after the provisional injection reports the landing it really got", () => {
	const rows = hostRows();
	const ui: FakeUiTarget = {
		custom: (factory: CustomFactory): unknown => factory(ui, undefined),
	};
	const host = {
		ui,
		build: (): unknown =>
			callCustom(ui, () => {
				rows.map((candidate) => candidate.category ?? "Settings");
				Object.freeze(rows);
				return { invalidate: () => {} };
			}),
	};
	registerRows(OWNER, { id: "loon.top", page: { host: "Layout" }, placement: "start", rows: () => [row("Top row")] });
	installCaptureBackend(host.ui);

	host.build();

	assert.deepEqual(labels(rows), [
		"Card bash: builtin",
		"Card output: builtin",
		"Banner: builtin",
		"Layout: builtin",
		"Top row",
	]);
	const landing = getRowPlacementLandings().find((entry) => entry.providerId === "loon.top");
	assert.equal(landing?.requested, "start");
	assert.equal(landing?.landed, "end");
	assert.match(landing?.reason ?? "", /frozen|read-only|would not accept|planned write/);
});

test("a recorded landing keeps the contract's exact fallback reason", () => {
	const rows = hostRows();
	const host = lateOnlyHost(rows);
	registerRows(OWNER, { id: "loon.lost", page: { host: "Layout" }, placement: { after: "loon.nope" }, rows: () => [row("Lost row")] });
	installCaptureBackend(host.ui);

	host.build();

	const landing = getRowPlacementLandings().find((entry) => entry.providerId === "loon.lost");
	assert.equal(landing?.requested, 'after "loon.nope"');
	assert.equal(landing?.landed, "end");
	// CHANGED: the reason the verifier pinned is now the CONTRACT's own refusal text, quoted as it is
	// recorded (`src/contract/rows.ts`), never re-worded by the capture backend.
	assert.equal(
		landing?.reason,
		'after "loon.nope" is not a row provider on this page, so this block landed at the end',
	);
});

test("an after anchor naming an unopted provider lands after that provider's tail block", () => {
	const rows = hostRows();
	const host = lateOnlyHost(rows);
	registerRows(OWNER, {
		id: "loon.anchor",
		// No placement and no order: this provider keeps the pre-feature tail append.
		page: { host: "Layout" },
		rows: () => [row("Anchor row")],
	});
	registerRows(OWNER, { id: "loon.after", page: { host: "Layout" }, placement: { after: "loon.anchor" }, rows: () => [row("After row")] });
	installCaptureBackend(host.ui);

	host.build();

	assert.deepEqual(page(rows, "Layout"), ["Layout: builtin", "Anchor row", "After row"]);
	const landing = getRowPlacementLandings().find((entry) => entry.providerId === "loon.after");
	assert.equal(landing?.requested, 'after "loon.anchor"');
	assert.equal(landing?.landed, 'after "loon.anchor"');
	assert.equal(landing?.reason, undefined);
});

test("two after followers of one unopted anchor keep the contract's order inside its tail block", () => {
	const rows = hostRows();
	const host = lateOnlyHost(rows);
	registerRows(OWNER, { id: "loon.anchor", page: { host: "Layout" }, rows: () => [row("Anchor row")] });
	registerRows(OWNER, { id: "loon.second", page: { host: "Layout" }, placement: { after: "loon.anchor" }, rows: () => [row("Second row")] });
	registerRows(OWNER, { id: "loon.first", page: { host: "Layout" }, placement: { after: "loon.anchor" }, rows: () => [row("First row")] });
	installCaptureBackend(host.ui);

	host.build();

	// Both followers hang off the ONE tail segment the unopted anchor owns, so they stay a block after
	// that anchor, in the contract's own order (id, since neither names one), and never drift into the
	// page's `end` slot.
	assert.deepEqual(page(rows, "Layout"), ["Layout: builtin", "Anchor row", "First row", "Second row"]);
	assert.deepEqual(
		getRowPlacementLandings()
			.filter((entry) => entry.providerId !== "loon.anchor")
			.map((entry) => [entry.providerId, entry.requested, entry.landed]),
		[
			["loon.first", 'after "loon.anchor"', 'after "loon.anchor"'],
			["loon.second", 'after "loon.anchor"', 'after "loon.anchor"'],
		],
	);
});

test("a throwing rollback removes only its tail append and never writes a retained read-only index", () => {
	const rows = hostRows();
	Object.defineProperty(rows, "1", {
		value: rows[1],
		writable: false,
		enumerable: true,
		configurable: true,
	});
	const before = [...rows];
	const host = createFakeHost({ rows, throwInsideFactory: true });
	registerRows(OWNER, { id: "loon.injected", page: { host: "Layout" }, rows: () => [row("Injected row")] });
	installCaptureBackend(host.ui);

	assert.throws(() => host.buildMenu(), /factory exploded/u);

	assert.equal(rows.length, before.length, "the baseline length comes back exactly");
	assert.ok(
		rows.every((candidate, index) => candidate === before[index]),
		"every retained host row keeps its exact element and index",
	);
	assert.equal(Object.hasOwn(rows, String(before.length)), false, "no phantom tail index");
	for (let index = 0; index < before.length; index += 1) {
		assert.equal(Object.hasOwn(rows, String(index)), true, `index ${index} is not a hole`);
	}
});

test("a pop'd appended row makes the rollback report what it found and could not remove", () => {
	const scenario = throwingHostAfter([row("Injected row")], (rows) => {
		rows.pop(); // the host removes one row this build appended, before it throws
	});

	assert.throws(() => scenario.host.build(), (error) => error === scenario.originalError);

	assert.deepEqual(
		snapshotNotices().entries.map((entry) => entry.message),
		[
			`${NOTICE_PREFIX}could not fully roll back the provisional rows: appended 1 row; ` +
				"1 already removed by the host; 0 removed by the shell API; 0 could not be removed. " +
				"The host menu was left as consistent as the array allowed.",
		],
	);
});

test("a throwing length descriptor trap never replaces the factory's own error", () => {
	const rows = hostRows();
	const initialLength = rows.length;
	let lengthDescriptorReads = 0;
	const proxyRows = new Proxy(rows, {
		getOwnPropertyDescriptor(target, property) {
			if (property === "length" && target.length > initialLength) {
				// `push` consults the descriptor once while it grows the array; the rollback's next read
				// is the one that traps, exactly the "after the provisional append" shape.
				lengthDescriptorReads += 1;
				if (lengthDescriptorReads > 1) throw new Error("length descriptor exploded");
			}
			return Reflect.getOwnPropertyDescriptor(target, property);
		},
	});
	const originalError = new Error("factory exploded");
	const ui: FakeUiTarget = {
		custom: (factory: CustomFactory): unknown => factory(ui, undefined),
	};
	const host = {
		ui,
		build: (): unknown =>
			callCustom(ui, () => {
				proxyRows.map((candidate) => candidate.category ?? "Settings");
				throw originalError;
			}),
	};
	registerRows(OWNER, { id: "loon.injected", page: { host: "Layout" }, rows: () => [row("Injected row")] });
	installCaptureBackend(host.ui);

	assert.throws(() => host.build(), (error) => error === originalError);
	assert.ok(
		snapshotNotices().entries.some(
			(entry) => entry.message.includes("could not be inspected or changed (an object)") && !entry.message.includes("length descriptor exploded"),
		),
		"the guarded rollback describes the refusing value without reading it",
	);
});

test("a clean rollback of every appended row emits no notice", () => {
	const scenario = throwingHostAfter([row("Injected one"), row("Injected two"), row("Injected three")]);

	assert.throws(() => scenario.host.build(), (error) => error === scenario.originalError);
	assert.deepEqual(snapshotNotices().entries, []);
	assert.deepEqual(labels(scenario.rows), labels(hostRows()));
});

test("a host pop of one of three appended rows reports host and shell API removals truthfully", () => {
	const scenario = throwingHostAfter([row("Injected one"), row("Injected two"), row("Injected three")], (rows) => rows.pop());

	assert.throws(() => scenario.host.build(), (error) => error === scenario.originalError);
	assert.deepEqual(labels(scenario.rows), labels(hostRows()));
	assert.deepEqual(
		snapshotNotices().entries.map((entry) => entry.message),
		[
			`${NOTICE_PREFIX}could not fully roll back the provisional rows: appended 3 rows; ` +
				"1 already removed by the host; 2 removed by the shell API; 0 could not be removed. " +
				"The host menu was left as consistent as the array allowed.",
		],
	);
});

test("a non-configurable appended index makes the rollback remove nothing", () => {
	let injected: FakeRow[] = [];
	const scenario = throwingHostAfter([row("Injected one"), row("Injected two"), row("Injected three")], (rows) => {
		injected = rows.slice(rows.length - 3);
		Object.defineProperty(rows, String(rows.length - 3), { configurable: false });
	});

	assert.throws(() => scenario.host.build(), (error) => error === scenario.originalError);
	assert.equal(scenario.rows.length, 7);
	assert.deepEqual(labels(scenario.rows), [...labels(hostRows()), "Injected one", "Injected two", "Injected three"]);
	injected.forEach((injectedRow, index) => {
		assert.equal(scenario.rows[4 + index], injectedRow, `appended row ${index} keeps its identity`);
	});
	for (let index = 0; index < 7; index += 1) {
		assert.equal(Object.hasOwn(scenario.rows, String(index)), true, `index ${index} is not a hole`);
	}
	assert.deepEqual(
		snapshotNotices().entries.map((entry) => entry.message),
		[
			`${NOTICE_PREFIX}could not fully roll back the provisional rows: index 4 is ` +
				"non-configurable; appended 3 rows; 0 already removed by the host; 0 removed by the " +
				"shell API; 3 could not be removed. The host menu was left as consistent as the array allowed.",
		],
	);
});

test("a throwing message getter on the rollback error is never inspected", () => {
	const rows = hostRows();
	const initialLength = rows.length;
	const hostile = new Error("descriptor exploded");
	Object.defineProperty(hostile, "message", {
		get() {
			throw new Error("message getter exploded");
		},
	});
	let lengthDescriptorReads = 0;
	const proxyRows = new Proxy(rows, {
		getOwnPropertyDescriptor(target, property) {
			if (property === "length" && target.length > initialLength) {
				lengthDescriptorReads += 1;
				if (lengthDescriptorReads > 1) throw hostile;
			}
			return Reflect.getOwnPropertyDescriptor(target, property);
		},
	});
	const originalError = new Error("factory exploded");
	const ui: FakeUiTarget = {
		custom: (factory: CustomFactory): unknown => factory(ui, undefined),
	};
	const host = {
		ui,
		build: (): unknown =>
			callCustom(ui, () => {
				proxyRows.map((candidate) => candidate.category ?? "Settings");
				throw originalError;
			}),
	};
	registerRows(OWNER, { id: "loon.injected", page: { host: "Layout" }, rows: () => [row("Injected row")] });
	installCaptureBackend(host.ui);

	assert.throws(() => host.build(), (error) => error === originalError);
	assert.ok(
		snapshotNotices().entries.some(
			(entry) => entry.message.includes("could not be inspected or changed (an object)") && !entry.message.includes("message getter exploded"),
		),
		"the rollback describes the hostile error without reading its message",
	);
});

test("swapping the last two appended rows removes all three and accounts for them", () => {
	const scenario = throwingHostAfter([row("Injected one"), row("Injected two"), row("Injected three")], (rows) => {
		const first = rows.length - 3;
		const last = rows[first + 2];
		rows[first + 2] = rows[first + 1] as FakeRow;
		if (last !== undefined) rows[first + 1] = last;
	});
	const hostBefore = [...scenario.rows];

	assert.throws(() => scenario.host.build(), (error) => error === scenario.originalError);
	assert.equal(scenario.rows.length, 4);
	assert.deepEqual(labels(scenario.rows), labels(hostRows()));
	scenario.rows.forEach((candidate, index) => {
		assert.equal(candidate, hostBefore[index], `host row ${index} keeps its identity`);
	});
	for (let index = 0; index < 4; index += 1) {
		assert.equal(Object.hasOwn(scenario.rows, String(index)), true, `index ${index} is not a hole`);
	}
	assert.deepEqual(
		snapshotNotices().entries.map((entry) => entry.message),
		[
			`${NOTICE_PREFIX}could not fully roll back the provisional rows: the host changed the ` +
				"appended rows before the rollback; appended 3 rows; 0 already removed by the host; " +
				"3 removed by the shell API; 0 could not be removed. The host menu was left as consistent as " +
				"the array allowed.",
		],
	);
});

test("a locked host row after the append leaves the build array byte-for-byte intact", () => {
	let buildLeft: FakeRow[] = [];
	const scenario = throwingHostAfter([row("Injected one"), row("Injected two"), row("Injected three")], (rows) => {
		rows.push(
			{ label: "Host extra one", preview: () => ({ title: "Host extra one", sample: "host" }), action: () => {} },
			{ label: "Host extra two", preview: () => ({ title: "Host extra two", sample: "host" }), action: () => {} },
		);
		Object.defineProperty(rows, String(rows.length - 2), { configurable: false, writable: false });
		buildLeft = [...rows];
	});

	assert.throws(() => scenario.host.build(), (error) => error === scenario.originalError);
	assert.equal(scenario.rows.length, 9);
	assert.equal(scenario.rows.length, buildLeft.length);
	scenario.rows.forEach((candidate, index) => {
		assert.equal(candidate, buildLeft[index], `index ${index} keeps its build-left identity`);
	});
	for (let index = 0; index < 9; index += 1) {
		assert.equal(Object.hasOwn(scenario.rows, String(index)), true, `index ${index} is not a hole`);
	}
	assert.deepEqual(
		snapshotNotices().entries.map((entry) => entry.message),
		[
			`${NOTICE_PREFIX}could not fully roll back the provisional rows: index 7 is ` +
				"non-configurable; appended 3 rows; 0 already removed by the host; 0 removed by the " +
				"shell API; 3 could not be removed. The host menu was left as consistent as the array allowed.",
		],
	);
});

test("a getter-only earlier splice target makes the rollback write nothing", () => {
	let buildLeft: FakeRow[] = [];
	let getterIndex = -1;
	const scenario = throwingHostAfter([row("Injected one"), row("Injected two"), row("Injected three")], (rows) => {
		rows.push(
			{ label: "Host extra one", preview: () => ({ title: "Host extra one", sample: "host" }), action: () => {} },
			{ label: "Host extra two", preview: () => ({ title: "Host extra two", sample: "host" }), action: () => {} },
		);
		// The splice writes the host's two later rows into the first two positions it removes. A
		// configurable getter-only accessor at the second target has no `writable` field, so it must be
		// rejected before the first target is written.
		getterIndex = rows.length - 4;
		const value = rows[getterIndex] as FakeRow;
		Object.defineProperty(rows, String(getterIndex), {
			configurable: true,
			enumerable: true,
			get() {
				return value;
			},
		});
		buildLeft = [...rows];
	});

	assert.throws(() => scenario.host.build(), (error) => error === scenario.originalError);
	assert.equal(getterIndex, 5);
	assert.equal(scenario.rows.length, 9);
	scenario.rows.forEach((candidate, index) => {
		assert.equal(candidate, buildLeft[index], `index ${index} keeps its build-left identity and value`);
	});
	assert.equal(scenario.rows[4], buildLeft[4], "the earlier splice target was not written");
	assert.notEqual(scenario.rows[4], buildLeft[7], "the first host-added row was not duplicated");
	assert.equal(new Set(scenario.rows).size, scenario.rows.length, "no row identity is duplicated");
	for (let index = 0; index < 9; index += 1) {
		assert.equal(Object.hasOwn(scenario.rows, String(index)), true, `index ${index} is not a hole`);
	}
	assert.deepEqual(
		snapshotNotices().entries.map((entry) => entry.message),
		[
			`${NOTICE_PREFIX}could not fully roll back the provisional rows: index 5 is ` +
				"read-only; appended 3 rows; 0 already removed by the host; 0 removed by the shell API; " +
				"3 could not be removed. The host menu was left as consistent as the array allowed.",
		],
	);
});

test("a setter-bearing accessor is refused before any write", () => {
	let buildLeft: FakeRow[] = [];
	let getterIndex = -1;
	let setterCalls = 0;
	const scenario = throwingHostAfter([row("Injected one"), row("Injected two"), row("Injected three")], (rows) => {
		rows.push(
			{ label: "Host extra one", preview: () => ({ title: "Host extra one", sample: "host" }), action: () => {} },
			{ label: "Host extra two", preview: () => ({ title: "Host extra two", sample: "host" }), action: () => {} },
		);
		// A setter is code, not a verifiable write: this one accepts the assignment syntactically and
		// throws the value away. It must never be reached.
		getterIndex = rows.length - 4;
		const value = rows[getterIndex] as FakeRow;
		Object.defineProperty(rows, String(getterIndex), {
			configurable: true,
			enumerable: true,
			get() {
				return value;
			},
			set() {
				setterCalls += 1;
			},
		});
		buildLeft = [...rows];
	});

	assert.throws(() => scenario.host.build(), (error) => error === scenario.originalError);
	assert.equal(getterIndex, 5);
	assert.equal(setterCalls, 0, "the rollback never invokes the host setter");
	assert.equal(scenario.rows.length, 9);
	scenario.rows.forEach((candidate, index) => {
		assert.equal(candidate, buildLeft[index], `index ${index} keeps its build-left identity and value`);
	});
	assert.equal(new Set(scenario.rows).size, scenario.rows.length, "no row identity is duplicated");
	for (let index = 0; index < 9; index += 1) {
		assert.equal(Object.hasOwn(scenario.rows, String(index)), true, `index ${index} is not a hole`);
	}
	assert.deepEqual(
		snapshotNotices().entries.map((entry) => entry.message),
		[
			`${NOTICE_PREFIX}could not fully roll back the provisional rows: index 5 is ` +
				"read-only; appended 3 rows; 0 already removed by the host; 0 removed by the shell API; " +
				"3 could not be removed. The host menu was left as consistent as the array allowed.",
		],
	);
});
