// The bridge bus: an adapter over the v2 contract registry, plus the host-side observation state.
//
// Ported from `odd-worktree/tests/shell-api/bus.test.ts` (12e9b9a). The registration assertions
// (order, replace in place, disposer identity, cross-copy sharing) now live in the CONTRACT, so they
// are not re-tested here through a second layer: `tests/contract/*.test.ts` already own them. What
// this suite pins is the adapter's own surface and the state that only the host side keeps.

import assert from "node:assert/strict";
import test from "node:test";

import {
	SHELL_API_ROWS_OWNER,
	getObservedHostCategories,
	getRowPlacementLandings,
	recordObservedHostCategories,
	recordRowPlacementLandings,
	registerShellApiRows,
	resetBridgeBusStateForTests,
	snapshotCardStyles,
	snapshotProviders,
	snapshotSections,
	snapshotTransforms,
	type RowPlacementLandingRecord,
} from "../../src/bridge/bus.ts";
import { registerCardStyle } from "../../src/contract/card-styles.ts";
import { installEntry } from "../../src/contract/registry.ts";
import { registerSection } from "../../src/contract/sections.ts";
import type { CardStyleFrame, RowProviderInput } from "../../src/contract/types.ts";

const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const BRIDGE_BUS = Symbol.for("gentle-pi.shell-api/v2/bridge/bus");

const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

const provider = (id: string, page: RowProviderInput["page"] = { host: "Tools" }): RowProviderInput => ({
	id,
	page,
	rows: () => [],
});

test.beforeEach(() => {
	delete holder()[REGISTRY];
	resetBridgeBusStateForTests();
});

// ---------------------------------------------------------------------------------------------
// The package's own rows: registered under the bridge's reserved owner
// ---------------------------------------------------------------------------------------------

test("an empty registry returns an empty snapshot", () => {
	assert.deepEqual(snapshotProviders(), []);
	assert.deepEqual(snapshotCardStyles(), []);
	assert.deepEqual(snapshotTransforms(), []);
});

test("registerShellApiRows registers under the bridge's own owner, so a plugin id cannot own it", () => {
	const dispose = registerShellApiRows(provider("shell-api.sections", { own: { id: "sections", title: "Sections" } }));

	const providers = snapshotProviders();
	assert.equal(providers.length, 1);
	assert.equal(providers[0]?.owner, SHELL_API_ROWS_OWNER);
	assert.equal(providers[0]?.id, "shell-api.sections");
	const page = providers[0]?.page;
	assert.ok(page !== undefined && "own" in page, "the page stays an explicit reference");

	dispose();
	assert.deepEqual(snapshotProviders(), []);
});

test("snapshotSections is the contract's own render, in draw order", () => {
	registerSection("acme", { id: "beta", title: "BETA", lines: () => ["b"] });
	registerSection("acme", { id: "alpha", title: "ALPHA", lines: () => ["a"] });

	const sections = snapshotSections({ theme: "dark", width: 80 });

	assert.deepEqual(
		sections.map((section) => section.id),
		["alpha", "beta"],
		"the contract orders by (order, owner, id), and the adapter adds nothing",
	);
	assert.equal(sections[0]?.rowLabel, "alpha", "the toggle text is resolved by the contract");
});

test("snapshotProviders is a stable copy in the contract's (order, owner, id) order", () => {
	registerShellApiRows(provider("beta"));
	registerShellApiRows(provider("alpha"));
	const snapshot = snapshotProviders();

	registerShellApiRows(provider("gamma"));

	assert.deepEqual(
		snapshot.map((entry) => entry.id),
		["alpha", "beta"],
		"a registration during iteration does not change the copy already taken",
	);
	assert.deepEqual(
		snapshotProviders().map((entry) => entry.id),
		["alpha", "beta", "gamma"],
		"never load order: ties are broken by id",
	);
});

test("a same-id re-registration replaces in place under one owner", () => {
	registerShellApiRows(provider("same"));
	const before = snapshotProviders()[0];
	registerShellApiRows({ ...provider("same"), order: 3 });

	const after = snapshotProviders();
	assert.equal(after.length, 1, "one entry, original position");
	assert.equal(after[0]?.order, 3);
	assert.notEqual(after[0], before, "the later declaration is the live one");
});

test("two module copies see one registry, because the registry is the contract's", async () => {
	const specifier = "../../src/bridge/bus.ts?second-copy";
	const copy: typeof import("../../src/bridge/bus.ts") = await import(specifier);

	registerShellApiRows(provider("from-copy-one"));
	copy.registerShellApiRows(provider("from-copy-two"));

	assert.deepEqual(
		snapshotProviders().map((entry) => entry.id),
		["from-copy-one", "from-copy-two"],
	);
	assert.deepEqual(
		copy.snapshotProviders().map((entry) => entry.id),
		["from-copy-one", "from-copy-two"],
	);
});

// ---------------------------------------------------------------------------------------------
// The card-style projection: each frame callback is optional ON ITS OWN
// ---------------------------------------------------------------------------------------------

/** The callback a `line`-only style declares, and the one `tests/contract/card-styles.test.ts` pins. */
const lineOnlyFrame: CardStyleFrame = { line: (ctx) => ctx.text };

test("a card style that declares only some frame callbacks is a style, not a dropped value", () => {
	// `CardStyleFrame` makes each callback optional on its own ("Each one is optional on its own"), so a
	// `line`-only style is a style. A projection that required all three dropped it while the contract's
	// `cardStyleValues()` still listed it, so it never reached the style line and could not be selected.
	registerCardStyle("acme", { id: "line-only", label: "line only", frame: lineOnlyFrame });
	registerCardStyle("acme", { id: "top-only", label: "top only", frame: { top: (ctx) => String(ctx.width) } });
	registerCardStyle("acme", { id: "bottom-only", label: "bottom only", frame: { bottom: () => "▙" } });

	const styles = snapshotCardStyles();

	assert.deepEqual(
		styles.map((style) => style.id),
		["bottom-only", "line-only", "top-only"],
		"every declared value reaches the line, in the contract's (order, owner, id) order",
	);
	const lineOnly = styles.find((style) => style.id === "line-only");
	assert.equal(typeof lineOnly?.frame.line, "function", "the declared callback is carried by reference");
	assert.equal(lineOnly?.frame.top, undefined, "an undeclared callback stays absent, it is never invented");
	assert.equal(lineOnly?.frame.bottom, undefined);
});

test("a frame callback that is declared but not callable is still refused by the projection", () => {
	// The registry slot is shared with every evaluated copy of the package, so the projection does not
	// trust what it reads. `installEntry` writes a value the contract's own registration refuses, which is
	// the only way to reach this: a `line`-only style is a style, a `line: "text"` style is not.
	installEntry("card-styles", "acme", "uncallable", {
		owner: "acme",
		id: "uncallable",
		label: "uncallable",
		frame: { line: "not a function" },
	});
	installEntry("card-styles", "acme", "empty-frame", {
		owner: "acme",
		id: "empty-frame",
		label: "empty frame",
		frame: {},
	});

	assert.deepEqual(snapshotCardStyles(), [], "nothing that cannot paint is offered on the style line");
});

// ---------------------------------------------------------------------------------------------
// Host-side observation state: on a symbol slot, never module scope
// ---------------------------------------------------------------------------------------------

test("the host's observed pages are recorded on a process-global slot", () => {
	assert.equal(getObservedHostCategories(), undefined, "nothing observed before the first build");

	recordObservedHostCategories(["Cards", "Layout"]);

	assert.deepEqual(getObservedHostCategories(), ["Cards", "Layout"]);
	assert.ok(holder()[BRIDGE_BUS] !== undefined, "the record sits on globalThis, so every copy agrees");

	const observed = getObservedHostCategories();
	assert.ok(observed !== undefined);
	observed.push("Mutated");
	assert.deepEqual(getObservedHostCategories(), ["Cards", "Layout"], "a reader cannot mutate the record");
});

test("two module copies share the observation record", async () => {
	// A query string re-evaluates this module only: the closest local model of jiti's
	// `moduleCache: false` loading of two package copies. Computed so `tsc` types it as a dynamic
	// import instead of resolving a URL query on disk.
	const specifier = "../../src/bridge/bus.ts?second-copy";
	const copy: typeof import("../../src/bridge/bus.ts") = await import(specifier);

	recordObservedHostCategories(["Cards"]);
	assert.deepEqual(copy.getObservedHostCategories(), ["Cards"]);

	copy.recordObservedHostCategories(["Layout"]);
	assert.deepEqual(getObservedHostCategories(), ["Layout"], "the last build is the truth");
});

test("the placement landings of the last build are recorded and readable", () => {
	assert.deepEqual(getRowPlacementLandings(), []);
	const landing: RowPlacementLandingRecord = {
		owner: "acme",
		providerId: "acme.rows",
		page: "Cards",
		requested: "start",
		landed: "start",
	};

	recordRowPlacementLandings([landing]);

	assert.deepEqual(getRowPlacementLandings(), [landing]);
});

test("a landing record with a reason keeps it, and a reader cannot rewrite the stored copy", () => {
	recordRowPlacementLandings([
		{ owner: "acme", providerId: "acme.rows", page: "Cards", requested: "$", landed: "end", reason: "malformed" },
	]);

	const first = getRowPlacementLandings();
	assert.equal(first[0]?.reason, "malformed");
	if (first[0] !== undefined) first[0].landed = "rewritten";
	assert.equal(getRowPlacementLandings()[0]?.landed, "end");
});

test("the test-only reset clears the observation state, not the registrations", () => {
	registerShellApiRows(provider("kept"));
	recordObservedHostCategories(["Cards"]);
	recordRowPlacementLandings([]);

	resetBridgeBusStateForTests();

	assert.equal(getObservedHostCategories(), undefined);
	assert.deepEqual(getRowPlacementLandings(), []);
	assert.equal(snapshotProviders().length, 1, "the contract registry is not this module's to clear");
});

test("the bridge entry exposes the surface, never the test-only reset seams", async () => {
	const entry: Record<string, unknown> = await import("../../src/bridge/index.ts");

	assert.equal("snapshotProviders" in entry, true);
	assert.equal("resetBridgeBusStateForTests" in entry, false);
	assert.equal("resetNoticesForTests" in entry, false);
	assert.equal("resetPresenceForTests" in entry, false);
	assert.equal("resetRepaintForTests" in entry, false);
});
