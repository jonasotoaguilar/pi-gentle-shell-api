// The rows bus, host half: reading the contract's registry as the HOST sees it.
//
// The contract owns identity, ordering and refusal (`src/contract/`), so this suite does not re-test
// them. What it pins is the half that only the host side keeps: one projection per owner (its declared
// INTEGRATIONS name and its live report), the provider snapshot the backends read, and the fact that
// two owners adding a row with the SAME label into the same section keep both rows instead of being
// merged or dropped (S5 — the collision the original did not handle).
//
// Ported from `odd-worktree/tests/shell-api/bus.test.ts` (12e9b9a) where the assertion still describes
// behaviour; the registration assertions (order, replace in place, disposer identity) now live in the
// contract, and `tests/bridge/bus.test.ts` already pins the adapter's own surface.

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
	snapshotOwners,
	snapshotProviders,
} from "../../src/bridge/bus.ts";
import { settingsPanelRows } from "../../src/bridge/settings-rows.ts";
import { CONTRACT_VERSION, buildRows, createShellApi } from "../../src/contract/index.ts";
import type { Row, RowContext, RowProviderInput, ShellApi } from "../../src/contract/types.ts";

const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const BRIDGE_BUS = Symbol.for("gentle-pi.shell-api/v2/bridge/bus");

const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

const api = (owner: string): ShellApi => createShellApi({ owner, contract: CONTRACT_VERSION });

const provider = (id: string, extra: Partial<RowProviderInput> = {}): RowProviderInput => ({
	id,
	page: { host: "Cards" },
	rows: () => [],
	...extra,
});

const ctx: RowContext = { theme: undefined, configHome: "/tmp/gsb-bus-host" };

const row = (label: string): Row => ({
	label,
	preview: () => ({ title: label, sample: `${label}: what this row reads` }),
	action: () => {},
});

test.beforeEach(() => {
	delete holder()[REGISTRY];
	resetBridgeBusStateForTests();
});

// ---------------------------------------------------------------------------------------------
// The owner projection
// ---------------------------------------------------------------------------------------------

test("an empty registry projects no owner", () => {
	assert.deepEqual(snapshotOwners(), []);
});

test("every owner is projected once, in code-unit order, with the contract's own report", () => {
	api("zeta").rows.register(provider("zeta.rows"));
	api("acme").rows.register(provider("acme.rows"));
	api("acme").sections.register({ id: "acme.section", title: "Acme", lines: () => [] });

	const owners = snapshotOwners();

	assert.deepEqual(
		owners.map((entry) => entry.owner),
		["acme", "zeta"],
		"one entry per owner, never one per registration, and never load order",
	);
	assert.deepEqual(owners[0]?.report.accepted, { rows: 1, sections: 1 });
	assert.deepEqual(owners[1]?.report.accepted, { rows: 1 });
});

test("an owner whose only registration was refused is projected, so its line can degrade", () => {
	api("acme").rows.register(provider(""));

	const owners = snapshotOwners();

	assert.deepEqual(
		owners.map((entry) => entry.owner),
		["acme"],
		"a refusal is reported, never a vanished plugin",
	);
	assert.deepEqual(owners[0]?.report.accepted, {});
	assert.equal(owners[0]?.report.refused[0]?.code, "invalid-id");
});

test("the package's own rows owner is projected like any other, with no declared name", () => {
	registerShellApiRows(provider("shell-api.sections"));

	const owners = snapshotOwners();

	assert.deepEqual(
		owners.map((entry) => [entry.owner, entry.name]),
		[[SHELL_API_ROWS_OWNER, undefined]],
		"the package never claims an INTEGRATIONS name for itself",
	);
});

test("the projection is a stable copy: an owner registering mid-iteration changes nothing already read", () => {
	api("acme").rows.register(provider("acme.rows"));
	const snapshot = snapshotOwners();

	api("beta").rows.register(provider("beta.rows"));

	assert.deepEqual(snapshot.map((entry) => entry.owner), ["acme"]);
	assert.deepEqual(snapshotOwners().map((entry) => entry.owner), ["acme", "beta"]);
});

// ---------------------------------------------------------------------------------------------
// The declared INTEGRATIONS name: one name per owner, from whichever named surface declared it
// ---------------------------------------------------------------------------------------------

test("the name an owner declared is projected with the surface that declared it", () => {
	api("acme").rows.register(provider("acme.rows", { name: "Worktrees" }));
	api("beta").sections.register({ id: "beta.section", title: "Beta", name: "Comments", lines: () => [] });
	api("gamma").transforms.register({ id: "gamma.restyle", name: "Restyle", transform: (lines) => lines });
	api("delta").cardStyles.register({
		id: "delta.plain",
		label: "plain",
		name: "Plain",
		frame: { top: () => "", line: () => "", bottom: () => "" },
	});

	assert.deepEqual(
		snapshotOwners().map((entry) => [entry.owner, entry.name?.name, entry.name?.surface]),
		[
			["acme", "Worktrees", "row.name"],
			["beta", "Comments", "section.name"],
			["delta", "Plain", "card-style.name"],
			["gamma", "Restyle", "transform.name"],
		],
		"the line name is claimed on every surface the contract names, never inferred",
	);
});

test("an owner with several declared names gets one deterministic name on every read", () => {
	const shell = api("acme");
	shell.rows.register(provider("acme.rows", { name: "Zoom" }));
	shell.sections.register({ id: "acme.section", title: "Acme", name: "Alpha", lines: () => [] });

	const first = snapshotOwners()[0]?.name;
	const second = snapshotOwners()[0]?.name;

	assert.deepEqual(first, second, "two reads of one registry agree");
	assert.equal(first?.name, "Alpha", "the first by code unit, so registration order never decides");
});

test("an owner that declared no name is projected without one, so the host derives it", () => {
	api("acme").rows.register(provider("acme.rows"));

	assert.equal(snapshotOwners()[0]?.name, undefined);
});

// ---------------------------------------------------------------------------------------------
// Collision: two owners adding a row with the same label into the same section
// ---------------------------------------------------------------------------------------------

test("two owners adding a row with the same label into one section keep both rows", () => {
	const app = api("app");
	app.rows.register({
		id: "app.rows",
		page: { own: { id: "tools", title: "Tools" } },
		rows: () => [row("Run")],
	});
	api("comments").rows.register({
		id: "comments.rows",
		page: { join: { owner: "app", id: "tools" } },
		rows: () => [row("Run")],
	});

	const built = settingsPanelRows(ctx).map((entry) => (entry.kind === "row" ? entry.label : entry.setting));

	assert.deepEqual(built, ["Run", "Run"], "a label is UI text: both owners keep their row, in one section");

	const build = buildRows({ owner: "app", id: "tools" }, ctx);
	assert.deepEqual(
		build.duplicates,
		[{ page: { owner: "app", id: "tools" }, label: "Run", owners: ["app", "comments"] }],
		"and the report names both owners",
	);
	assert.deepEqual(build.refused, [], "a reported duplicate is not a refusal: both rows are drawn");
});

test("the same owner adding two rows with one label is not a duplicate", () => {
	api("app").rows.register({
		id: "app.rows",
		page: { own: { id: "tools", title: "Tools" } },
		rows: () => [row("Run"), row("Run")],
	});

	const build = buildRows({ owner: "app", id: "tools" }, ctx);

	assert.equal(build.rows.length, 2);
	assert.deepEqual(build.duplicates, [], "one owner repeating a label is one plugin's own shell");
});

// ---------------------------------------------------------------------------------------------
// The host's own observation state is not disturbed by a projection
// ---------------------------------------------------------------------------------------------

test("projecting the owners leaves the host's own observations in place", () => {
	api("acme").rows.register(provider("acme.rows"));
	recordObservedHostCategories(["Cards", "Layout"]);
	recordRowPlacementLandings([{ owner: "acme", providerId: "acme.rows", page: "Cards", requested: "end", landed: "end" }]);

	snapshotOwners();

	assert.deepEqual(getObservedHostCategories(), ["Cards", "Layout"], "the capture's pages survive");
	assert.equal(getRowPlacementLandings().length, 1, "and so does the last build's landing record");
	assert.ok(holder()[BRIDGE_BUS] !== undefined, "both records stay on the process-global slot");
});

test("the provider snapshot still reads one entry per registration, in the contract's order", () => {
	api("acme").rows.register(provider("acme.rows"));
	api("beta").rows.register(provider("beta.rows", { order: -1 }));

	assert.deepEqual(
		snapshotProviders().map((entry) => [entry.owner, entry.id]),
		[
			["beta", "beta.rows"],
			["acme", "acme.rows"],
		],
		"the adapter projects the contract's order, and adds nothing to it",
	);
});
