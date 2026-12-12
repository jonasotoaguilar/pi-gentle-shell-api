// The rows a host's own settings panel would draw: every page's rows, built on demand.
//
// Ported from `odd-worktree/tests/shell-api/settings-rows.test.ts` (12e9b9a). Two parts of the oracle
// are not ported here and are listed in the T14 report: the package's own `Card style` switch rows
// (they live in `card-style-rows.ts`, T21) and the host's `/odd-settings` panel (odd-worktree's own
// consumer code, not part of this package).

import assert from "node:assert/strict";
import test from "node:test";

import { settingsPanelRows } from "../../src/bridge/settings-rows.ts";
import { registerRows } from "../../src/contract/rows.ts";
import type { Row, RowContext } from "../../src/contract/types.ts";

const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

test.beforeEach(() => {
	delete holder()[REGISTRY];
});

const ctx: RowContext = { theme: undefined, configHome: "/tmp/gsb-settings" };

const row = (label: string): Row => ({
	label,
	preview: () => ({ title: label, sample: `${label}: what this row reads` }),
	action: () => {},
});

test("the panel draws the rows of every page a provider draws into", () => {
	registerRows("acme", {
		id: "acme.layout",
		page: { own: { id: "layout", title: "Layout" } },
		rows: () => [row("Loon banner")],
	});
	registerRows("acme", {
		id: "acme.tools",
		page: { host: "Tools" },
		rows: () => [row("Loon tool")],
	});

	const labels = settingsPanelRows(ctx).map((built) => (built.kind === "row" ? built.label : `${built.setting}`));

	assert.ok(labels.includes("Loon banner"), "an owned page is part of the panel");
	assert.ok(labels.includes("Loon tool"), "a host page a provider joins is part of the panel too");
});

test("the rows are built when they are asked for, so a page registered later is included", () => {
	assert.deepEqual(settingsPanelRows(ctx), [], "no page yet");

	registerRows("acme", {
		id: "acme.later",
		page: { own: { id: "later", title: "Later" } },
		rows: () => [row("Later row")],
	});

	assert.equal(settingsPanelRows(ctx).length, 1, "the next call sees the page");
});

test("a provider that throws loses only its own page's rows", () => {
	registerRows("acme", {
		id: "acme.boom",
		page: { own: { id: "boom", title: "Boom" } },
		rows: () => {
			throw new Error("provider exploded");
		},
	});
	registerRows("acme", {
		id: "acme.fine",
		page: { own: { id: "fine", title: "Fine" } },
		rows: () => [row("Still here")],
	});

	const labels = settingsPanelRows(ctx).map((built) => (built.kind === "row" ? built.label : built.setting));
	assert.deepEqual(labels, ["Still here"], "an isolated failure, never an empty panel");
});

test("a hidden row is not part of the panel", () => {
	registerRows("acme", {
		id: "acme.hidden",
		page: { own: { id: "hidden", title: "Hidden" } },
		rows: () => [{ ...row("Hidden row"), visible: () => false }, row("Shown row")],
	});

	const labels = settingsPanelRows(ctx).map((built) => (built.kind === "row" ? built.label : built.setting));
	assert.deepEqual(labels, ["Shown row"]);
});

test("the same owner's page is not drawn twice through its two providers", () => {
	registerRows("acme", { id: "acme.one", page: { own: { id: "shared", title: "Shared" } }, rows: () => [row("One")] });
	registerRows("acme", { id: "acme.two", page: { own: { id: "shared", title: "Shared" } }, rows: () => [row("Two")] });

	const labels = settingsPanelRows(ctx).map((built) => (built.kind === "row" ? built.label : built.setting));
	assert.deepEqual([...labels].sort(), ["One", "Two"], "one page, both providers' rows, once each");
});
