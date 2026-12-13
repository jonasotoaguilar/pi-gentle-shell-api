// The capture backend: the one moment the host's customize rows are reachable.
//
// Ported from `odd-worktree/tests/shell-api/capture.test.ts` (12e9b9a). What changed and why is
// listed per test where it changes; the three cross-cutting adaptations are:
//
// 1. identity is `(owner, id)`, so every `registerRows(provider)` call becomes
//    `registerRows(owner, { ...provider })`;
// 2. a provider's page is the contract's `page` reference: the oracle's `category` is
//    `page: { host: "<page name>" }` here, and a row no longer carries a category of its own
//    (`contract/types.ts` `Row` has none), so the page decides the category the host renders;
// 3. the placement order is the CONTRACT's (`buildRows`), so the oracle's "subscription order" for
//    blocks that opted into nothing is now the menu's own page order and then `(order, owner, id)`.
//
// The last section applies the row-name rule the bridge owns (`src/bridge/row-names.ts`), whose
// oracle assertions lived in `tests/shell-api/row-names.test.ts` and named the capture backend as the
// unit that owns them (T16). They are ported here, with the one assertion that needs the oracle's
// `getLastRowBuild()` record dropped: the same claim is asserted on the live menu rows, because the
// contract's build returns rows and keeps no per-provider record.
//
// The `Sections` preview set-aside from `tests/bridge/sections-preview.test.ts` (T15) is ported at the
// end too: "a factory that throws leaves the host's own preview functions exactly as they were". Its
// `Card style` splice assertions are set aside verbatim with T21 (`card-style-rows`), the unit that owns
// that line; every assertion about the host's own rows, their preview functions and the rollback is
// kept.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { getObservedHostCategories, resetBridgeBusStateForTests } from "../../src/bridge/bus.ts";
import {
	CARD_STYLE_FALLBACK_SETTING,
	CARD_STYLE_ROWS_PROVIDER_ID,
	cardStyleRowMode,
	installCardStyleRows,
	resetCardStyleRowStateForTests,
} from "../../src/bridge/card-style-rows.ts";
import { HOST_CARD_STYLE_SETTING } from "../../src/bridge/card-style-line.ts";
import { snapshotProviders } from "../../src/bridge/bus.ts";
import { getConfigHome } from "../../src/bridge/config.ts";
import {
	getCaptureDiagnostics,
	installCaptureBackend,
	resetCaptureStateForTests,
} from "../../src/bridge/capture.ts";
import { getRowNameRejections, resetRowNameRejectionsForTests } from "../../src/bridge/row-names.ts";
import { resetSharedSectionsPreviewForTests } from "../../src/bridge/sections-preview.ts";
import { SECTIONS_CATEGORY, installSectionRows } from "../../src/bridge/sections-rows.ts";
import { registerCardStyle } from "../../src/contract/card-styles.ts";
import { registerRows } from "../../src/contract/rows.ts";
import { registerSection } from "../../src/contract/sections.ts";
import type { Row, RowContext } from "../../src/contract/types.ts";
import { createFakeHost, type FakeRow, type FakeUiTarget } from "./fake-host.ts";

const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

/**
 * A config home of this file's own: the card-style wiring reads the selection document, and a test must
 * never read or write the one in the real home directory.
 */
let configHome: string;
let previousConfigHome: string | undefined;

test.before(() => {
	configHome = mkdtempSync(join(tmpdir(), "gsb-capture-"));
	previousConfigHome = process.env.GENTLE_PI_CONFIG_HOME;
	process.env.GENTLE_PI_CONFIG_HOME = configHome;
});

test.after(() => {
	if (previousConfigHome === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
	else process.env.GENTLE_PI_CONFIG_HOME = previousConfigHome;
	rmSync(configHome, { recursive: true, force: true });
});

/** The owner every provider in this suite registers under; a second owner appears only where named. */
const OWNER = "acme";

/**
 * The specifier of a second evaluation of the capture module: a query string re-evaluates it only.
 * Computed so `tsc` types it as a dynamic import instead of resolving a URL query on disk.
 */
const captureCopySpecifier = "../../src/bridge/capture.ts?second-copy";

const MARK_RULE = "a row name is one to three plain words with no arrow, colon, dot, pipe, slash or bracket";
const WORD_RULE = "a row name is one to three plain words";

const row = (label: string): Row => ({
	label,
	preview: () => ({ title: label, sample: `${label}: what this row reads` }),
	action: () => {},
});

const choiceRow = (setting: string, label: string, value: string, current: boolean): Row => ({
	label,
	preview: () => ({ title: label, sample: `${label}: what this row reads` }),
	choice: { setting, value, current: () => current },
	action: () => {},
});

/** A provider's toggle: two consecutive rows sharing the line name. */
const toggle = (setting: string, label: string, values: [string, string]): Row[] =>
	values.map((value) => choiceRow(setting, label, value, value === values[0]));

/** Labels as the host would render them, including function labels. */
const rowLabels = (rows: readonly FakeRow[]): string[] =>
	rows.map((candidate) => (typeof candidate.label === "function" ? candidate.label() : (candidate.label ?? "")));

/** A host that maps its rows to labels only, so the provisional early path proves nothing. */
const lateOnlyHost = (rows: FakeRow[]) => {
	const ui: FakeUiTarget = {
		custom: (factory) => factory(ui, undefined),
	};
	return {
		rows,
		ui,
		build: (): unknown =>
			ui.custom?.(() => {
				rows.map((candidate) => candidate.label);
				return { invalidate: () => {} };
			}),
	};
};

const hostRows = (): FakeRow[] => [
	{ category: "Cards", label: "Card bash: builtin", preview: () => ({ title: "Card bash: builtin", sample: "the host's own Cards row" }), action: () => {} },
	{ category: "Cards", label: "Card output: builtin", preview: () => ({ title: "Card output: builtin", sample: "the host's own Cards row" }), action: () => {} },
	{ category: "Banner", label: "Banner: builtin", preview: () => ({ title: "Banner: builtin", sample: "the host's own Banner row" }), action: () => {} },
	{ category: "Layout", label: "Layout: builtin", preview: () => ({ title: "Layout: builtin", sample: "the host's own Layout row" }), action: () => {} },
];

test.beforeEach(() => {
	delete holder()[REGISTRY];
	resetBridgeBusStateForTests();
	resetCaptureStateForTests();
	resetRowNameRejectionsForTests();
	resetSharedSectionsPreviewForTests();
	resetCardStyleRowStateForTests();
});

// ---------------------------------------------------------------------------------------------
// Arming
// ---------------------------------------------------------------------------------------------

test("installs on the instance and injects provider rows after the host's own rows", () => {
	const host = createFakeHost();
	registerRows(OWNER, {
		id: "acme.one",
		page: { host: "Cards" },
		rows: () => [row("Provider one"), row("Provider two")],
	});

	const result = installCaptureBackend(host.ui);

	assert.equal(result.armed, true);
	assert.equal(result.target, "instance");
	assert.equal(result.outcome, "armed");

	const component = host.buildMenu();

	assert.deepEqual(host.rendered(), [
		"Card bash: builtin",
		"Card output: builtin",
		"Banner: builtin",
		"Layout: builtin",
		"Provider one",
		"Provider two",
	]);
	assert.equal(host.invalidateCount(), 1, "invalidate is called once after injecting");
	assert.ok(component !== undefined, "the adapter is returned unchanged");
	assert.equal(
		"rows" in (component as object),
		false,
		"the adapter hides the rows — duck-typing options.rows never matches",
	);
	assert.deepEqual(getCaptureDiagnostics().lastOutcome, { kind: "injected", injectedRows: 2 });
});

test("installs on the prototype when the instance has no own custom", () => {
	const host = createFakeHost({ customShape: "prototype" });
	registerRows(OWNER, { id: "acme.proto", page: { host: "Cards" }, rows: () => [row("Proto one")] });

	const result = installCaptureBackend(host.ui);

	assert.equal(result.armed, true);
	assert.equal(result.target, "prototype");
	assert.equal(
		Object.prototype.hasOwnProperty.call(host.ui, "custom"),
		false,
		"wrapping the prototype must not create an own property on the instance",
	);

	host.buildMenu();

	assert.deepEqual(host.rendered().slice(-1), ["Proto one"]);
});

test("two providers coexist in one menu, in the menu's page order", () => {
	// CHANGED (was "in subscription order"): a block that opts into nothing keeps the pre-feature tail
	// append, and the tail is the menu's own page order — never the order the plugins happened to load
	// in, which is what identity `(owner, id)` exists to remove.
	const host = createFakeHost();
	registerRows(OWNER, { id: "acme.first", page: { host: "Banner" }, rows: () => [row("Second b")] });
	registerRows(OWNER, { id: "acme.second", page: { host: "Cards" }, rows: () => [row("First a")] });
	installCaptureBackend(host.ui);

	host.buildMenu();
	const rows = host.liveRows();

	assert.deepEqual(
		rows.slice(4).map((candidate) => [candidate.category, candidate.label]),
		[
			["Cards", "First a"],
			["Banner", "Second b"],
		],
		"the host's own page order decides, not the registration order",
	);
});

test("a second install on the same ui does not double-wrap", () => {
	const host = createFakeHost();
	registerRows(OWNER, { id: "acme.once", page: { host: "Cards" }, rows: () => [row("Once")] });

	assert.equal(installCaptureBackend(host.ui).outcome, "armed");
	const second = installCaptureBackend(host.ui);
	assert.equal(second.armed, false);
	assert.equal(second.outcome, "already-armed");

	host.buildMenu();

	assert.deepEqual(
		host.rendered().filter((label) => label === "Once"),
		["Once"],
		"rows injected exactly once",
	);
	assert.equal(host.invalidateCount(), 1);
	assert.equal(getCaptureDiagnostics().armedTargets, 1);
});

test("a rebind hands the instance a new custom, and the next install rearms", () => {
	const host = createFakeHost();
	registerRows(OWNER, { id: "acme.rebind", page: { host: "Cards" }, rows: () => [row("Once")] });

	assert.equal(installCaptureBackend(host.ui).outcome, "armed");
	// A `/reload` that resolves the surface again leaves a different function on the same object.
	host.ui.custom = (factory) => factory(host.ui, undefined);
	const again = installCaptureBackend(host.ui);

	assert.equal(again.outcome, "armed", "the marker holds the EXACT wrapper, so another function is not certified");
	assert.equal(getCaptureDiagnostics().armedTargets, 1, "the replaced wrapper is not counted twice");

	host.buildMenu();

	assert.deepEqual(host.rendered().filter((label) => label === "Once"), ["Once"]);
});

test("a second inlined copy arms once and keeps the first copy's state", async () => {
	// The package is inlined into every plugin, so two evaluated copies meet on the `Symbol.for` slot.
	// Neither may arm a target twice, and neither may lose what the other recorded.
	const copy: typeof import("../../src/bridge/capture.ts") = await import(captureCopySpecifier);
	const host = createFakeHost();
	registerRows(OWNER, { id: "acme.copied", page: { host: "Cards" }, rows: () => [row("Once")] });
	assert.equal(installCaptureBackend(host.ui).outcome, "armed");

	const second = copy.installCaptureBackend(host.ui);

	assert.equal(second.outcome, "already-armed", "the wrapper it found is the one the shared slot remembers");
	assert.equal(copy.getCaptureDiagnostics().armedTargets, 1, "one wrapper, not two");
	assert.equal(getCaptureDiagnostics().armedTargets, 1, "the first copy reads the same count");

	host.buildMenu();

	assert.deepEqual(host.rendered().filter((label) => label === "Once"), ["Once"], "the first copy's wrapper injected once");
	assert.deepEqual(
		copy.getCaptureDiagnostics().lastOutcome,
		{ kind: "injected", injectedRows: 1 },
		"the second copy reads the build the first one made",
	);

	copy.disableCaptureBackend();

	assert.equal(getCaptureDiagnostics().armedTargets, 0, "the first copy sees the second copy's disarm");
	assert.equal(Object.prototype.hasOwnProperty.call(host.ui, "custom"), true);
});

// ---------------------------------------------------------------------------------------------
// Host rows are never collateral damage
// ---------------------------------------------------------------------------------------------

test("with nothing registered the host's own rows render unchanged", () => {
	const host = createFakeHost();
	const before = [...host.liveRows()];
	installCaptureBackend(host.ui);

	host.buildMenu();

	assert.deepEqual(host.rendered(), rowLabels(before), "the host's own labels, in its own order");
	assert.equal(host.liveRows().length, before.length, "no row was added");
	before.forEach((candidate, index) => {
		assert.equal(host.liveRows()[index], candidate, `host row ${index} keeps its identity`);
	});
});

test("a throwing provider loses only its own rows and is recorded", () => {
	const host = createFakeHost();
	registerRows(OWNER, { id: "acme.before", page: { host: "Cards" }, rows: () => [row("Before ok")] });
	registerRows(OWNER, {
		id: "acme.boom",
		page: { host: "Banner" },
		rows: () => {
			throw new Error("provider exploded");
		},
	});
	registerRows(OWNER, { id: "acme.after", page: { host: "Layout" }, rows: () => [row("After ok")] });
	installCaptureBackend(host.ui);

	host.buildMenu();

	assert.deepEqual(
		host.rendered().slice(4),
		["Before ok", "After ok"],
		"the host's own rows and every other provider are untouched",
	);
	// CHANGED: the contract's failure record is `(owner, provider, detail)`; the oracle's
	// `{ providerId, message, rowsDropped }` is the same fact with its identity made explicit.
	assert.deepEqual(getCaptureDiagnostics().lastFailures, [
		{ owner: OWNER, provider: "acme.boom", detail: "provider exploded" },
	]);
});

test("rows from a provider that throws part-way are all dropped, not half-applied", () => {
	const host = createFakeHost();
	registerRows(OWNER, {
		id: "acme.partial",
		page: { host: "Cards" },
		rows: () => {
			const built: Row[] = [row("kept?")];
			// Building the second row throws: the first must not leak into the menu.
			const explode = (): Row => {
				throw new Error("second row exploded");
			};
			built.push(explode());
			return built;
		},
	});
	installCaptureBackend(host.ui);

	host.buildMenu();

	assert.deepEqual(host.rendered().slice(4), []);
	assert.deepEqual(getCaptureDiagnostics().lastFailures, [
		{ owner: OWNER, provider: "acme.partial", detail: "second row exploded" },
	]);
});

// ---------------------------------------------------------------------------------------------
// What a provider is handed, and what it may not mutate
// ---------------------------------------------------------------------------------------------

test("the page fills a row's missing category, and the provider's row is not mutated", () => {
	// CHANGED (was "provider.category fills a row's missing category"): a v2 row carries no category of
	// its own — the declared page is the category — so the two rows below come from two pages and both
	// keep their own page.
	const host = createFakeHost();
	const onBanner = row("Own page");
	const onLayout = row("Inherited page");
	registerRows(OWNER, { id: "acme.pages", page: { host: "Banner" }, rows: () => [onBanner, onLayout] });
	installCaptureBackend(host.ui);

	host.buildMenu();
	const injected = host.liveRows().slice(4);

	assert.deepEqual(
		injected.map((candidate) => candidate.category),
		["Banner", "Banner"],
		"both rows read the page the provider declared",
	);
	assert.equal(Object.hasOwn(onBanner, "category"), false, "the row the provider returned is not mutated");
	assert.notEqual(injected[0], onBanner, "the row the menu holds is not the provider's own object");
});

test("providers receive the active theme and the resolved config home", () => {
	const theme = { name: "theme-under-test" };
	const host = createFakeHost({ theme });
	let received: RowContext | undefined;
	registerRows(OWNER, {
		id: "acme.ctx",
		page: { host: "Cards" },
		rows: (ctx) => {
			received = ctx;
			return [];
		},
	});
	installCaptureBackend(host.ui);

	host.buildMenu();

	assert.equal(received?.theme, theme, "the factory's second argument is the theme");
	assert.equal(received?.configHome, getConfigHome());
});

// ---------------------------------------------------------------------------------------------
// The patch is always taken back
// ---------------------------------------------------------------------------------------------

test("Array.prototype.map identity is restored on success", () => {
	const host = createFakeHost();
	registerRows(OWNER, { id: "acme.map", page: { host: "Cards" }, rows: () => [row("Row")] });
	installCaptureBackend(host.ui);
	const before = Array.prototype.map;

	host.buildMenu();

	assert.equal(Array.prototype.map, before);
});

test("Array.prototype.map identity is restored when the factory throws", () => {
	const host = createFakeHost({ throwInsideFactory: true });
	registerRows(OWNER, { id: "acme.throw", page: { host: "Cards" }, rows: () => [row("Row")] });
	installCaptureBackend(host.ui);
	const before = Array.prototype.map;

	assert.throws(() => host.buildMenu(), /factory exploded/);

	assert.equal(Array.prototype.map, before);
});

test("Array.prototype.map identity is restored when the captured array is not a row array", () => {
	const host = createFakeHost({ mapOnlyNonRows: true });
	registerRows(OWNER, { id: "acme.nonrow", page: { host: "Cards" }, rows: () => [row("Must not appear")] });
	installCaptureBackend(host.ui);
	const before = Array.prototype.map;

	host.buildMenu();

	assert.equal(Array.prototype.map, before);
	assert.deepEqual(
		host.rendered().filter((label) => label === "Must not appear"),
		[],
		"a plain array of numbers is never injected into",
	);
	assert.equal(host.invalidateCount(), 0, "nothing was injected, so nothing was invalidated");
	assert.deepEqual(getCaptureDiagnostics().lastOutcome, {
		kind: "uncaptured",
		injectedRows: 0,
		reason: "no-capture",
	});
});

test("an async factory is returned unchanged and recorded as uncaptured", async () => {
	const host = createFakeHost({ factoryResult: "promise" });
	registerRows(OWNER, { id: "acme.async", page: { host: "Cards" }, rows: () => [row("Late row")] });
	installCaptureBackend(host.ui);
	const before = Array.prototype.map;

	const result = host.buildMenu();

	assert.ok(result instanceof Promise, "the promise is returned unchanged");
	await result;
	assert.equal(Array.prototype.map, before);
	assert.deepEqual(getCaptureDiagnostics().lastOutcome, {
		kind: "uncaptured",
		injectedRows: 0,
		reason: "async-factory",
	});
});

test("the same menu built twice injects once", () => {
	const host = createFakeHost();
	registerRows(OWNER, { id: "acme.twice", page: { host: "Cards" }, rows: () => [row("Once")] });
	installCaptureBackend(host.ui);

	host.buildMenu();
	host.buildMenu();

	assert.deepEqual(host.rendered().filter((label) => label === "Once"), ["Once"]);
	assert.equal(host.invalidateCount(), 1, "the second build marks the array and skips injection");
	assert.deepEqual(getCaptureDiagnostics().lastOutcome, { kind: "already-injected", injectedRows: 0 });
});

test("a throwing nested custom call neither loses the outer patch nor double-installs it", () => {
	const host = createFakeHost();
	registerRows(OWNER, { id: "acme.outer", page: { host: "Cards" }, rows: () => [row("Outer row")] });
	installCaptureBackend(host.ui);
	const before = Array.prototype.map;

	// The outer factory triggers another wrapped `custom` call whose factory throws, then keeps
	// building its own menu. If the nested call had installed its own patch and restored `map` in its
	// own `finally`, the outer patch would be gone and the outer rows array would never be captured.
	let outerInvalidations = 0;
	const outerRows: FakeRow[] = [
		{ category: "Cards", label: "Outer: builtin one", preview: () => ({ title: "Outer one", sample: "outer" }), action: () => {} },
		{ category: "Cards", label: "Outer: builtin two", preview: () => ({ title: "Outer two", sample: "outer" }), action: () => {} },
		{ category: "Banner", label: "Outer: builtin three", preview: () => ({ title: "Outer three", sample: "outer" }), action: () => {} },
	];
	const component = host.runCustom(() => {
		try {
			host.runCustom(() => {
				throw new Error("inner exploded");
			});
		} catch {
			// the host survives a nested failure
		}
		outerRows.map((candidate) => candidate.category ?? "Settings");
		return {
			render: () => outerRows.map((candidate) => String(candidate.label)),
			handleInput: () => {},
			invalidate: () => {
				outerInvalidations += 1;
			},
			dispose: () => {},
		};
	});

	assert.ok(component !== undefined);
	assert.deepEqual(
		outerRows.map((candidate) => candidate.label),
		["Outer: builtin one", "Outer: builtin two", "Outer: builtin three", "Outer row"],
		"the provider's row landed in the outer rows array captured after the nested throw",
	);
	assert.equal(Array.prototype.map, before, "map identity restored after the outermost call");
	assert.deepEqual(getCaptureDiagnostics().lastOutcome, { kind: "injected", injectedRows: 1 });
	assert.equal(outerInvalidations, 1, "the outer component is the one invalidated");
	assert.equal(getCaptureDiagnostics().nestingDepth, 0, "the nesting counter is back to zero");
	assert.equal(getCaptureDiagnostics().armedTargets, 1, "one wrapped target, no second patch");
});

test("providers registering during a build do not disturb the page list of that build", () => {
	// CHANGED: the oracle asserted a provider registered during a build never reaches the SAME build's
	// rows at all. In v2 the page list is the capture's snapshot but the contract re-reads the registry
	// for each page it builds, so the honest guarantee is the one asserted here: a page registered
	// during a build is not in that build, and the next build sees it. It is never dropped.
	const host = createFakeHost();
	registerRows(OWNER, {
		id: "acme.early",
		page: { host: "Cards" },
		rows: () => {
			registerRows(OWNER, { id: "acme.late", page: { own: { id: "plugins", title: "Plugins" } }, rows: () => [row("Late row")] });
			return [row("Early ok")];
		},
	});
	installCaptureBackend(host.ui);

	host.buildMenu();

	assert.deepEqual(host.rendered().slice(4), ["Early ok"]);
	assert.deepEqual(getCaptureDiagnostics().lastOutcome, { kind: "injected", injectedRows: 1 });

	// The next MENU (a fresh array, as a reopened panel is) draws the page registered during the last
	// build: a registration is never dropped, only postponed to the next build.
	const next = createFakeHost();
	installCaptureBackend(next.ui);
	next.buildMenu();

	assert.ok(next.rendered().includes("Late row"), "the page registered during the last build is drawn next time");
});

// ---------------------------------------------------------------------------------------------
// Placement through the contract: what a block asked for versus where it landed
// ---------------------------------------------------------------------------------------------

test("a start provider's block is spliced before its page's host rows (late path)", () => {
	const rows = hostRows();
	const host = lateOnlyHost(rows);
	registerRows(OWNER, { id: "acme.top", page: { host: "Layout" }, placement: "start", rows: () => [row("Top")] });
	installCaptureBackend(host.ui);

	host.build();

	assert.deepEqual(rowLabels(rows), [
		"Card bash: builtin",
		"Card output: builtin",
		"Banner: builtin",
		"Top",
		"Layout: builtin",
	]);
	assert.deepEqual(
		getObservedHostCategories(),
		["Cards", "Banner", "Layout"],
		"the pages the host really had are recorded for the diagnostics record",
	);
});

test("an explicit end provider's block lands after its page's host rows (late path)", () => {
	const rows = hostRows();
	const host = lateOnlyHost(rows);
	registerRows(OWNER, { id: "acme.after-banner", page: { host: "Banner" }, placement: "end", rows: () => [row("After banner")] });
	installCaptureBackend(host.ui);

	host.build();

	assert.deepEqual(rowLabels(rows), [
		"Card bash: builtin",
		"Card output: builtin",
		"Banner: builtin",
		"After banner",
		"Layout: builtin",
	]);
});

test("an after block follows a provider that is itself at start (late path)", () => {
	const rows = hostRows();
	const host = lateOnlyHost(rows);
	registerRows(OWNER, { id: "acme.top", page: { host: "Layout" }, placement: "start", rows: () => [row("Top")] });
	registerRows(OWNER, {
		id: "acme.next",
		page: { host: "Layout" },
		placement: { after: "acme.top" },
		rows: () => [row("Next")],
	});
	installCaptureBackend(host.ui);

	host.build();

	assert.deepEqual(rowLabels(rows), [
		"Card bash: builtin",
		"Card output: builtin",
		"Banner: builtin",
		"Top",
		"Next",
		"Layout: builtin",
	]);
});

test("two providers on one page keep the contract's order whatever their registration order", () => {
	const build = (ids: readonly string[]): string[] => {
		delete holder()[REGISTRY];
		resetBridgeBusStateForTests();
		resetCaptureStateForTests();
		const rows = hostRows();
		const host = lateOnlyHost(rows);
		for (const id of ids) {
			registerRows(OWNER, {
				id,
				page: { host: "Layout" },
				placement: "end",
				rows: () => [row(id === "acme.z" ? "Zed" : "Alpha")],
			});
		}
		installCaptureBackend(host.ui);
		host.build();
		return rowLabels(rows);
	};

	const first = build(["acme.z", "acme.a"]);
	const second = build(["acme.a", "acme.z"]);

	assert.deepEqual(first, second, "the same registrations in either order draw the same rows");
	assert.deepEqual(first.slice(-2), ["Alpha", "Zed"], "ties are broken by id, not by load order");
});

test("a throwing provider loses only its own rows and does not disturb another placement", () => {
	const rows = hostRows();
	const host = lateOnlyHost(rows);
	registerRows(OWNER, { id: "acme.top", page: { host: "Layout" }, placement: "start", rows: () => [row("Top")] });
	registerRows(OWNER, {
		id: "acme.boom",
		page: { host: "Banner" },
		placement: "end",
		rows: () => {
			throw new Error("provider exploded");
		},
	});
	registerRows(OWNER, { id: "acme.last", page: { host: "Layout" }, placement: "end", rows: () => [row("Last")] });
	installCaptureBackend(host.ui);

	host.build();

	assert.deepEqual(rowLabels(rows), [
		"Card bash: builtin",
		"Card output: builtin",
		"Banner: builtin",
		"Top",
		"Layout: builtin",
		"Last",
	]);
	assert.deepEqual(getCaptureDiagnostics().lastFailures, [
		{ owner: OWNER, provider: "acme.boom", detail: "provider exploded" },
	]);
});

test("no insertion splits a consumed choice.setting pair", () => {
	const pair = (label: string, value: string): FakeRow => ({
		category: "Cards",
		label,
		preview: () => ({ title: label, sample: `${label}: what this row reads` }),
		action: () => {},
		choice: { setting: "Pair", value, current: () => value === "on" },
	});
	const rows: FakeRow[] = [
		pair("Pair on", "on"),
		pair("Pair off", "off"),
		{ category: "Banner", label: "Banner: builtin", preview: () => ({ title: "Banner", sample: "the host's own Banner row" }), action: () => {} },
		{ category: "Layout", label: "Layout: builtin", preview: () => ({ title: "Layout", sample: "the host's own Layout row" }), action: () => {} },
	];
	const host = lateOnlyHost(rows);
	registerRows(OWNER, { id: "acme.before", page: { host: "Cards" }, placement: "start", rows: () => [row("Before pair")] });
	registerRows(OWNER, { id: "acme.after", page: { host: "Cards" }, placement: "end", rows: () => [row("After pair")] });
	installCaptureBackend(host.ui);

	host.build();

	const pairIndices = rows
		.map((candidate, index) => (candidate.choice?.setting === "Pair" ? index : -1))
		.filter((index) => index !== -1);
	assert.deepEqual(pairIndices, [1, 2], "the pair stays consecutive, after the start block");
	assert.deepEqual(rowLabels(rows), [
		"Before pair",
		"Pair on",
		"Pair off",
		"After pair",
		"Banner: builtin",
		"Layout: builtin",
	]);
});

// ---------------------------------------------------------------------------------------------
// The row-name rule, applied where the menu is built
// ---------------------------------------------------------------------------------------------

test("a provider's row label with a colon is rejected, and its siblings still render", () => {
	const providerId = "acme.banner-source";
	registerRows(OWNER, {
		id: providerId,
		page: { host: "Cards" },
		rows: () => [...toggle("Loon banner source", "Loon: banner source", ["activity", "output"]), ...toggle("Loon banner count", "Loon banner count", ["one", "two"])],
	});
	const host = createFakeHost();
	installCaptureBackend(host.ui);

	host.buildMenu();

	assert.deepEqual(host.toggleLines(), ["Loon banner count ● one ○ two"], "only the rejected line is absent; the provider's good rows are untouched");
	assert.equal(
		host.liveRows().some((candidate) => candidate.choice?.setting === "Loon banner source"),
		false,
		"the refused line is not in the menu at all",
	);
	assert.deepEqual(getRowNameRejections(), [
		{
			surface: "rows",
			id: providerId,
			field: "row label",
			value: "Loon: banner source",
			rule: "mark",
			reason: `it contains ":"; ${MARK_RULE}`,
		},
	]);
});

test("a provider line name over the word limit is rejected with the count", () => {
	const providerId = "acme.verbose";
	registerRows(OWNER, {
		id: providerId,
		page: { host: "Cards" },
		rows: () => toggle("Loon banner source activity", "Loon banner", ["on", "off"]),
	});
	const host = createFakeHost();
	installCaptureBackend(host.ui);

	host.buildMenu();

	assert.deepEqual(host.toggleLines(), []);
	assert.deepEqual(getRowNameRejections(), [
		{
			surface: "rows",
			id: providerId,
			field: "line name",
			value: "Loon banner source activity",
			rule: "words",
			reason: `it has 4 words; ${WORD_RULE}`,
		},
	]);
});

test("a reserved page is refused whole, and its siblings keep their rows", () => {
	const host = createFakeHost();
	registerRows(OWNER, { id: "acme.keys", page: { host: "Keymaps" }, rows: () => [row("Assign")] });
	registerRows(OWNER, { id: "acme.fine", page: { host: "Cards" }, rows: () => [row("Kept")] });
	installCaptureBackend(host.ui);

	host.buildMenu();

	assert.deepEqual(host.rendered().slice(4), ["Kept"]);
	assert.equal(
		getRowNameRejections().filter((entry) => entry.rule === "reserved category").length,
		1,
		"the refusal is recorded once, with the page named",
	);
});

// ---------------------------------------------------------------------------------------------
// The shared `Sections` preview, patched and taken back by this backend
// ---------------------------------------------------------------------------------------------

/** The host's own `Sections` rows: two per key, each with the host's own preview closure. */
const hostSectionsRows = (): FakeRow[] => {
	const visibility: Record<string, boolean> = { changes: true, agents: true };
	const rows: FakeRow[] = [];
	for (const key of ["changes", "agents"]) {
		for (const shown of [true, false]) {
			rows.push({
				category: SECTIONS_CATEGORY,
				label: () => key,
				choice: {
					setting: key,
					value: shown ? "shown" : "hidden",
					current: () => visibility[key] === shown,
					applyOnMove: false,
				},
				preview: () => {
					const hypothetical = { ...visibility, [key]: shown };
					const active = Object.entries(hypothetical)
						.filter(([, on]) => on)
						.map(([name]) => name);
					return { title: `Sections · ${key} ${shown ? "shown" : "hidden"}`, sample: `[${active.join("] [")}]` };
				},
				action: () => {},
			});
		}
	}
	return rows;
};

test("a factory that throws puts the host's own rows and their preview functions back", () => {
	// Ported from the set-aside in `tests/bridge/sections-preview.test.ts` (T15). The `Card style` splice
	// assertions that test also made belong to T21 and are listed in the header of this file.
	registerSection(OWNER, { id: "issues", title: "ISSUES", lines: () => ["body issues"] });
	installSectionRows();
	const rows: FakeRow[] = hostSectionsRows();
	const previews = rows.map((candidate) => candidate.preview);
	const identities = [...rows];
	const host = createFakeHost({ rows });
	installCaptureBackend(host.ui);

	let duringBuild: FakeRow[] = [];
	assert.throws(
		() =>
			host.runCustom(() => {
				rows.map((candidate) => candidate.category ?? "Settings");
				duringBuild = [...rows];
				throw new Error("factory exploded");
			}),
		/factory exploded/u,
	);

	// The shell API's two toggle rows (one section, shown and hidden) were appended, and the host's own
	// `Sections` rows were patched before its `map` read them.
	assert.equal(duringBuild.length, identities.length + 2, "the early injection patched and appended");
	assert.notEqual(duringBuild[0], identities[0], "the host's row is patched before the host's own map reads it");
	assert.equal(
		duringBuild[0]?.preview?.().sample,
		"[changes] [agents] [issues]",
		"and the shell API's label is in its sample during the build",
	);

	assert.equal(rows.length, identities.length, "the appended rows are gone");
	for (let index = 0; index < identities.length; index += 1) {
		assert.equal(rows[index], identities[index], "the host's own row is back in place");
		assert.equal(rows[index]?.preview, previews[index], "and its own preview is untouched");
	}
});

// ---------------------------------------------------------------------------------------------
// The host's own `Card style` line: extended by the build, put back by the rollback
// ---------------------------------------------------------------------------------------------

/** One frame callback: a style declares each of `top`/`line`/`bottom` on its own. */
const cardStyleFrame = { line: (ctx: { text: string }) => `▏ ${ctx.text}` };

/** The host's own `Card style` row, shaped like `extensions/gentle-shell.ts:3637-3649`. */
const hostStyleRow = (value: "neon" | "float"): FakeRow => ({
	category: "Cards",
	label: () => `Card style: ${value}`,
	preview: () => ({ title: `Cards · ${value}`, sample: `${value} chrome + prompt` }),
	action: () => {},
	choice: {
		setting: HOST_CARD_STYLE_SETTING,
		value,
		current: () => value === "float",
		hint: "How conversation cards are drawn",
	},
});

/** The host's menu WITH its own style line: the one case where the splice can succeed. */
const rowsWithHostStyleLine = (): FakeRow[] => [...hostRows(), hostStyleRow("neon"), hostStyleRow("float")];

/** Every value the menu carries on one setting line, in draw order. */
const valuesOn = (rows: readonly FakeRow[], setting: string): string[] =>
	rows.filter((row) => row.choice?.setting === setting).map((row) => row.choice?.value ?? "");

test("the host's own Card style line carries the registered value, and no second line is contributed", () => {
	installCardStyleRows();
	registerCardStyle("loon", { id: "loon.cute", label: "cute", frame: cardStyleFrame });
	const host = createFakeHost({ rows: rowsWithHostStyleLine() });
	installCaptureBackend(host.ui);

	host.buildMenu();

	assert.deepEqual(host.toggleLines(), ["Card style ○ neon ● float ○ cute"], "one line, in the host's own position");
	assert.deepEqual(valuesOn(host.liveRows(), HOST_CARD_STYLE_SETTING), ["neon", "float", "cute"]);
	assert.equal(cardStyleRowMode(), "extended", "the diagnostic says which line the user is seeing");
	assert.equal(
		host.liveRows().some((row) => row.choice?.setting === CARD_STYLE_FALLBACK_SETTING),
		false,
		"the bridge's own API card style line is not contributed beside it",
	);
	assert.equal(
		snapshotProviders().filter((provider) => provider.id === CARD_STYLE_ROWS_PROVIDER_ID).length,
		0,
		"and the fallback registration is withdrawn in the same build",
	);

	// The value the user picks is the plugin's own, on the host's line.
	const cute = host.liveRows().find((row) => row.choice?.value === "cute");
	assert.equal(typeof cute?.action, "function", "the host's renderer needs an action on every row");
});

test("with no style registered the capture leaves the host's own line exactly as it was", () => {
	installCardStyleRows();
	const rows = rowsWithHostStyleLine();
	const before = [...rows];
	const host = createFakeHost({ rows });
	installCaptureBackend(host.ui);

	host.buildMenu();

	assert.deepEqual(host.toggleLines(), ["Card style ○ neon ● float"], "not a value more");
	assert.equal(rows.length, before.length);
	assert.ok(rows.every((row, index) => row === before[index]), "the host's own row objects were not even cloned");
	assert.equal(cardStyleRowMode(), "extended", "the host's line IS the line, with nothing to add to it");
});

test("a factory that throws restores the host's array exactly, the splice and the appended rows included", () => {
	installCardStyleRows();
	registerCardStyle("loon", { id: "loon.cute", label: "cute", frame: cardStyleFrame });
	// One provider row, so the build contributes an append of its own beside the splice: the rollback has
	// both to take back, and the splice's own range only lines up again once the append is gone.
	registerRows(OWNER, { id: "acme.one", page: { host: "Cards" }, rows: () => [row("Provider one")] });
	const rows = rowsWithHostStyleLine();
	const before = [...rows];
	const host = createFakeHost({ rows });
	installCaptureBackend(host.ui);

	let duringBuild: string[] = [];
	assert.throws(
		() =>
			host.runCustom(() => {
				rows.map((candidate) => candidate.category ?? "Settings");
				duringBuild = valuesOn(rows, HOST_CARD_STYLE_SETTING);
				throw new Error("factory exploded");
			}),
		/factory exploded/u,
	);

	assert.deepEqual(duringBuild, ["neon", "float", "cute"], "the splice really happened during the build");
	assert.equal(rows.length, before.length, "same length");
	assert.ok(
		rows.every((row, index) => row === before[index]),
		"same order and the same row identities: the host's own objects, not the wrappers",
	);
	assert.equal(cardStyleRowMode(), "separate", "the mode follows the array back to the fallback line");
	assert.equal(
		snapshotProviders().filter((provider) => provider.id === CARD_STYLE_ROWS_PROVIDER_ID).length,
		1,
		"and the fallback line is registered again, so the rollback leaves no half state",
	);
});

test("an array that cannot be spliced degrades to the separate line instead of throwing", () => {
	// The host's line is there and the array refuses every edit (frozen): the splice reports `separate`, so
	// the bridge's own `API card style` line is what the wiring registers — and the host's menu still
	// builds, with its own rows exactly as it built them.
	installCardStyleRows();
	registerCardStyle("loon", { id: "loon.cute", label: "cute", frame: cardStyleFrame });
	const rows = Object.freeze(rowsWithHostStyleLine()) as FakeRow[];
	const before = [...rows];
	const host = createFakeHost({ rows });
	installCaptureBackend(host.ui);

	assert.doesNotThrow(() => host.buildMenu(), "a frozen host array never breaks the host's menu");

	assert.equal(cardStyleRowMode(), "separate", "the outcome says the bridge's own line is what the user gets");
	assert.equal(
		snapshotProviders().filter((provider) => provider.id === CARD_STYLE_ROWS_PROVIDER_ID).length,
		1,
		"and the fallback line is what the wiring contributes",
	);
	assert.deepEqual(valuesOn(rows, HOST_CARD_STYLE_SETTING), ["neon", "float"], "nothing was half-written");
	assert.equal(rows.length, before.length);
	assert.ok(rows.every((row, index) => row === before[index]), "the host's own rows stay the host's own");
	assert.deepEqual(getCaptureDiagnostics().lastOutcome, { kind: "injected", injectedRows: 0 });
});

// ---------------------------------------------------------------------------------------------
// A provider's choice moves the cursor and applies on Enter (A1-A4)
// ---------------------------------------------------------------------------------------------

test("a provider's choice row without applyOnMove defers to Enter, and the line still renders as one togglable line", async () => {
	let stored = "Off";
	const api = (value: "Off" | "On"): Row => ({
		label: "Worktrees",
		preview: () => ({ title: "Worktrees", sample: `Worktrees: ${value}` }),
		choice: { setting: "Worktrees", value, current: () => stored === value },
		action: () => {
			stored = value;
		},
	});
	registerRows(OWNER, { id: "acme.worktrees", page: { host: "Cards" }, rows: () => [api("Off"), api("On")] });
	const host = createFakeHost();
	installCaptureBackend(host.ui);
	host.buildMenu();

	assert.deepEqual(host.toggleLines(), ["Worktrees ● Off ○ On"], "one line, the current value marked");
	const on = host.liveRows().find((row) => row.choice?.value === "On");
	assert.equal(on?.choice?.applyOnMove, false, "the conversion makes the host defer to Enter, not the host's own default");

	host.focus("Worktrees");
	const before = host.actions();
	await host.arrow(1);
	assert.equal(host.actions(), before, "moving onto a value applies nothing");
	assert.equal(stored, "Off", "the value did not change on the move");
	await host.enter();
	assert.equal(stored, "On", "Enter applies the focused value");
	assert.deepEqual(host.toggleLines(), ["Worktrees ○ Off ● On"], "and the bullet follows the applied value");
});

test("a provider row that asks for applyOnMove keeps applying on the move", async () => {
	let stored = "Off";
	const api = (value: "Off" | "On"): Row => ({
		label: "Worktrees",
		preview: () => ({ title: "Worktrees", sample: `Worktrees: ${value}` }),
		choice: { setting: "Worktrees", value, current: () => stored === value, applyOnMove: true },
		action: () => {
			stored = value;
		},
	});
	registerRows(OWNER, { id: "acme.immediate", page: { host: "Cards" }, rows: () => [api("Off"), api("On")] });
	const host = createFakeHost();
	installCaptureBackend(host.ui);
	host.buildMenu();

	host.focus("Worktrees");
	await host.arrow(1);
	assert.equal(stored, "On", "an authored applyOnMove is honoured at the conversion");
});

// ---------------------------------------------------------------------------------------------
// A row that needs a restart asks for one reminder, after the change lands
// ---------------------------------------------------------------------------------------------

/** A ui carrying the host's `notify`, recording every call. The fake host has no notify by default. */
const notificationHost = (): { host: ReturnType<typeof createFakeHost>; calls: Array<[string, string | undefined]> } => {
	const host = createFakeHost();
	const calls: Array<[string, string | undefined]> = [];
	(host.ui as Record<string, unknown>).notify = (message: string, level?: string) => {
		calls.push([message, level]);
	};
	return { host, calls };
};

test("a choice row that declares requiresReload reminds the user once, after the value changed", async () => {
	let stored = "Off";
	const value = (candidate: "Off" | "On"): Row => ({
		label: "Worktrees",
		preview: () => ({ title: "Worktrees", sample: `Worktrees: ${candidate}` }),
		choice: { setting: "Worktrees", value: candidate, current: () => stored === candidate },
		action: () => {
			stored = candidate;
		},
		...(candidate === "On" ? { requiresReload: true } : {}),
	});
	registerRows(OWNER, { id: "acme.reload", page: { host: "Cards" }, rows: () => [value("Off"), value("On")] });
	const { host, calls } = notificationHost();
	installCaptureBackend(host.ui);
	host.buildMenu();

	await host.pressRow((row) => row.choice?.setting === "Worktrees" && row.choice.value === "On");

	assert.equal(stored, "On", "the action still wrote the value");
	assert.deepEqual(calls, [["Worktrees On · run /reload and start a new session to apply", "info"]], "one info reminder, naming the switch and its value");
});

test("a non-choice row that declares requiresReload reminds the user after its action runs", async () => {
	let writes = 0;
	registerRows(OWNER, {
		id: "acme.write-config",
		page: { host: "Cards" },
		rows: () => [
			{
				label: "Write config",
				preview: () => ({ title: "Write config", sample: "writes a value only a restart applies" }),
				requiresReload: true,
				action: () => {
					writes += 1;
				},
			},
		],
	});
	const { host, calls } = notificationHost();
	installCaptureBackend(host.ui);
	host.buildMenu();

	await host.press("Write config");

	assert.equal(writes, 1, "the action ran once");
	assert.deepEqual(calls, [["Write config · run /reload and start a new session to apply", "info"]], "a button row names itself in the reminder");
});

test("a row that does not declare requiresReload stays silent", async () => {
	let stored = "Off";
	const value = (candidate: "Off" | "On"): Row => ({
		label: "Worktrees",
		preview: () => ({ title: "Worktrees", sample: `Worktrees: ${candidate}` }),
		choice: { setting: "Worktrees", value: candidate, current: () => stored === candidate },
		action: () => {
			stored = candidate;
		},
	});
	registerRows(OWNER, {
		id: "acme.quiet",
		page: { host: "Cards" },
		rows: () => [
			...([value("Off"), value("On")] as Row[]),
			{
				label: "Quiet button",
				preview: () => ({ title: "Quiet button", sample: "no reminder" }),
				action: () => {},
			},
		],
	});
	const { host, calls } = notificationHost();
	installCaptureBackend(host.ui);
	host.buildMenu();

	await host.pressRow((row) => row.choice?.value === "On");
	await host.press("Quiet button");

	assert.equal(stored, "On", "the changes applied");
	assert.deepEqual(calls, [], "nothing was announced");
});

test("a host without notify still applies the change, and never breaks the row", async () => {
	let stored = "Off";
	registerRows(OWNER, {
		id: "acme.no-notify",
		page: { host: "Cards" },
		rows: () => [
			{
				label: "Worktrees",
				preview: () => ({ title: "Worktrees", sample: "Worktrees: On" }),
				choice: { setting: "Worktrees", value: "On", current: () => stored === "On" },
				requiresReload: true,
				action: () => {
					stored = "On";
				},
			},
			{
				label: "Worktrees",
				preview: () => ({ title: "Worktrees", sample: "Worktrees: Off" }),
				choice: { setting: "Worktrees", value: "Off", current: () => stored === "Off" },
				action: () => {
					stored = "Off";
				},
			},
		],
	});
	const host = createFakeHost();
	installCaptureBackend(host.ui);
	host.buildMenu();

	await host.pressRow((row) => row.choice?.value === "On");

	assert.equal(stored, "On", "the value changed with no notify surface");
});

test("a press that changes nothing does not remind", async () => {
	let stored = "On";
	registerRows(OWNER, {
		id: "acme.noop",
		page: { host: "Cards" },
		rows: () => [
			{
				label: "Worktrees",
				preview: () => ({ title: "Worktrees", sample: "Worktrees: On" }),
				choice: { setting: "Worktrees", value: "On", current: () => stored === "On" },
				requiresReload: true,
				action: () => {
					// The value is already "On": pressing it changed nothing.
				},
			},
			{
				label: "Worktrees",
				preview: () => ({ title: "Worktrees", sample: "Worktrees: Off" }),
				choice: { setting: "Worktrees", value: "Off", current: () => stored === "Off" },
				action: () => {
					stored = "Off";
				},
			},
		],
	});
	const { host, calls } = notificationHost();
	installCaptureBackend(host.ui);
	host.buildMenu();

	await host.pressRow((row) => row.choice?.value === "On");

	assert.deepEqual(calls, [], "a no-op press announced nothing");
});

test("a value that applies on the move never reminds: its change is already live", async () => {
	let stored = "Off";
	const value = (candidate: "Off" | "On"): Row => ({
		label: "Worktrees",
		preview: () => ({ title: "Worktrees", sample: `Worktrees: ${candidate}` }),
		choice: { setting: "Worktrees", value: candidate, current: () => stored === candidate, applyOnMove: true },
		requiresReload: true,
		action: () => {
			stored = candidate;
		},
	});
	registerRows(OWNER, { id: "acme.live", page: { host: "Cards" }, rows: () => [value("Off"), value("On")] });
	const { host, calls } = notificationHost();
	installCaptureBackend(host.ui);
	host.buildMenu();

	host.focus("Worktrees");
	await host.arrow(1);

	assert.equal(stored, "On", "the move applied the value");
	assert.deepEqual(calls, [], "a live change asks for no reload");
});
