// Page placement on the host's menu: where an owned page opens among the host's own pages.
//
// The host derives its page list from the FIRST appearance of each category in its
// `rows.map(...)` call (`lib/visual-customize-view.ts:387`), so a page can only open between two
// host pages when its rows are already in the array, at that position, before the map runs. This
// suite drives the real capture backend through `createFakeHost`, whose factory maps the rows
// synchronously the way the host does.

import assert from "node:assert/strict";
import test from "node:test";

import { getRowPlacementLandings, resetBridgeBusStateForTests } from "../../src/bridge/bus.ts";
import { installCaptureBackend, resetCaptureStateForTests } from "../../src/bridge/capture.ts";
import { resetRowNameRejectionsForTests } from "../../src/bridge/row-names.ts";
import { registerRows } from "../../src/contract/rows.ts";
import type { Row } from "../../src/contract/types.ts";
import { createFakeHost, type FakeRow } from "./fake-host.ts";

const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

const OWNER = "odd";

/** The host's pages, in the order the real menu builds them. */
const HOST_PAGES = [
	"Animations",
	"Banner",
	"Themes",
	"Editor",
	"History",
	"Notifications",
	"Layout",
	"Cards",
	"Sections",
	"Keymaps",
	"Profiles",
] as const;

const row = (label: string): Row => ({
	label,
	preview: () => ({ title: label, sample: `${label}: what this row reads` }),
	action: () => {},
});

/** One host row per page: the host's own pages are the ones the placement can anchor to. */
const hostRows = (): FakeRow[] =>
	HOST_PAGES.map((page) => ({
		category: page,
		label: `${page}: builtin`,
		preview: () => ({ title: page, sample: `the host's own ${page} row` }),
		action: () => {},
	}));

/** The pages the host derived, in first-appearance order, the way the real view derives them. */
const pageOrder = (categories: readonly string[]): string[] => [...new Set(categories)];

const landingOf = (providerId: string): ReturnType<typeof getRowPlacementLandings>[number] | undefined =>
	getRowPlacementLandings().find((entry) => entry.providerId === providerId);

const build = (categoryPlacement: { after: { host: string } } | undefined) => {
	const host = createFakeHost({ rows: hostRows() });
	registerRows(OWNER, {
		id: "tools.rows",
		page: { own: { id: "tools", title: "Tools" } },
		...(categoryPlacement === undefined ? {} : { categoryPlacement }),
		rows: () => [row("Tools row")],
	});
	installCaptureBackend(host.ui);
	host.buildMenu();
	return {
		order: pageOrder(host.categories()),
		rows: host.liveRows(),
	};
};

const reset = (): void => {
	delete holder()[REGISTRY];
	resetBridgeBusStateForTests();
	resetCaptureStateForTests();
	resetRowNameRejectionsForTests();
};

test.beforeEach(reset);
test.afterEach(reset);

test("a host anchor opens the owned page between that host page and the next one", () => {
	const built = build({ after: { host: "Sections" } });

	assert.deepEqual(
		built.order,
		[
			"Animations",
			"Banner",
			"Themes",
			"Editor",
			"History",
			"Notifications",
			"Layout",
			"Cards",
			"Sections",
			"Tools",
			"Keymaps",
			"Profiles",
		],
		"Tools is listed right after Sections, before Keymaps",
	);
	assert.deepEqual(
		built.rows.filter((entry) => entry.category === "Tools").map((entry) => entry.label),
		["Tools row"],
		"and the page's own row is in the array it was derived from",
	);
	const landing = landingOf("tools.rows");
	assert.equal(landing?.page, "Tools");
	assert.equal(landing?.requested, 'after "Sections"');
	assert.equal(landing?.landed, 'after "Sections"', "the request was honoured");
});

test("a host anchor naming a page the host does not build falls back to the end and is reported", () => {
	const built = build({ after: { host: "Nope" } });

	assert.equal(built.order.at(-1), "Tools", "the page lands after every host page");
	const landing = landingOf("tools.rows");
	assert.equal(landing?.requested, 'after "Nope"');
	assert.equal(landing?.landed, "end");
	assert.match(landing?.reason ?? "", /Nope/, "the reason names the anchor that could not be honoured");
});

test("a provider with no categoryPlacement still lands at the end", () => {
	const built = build(undefined);

	assert.equal(built.order.at(-1), "Tools", "the previous behaviour is preserved");
	const landing = landingOf("tools.rows");
	assert.equal(landing?.requested, "end");
	assert.equal(landing?.landed, "end");
});
