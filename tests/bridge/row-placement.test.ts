// Row placement: where a provider's block lands, and what decides the order inside one slot.
//
// Ported from `odd-worktree/tests/shell-api/row-placement.test.ts` (12e9b9a). In the oracle the
// resolver (`bus.resolveRowPlacements`) produced a per-provider resolution; in v2 the CONTRACT owns
// that resolution (`src/contract/rows.ts` `buildRows`), and the capture backend applies it to the
// host's array. So the order assertions below are made through the one place a user can see them —
// the rows the menu renders — and the requested/landed pair the oracle printed as
// `category/id@landing` is read from the bridge's landing record, which carries the same three facts
// (`path:line` of the reading code: `src/bridge/bus.ts` `RowPlacementLandingRecord`).
//
// Two adaptations apply to every case and are not repeated per test:
//   - `registerRows(provider)` is `registerRows(owner, provider)` and the oracle's `category` is
//     `page: { host: "<page name>" }`, because identity is `(owner, id)` and a row has no category;
//   - a provider that produced no rows has no landing, so every provider below contributes one row
//     labelled with its id — "where the block landed" is only observable for a block that exists.
//
// SET ASIDE, verbatim by test name, with their owning unit — never dropped or weakened:
//   - "a malformed placement is rejected and the provider still registers as end"
//   - "a placement shape the type does not allow is rejected and reported"
//   - "a conforming re-registration clears the placement rejection"
//   - "a valid placement is stored on the provider exactly as written"
//   - "the resolver never throws on a malformed stored placement"
// All five assert REGISTRATION and REPORTING, which is the contract's now (T4): the placement shape is
// validated at `registerRows` and the refusal is recorded on the owner's report
// (`tests/contract/rows.test.ts` "a malformed placement is reported at registration and the block
// still lands at the end"). v2 also keeps a refusal as history in the owner's report instead of
// clearing it on a re-registration, which is why the "clears the placement rejection" case cannot be
// re-expressed here without contradicting the contract's reporting model.

import assert from "node:assert/strict";
import test from "node:test";

import { getRowPlacementLandings, resetBridgeBusStateForTests } from "../../src/bridge/bus.ts";
import { installCaptureBackend, resetCaptureStateForTests } from "../../src/bridge/capture.ts";
import { resetRowNameRejectionsForTests } from "../../src/bridge/row-names.ts";
import { registerRows } from "../../src/contract/rows.ts";
import type { Row, RowPlacement, RowProviderInput } from "../../src/contract/types.ts";
import { createFakeHost, type FakeRow } from "./fake-host.ts";

const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

const OWNER = "loon";

/** The host's own pages, in the order the oracle picked: the first one is the page under test. */
const HOST = ["Layout", "Banner", "Cards", "Settings"] as const;

/** The shortest array the capture recognises as a menu (`MIN_ROW_ARRAY_LENGTH` in `capture.ts`). */
const MIN_ROW_ARRAY_LENGTH = 3;

const row = (label: string): Row => ({
	label,
	preview: () => ({ title: label, sample: `${label}: what this row reads` }),
	action: () => {},
});

/**
 * One host row per page, so every page a provider can name has a row to sit before or after. The pages a
 * case names come first, deduplicated and padded up to `MIN_ROW_ARRAY_LENGTH` rows with the remaining
 * pages of the menu, because the capture only recognises a row-like array of at least three rows.
 */
const hostRows = (pages: readonly string[] = HOST): FakeRow[] => {
	const ordered: string[] = [];
	for (const page of pages) {
		if (!ordered.includes(page)) ordered.push(page);
	}
	for (const page of HOST) {
		if (ordered.length >= MIN_ROW_ARRAY_LENGTH) break;
		if (!ordered.includes(page)) ordered.push(page);
	}
	return ordered.map((page) => ({
		category: page,
		label: `${page}: builtin`,
		preview: () => ({ title: page, sample: `the host's own ${page} row` }),
		action: () => {},
	}));
};

const labelText = (candidate: FakeRow): string =>
	typeof candidate.label === "function" ? candidate.label() : (candidate.label ?? "");

const pageLabels = (rows: readonly FakeRow[], page: string): string[] =>
	rows.filter((candidate) => (candidate.category ?? "Settings") === page).map(labelText);

/** A provider with one row labelled by its id, so "where did this block land" is observable. */
const provider = (id: string, extra: Partial<RowProviderInput> = {}): RowProviderInput & { readonly id: string } => ({
	id,
	page: { host: "Layout" },
	rows: () => [row(id)],
	...extra,
});

/**
 * Register these providers and build one host menu. Returns the answer in the oracle's one-string
 * shape — `page/providerId@landing` per block, in the order the contract drew them — plus the labels
 * the menu really shows on the first page.
 */
const build = (
	providers: readonly RowProviderInput[],
	pages: readonly string[] = HOST,
): { places: string[]; layout: string[]; rows: FakeRow[] } => {
	const rows = hostRows(pages);
	const ui = {
		custom: (factory: (ui: unknown, theme: unknown, ...rest: unknown[]) => unknown): unknown =>
			factory(ui, undefined),
	};
	for (const entry of providers) registerRows(OWNER, entry);
	installCaptureBackend(ui);
	// A host that maps its rows to labels only: the provisional early path proves nothing, so the late
	// decision is the one that places the blocks.
	ui.custom(() => {
		rows.map((candidate) => candidate.label);
		return { invalidate: () => {} };
	});
	return {
		places: getRowPlacementLandings().map((landing) => `${landing.page}/${landing.providerId}@${landing.landed}`),
		layout: pageLabels(rows, "Layout"),
		rows,
	};
};

const landingOf = (providerId: string): ReturnType<typeof getRowPlacementLandings>[number] | undefined =>
	getRowPlacementLandings().find((entry) => entry.providerId === providerId);

const reset = (): void => {
	delete holder()[REGISTRY];
	resetBridgeBusStateForTests();
	resetCaptureStateForTests();
	resetRowNameRejectionsForTests();
};

test.beforeEach(reset);

/** S2. Registration order decides nothing: the same providers in any load order draw the same rows. */
test("the same registrations in any load order draw the same rows", () => {
	const registrations = [
		provider("start-b", { placement: "start" }),
		provider("start-a", { placement: "start" }),
		provider("after-a", { placement: { after: "start-a" } }),
		provider("plain-b"),
		provider("plain-a"),
		provider("numbered", { order: 1 }),
		provider("early", { order: -2, placement: { after: "start-a" } }),
	];
	const permutations = [
		registrations,
		[...registrations].reverse(),
		[
			registrations[3] as RowProviderInput,
			registrations[0] as RowProviderInput,
			registrations[6] as RowProviderInput,
			registrations[2] as RowProviderInput,
			registrations[5] as RowProviderInput,
			registrations[1] as RowProviderInput,
			registrations[4] as RowProviderInput,
		],
	];

	const answers = permutations.map((permutation) => {
		reset();
		return build(permutation);
	});

	assert.deepEqual(answers[1]?.places, answers[0]?.places, "reverse load order, the same rows");
	assert.deepEqual(answers[2]?.places, answers[0]?.places, "one more order, the same rows");
	assert.deepEqual(answers[0]?.places, [
		"Layout/start-a@start",
		'Layout/early@after "start-a"',
		'Layout/after-a@after "start-a"',
		"Layout/start-b@start",
		"Layout/numbered@end",
		"Layout/plain-a@end",
		"Layout/plain-b@end",
	]);
	assert.deepEqual(
		answers[0]?.layout,
		["start-a", "early", "after-a", "start-b", "Layout: builtin", "numbered", "plain-a", "plain-b"],
		"the start side precedes the host's own row, the end side follows it, and both keep that order",
	);
});

/** S2. Finite `order` first, ascending, then the rest; ties by id. */
test("a finite order comes first ascending, then the rest by id", () => {
	const { places } = build([
		provider("b", { order: 5 }),
		provider("a", { order: 5 }),
		provider("z"),
		provider("m", { order: -1 }),
		// `NaN` is not a position (`sortableOrder` refuses it), so this provider opted into nothing.
		provider("nan", { order: Number.NaN }),
	]);

	assert.deepEqual(places, [
		"Layout/m@end",
		"Layout/a@end",
		"Layout/b@end",
		"Layout/nan@end",
		"Layout/z@end",
	]);
});

test("the id tiebreak is UTF-16 code units, not a locale collation", () => {
	// In a locale-aware comparison `ä` sorts near `a`; by code unit it sorts after `z`.
	assert.deepEqual(build([provider("ä"), provider("a"), provider("Z")]).places, [
		"Layout/Z@end",
		"Layout/a@end",
		"Layout/ä@end",
	]);
});

/** S3. Several providers after the same anchor are one block, ordered by the S2 rule. */
test("several providers after one anchor sit as a block right after it, ordered by id", () => {
	assert.deepEqual(
		build([
			provider("anchor", { placement: "start" }),
			provider("second", { placement: { after: "anchor" } }),
			provider("first", { placement: { after: "anchor" } }),
			provider("tail", { placement: "end" }),
		]).places,
		[
			"Layout/anchor@start",
			'Layout/first@after "anchor"',
			'Layout/second@after "anchor"',
			"Layout/tail@end",
		],
	);
});

test("a block after a provider keeps a finite order ahead of the plain ids", () => {
	assert.deepEqual(
		build([
			provider("anchor", { placement: "start" }),
			provider("plain-b", { placement: { after: "anchor" } }),
			provider("plain-a", { placement: { after: "anchor" } }),
			provider("numbered", { placement: { after: "anchor" }, order: 3 }),
		]).places,
		[
			"Layout/anchor@start",
			'Layout/numbered@after "anchor"',
			'Layout/plain-a@after "anchor"',
			'Layout/plain-b@after "anchor"',
		],
	);
});

/** S3. Chains resolve transitively: A after B after C. */
test("an after-anchor chain is resolved transitively", () => {
	const { places } = build([
		provider("a", { placement: "start" }),
		provider("b", { placement: { after: "a" } }),
		provider("c", { placement: { after: "b" } }),
	]);

	assert.deepEqual(places, ["Layout/a@start", 'Layout/b@after "a"', 'Layout/c@after "b"']);
	// CHANGED: the oracle read the resolver's own `anchor` field (`'"b"'`); v2 keeps no second copy of
	// the resolution, so the same fact is read from the requested placement the landing records.
	assert.equal(landingOf("c")?.requested, 'after "b"');
});

/** S5. A cycle, or a provider after itself, falls back to the end with a reason. */
test("two providers that would sit after each other both fall back to the end", () => {
	const { places } = build([
		provider("a", { placement: { after: "b" } }),
		provider("b", { placement: { after: "a" } }),
		provider("c", { placement: { after: "a" } }),
	]);

	assert.deepEqual(places, ["Layout/a@end", 'Layout/c@after "a"', "Layout/b@end"]);
	assert.match(landingOf("a")?.reason ?? "", /cycle/);
	assert.match(landingOf("b")?.reason ?? "", /cycle/);
	assert.equal(landingOf("c")?.reason, undefined, "a provider leading into a broken cycle still draws after its anchor");
});

test("a provider that asks to sit after itself falls back to the end", () => {
	const { places } = build([provider("loop", { placement: { after: "loop" } })]);

	assert.deepEqual(places, ["Layout/loop@end"]);
	assert.match(landingOf("loop")?.reason ?? "", /cycle/);
});

/** S5. An anchor nobody registered falls back to the end, and says so. */
test("after an id that is not a registered provider falls back to the end", () => {
	const { places } = build([provider("lost", { placement: { after: "nobody" } })]);

	assert.deepEqual(places, ["Layout/lost@end"]);
	assert.equal(landingOf("lost")?.requested, 'after "nobody"');
	// CHANGED: the contract's own refusal text, quoted verbatim instead of the oracle's wording. The
	// fact is the same one the oracle pinned — the anchor is not a provider on this page.
	assert.match(landingOf("lost")?.reason ?? "", /is not a row provider on this page/);
});

/** S5. An anchor that exists on another page cannot be honoured on this one. */
test("after a provider on another page falls back to the end", () => {
	// CHANGED (was "after a provider in another category"): a page is a page in v2, and an anchor is
	// resolved among the providers of the page it is declared on — a cross-page anchor is refused
	// rather than searched for across the menu.
	const { places } = build([
		provider("other", { page: { host: "Banner" } }),
		provider("follower", { placement: { after: "other" } }),
	]);

	assert.deepEqual([...places].sort(), ["Banner/other@end", "Layout/follower@end"]);
	assert.match(landingOf("follower")?.reason ?? "", /is not a row provider on this page/);
});

/** S1. `"start"` sits before the first host row of the provider's page. */
test("start lands before the page's first row", () => {
	const { places, layout } = build([provider("plain"), provider("top", { placement: "start" })]);

	assert.deepEqual(places, ["Layout/top@start", "Layout/plain@end"]);
	assert.deepEqual(layout, ["top", "Layout: builtin", "plain"], "one row before the host's own, one in the tail");
	assert.equal(landingOf("top")?.requested, "start");
	assert.equal(landingOf("top")?.reason, undefined, "the request was honoured, so there is nothing to report");
});

/** S5. A page the host did not build has no row to sit before or after. */
test("start and after on a page the host did not build fall back to the end with a reason", () => {
	const { places } = build(
		[
			provider("created", { page: { host: "Plugins" }, placement: "start" }),
			provider("after-created", { page: { host: "Plugins" }, placement: { after: "created" } }),
			provider("plain", { page: { host: "Plugins" } }),
		],
		["Layout"],
	);

	// CHANGED: the contract draws the start block first, so the landings are reported in that order
	// instead of the oracle resolver's. The set of blocks and every landing are the same.
	assert.deepEqual([...places].sort(), ["Plugins/after-created@end", "Plugins/created@end", "Plugins/plain@end"]);
	assert.match(landingOf("created")?.reason ?? "", /did not build/);
	assert.match(landingOf("after-created")?.reason ?? "", /did not build/);
	assert.equal(landingOf("plain")?.reason, undefined, "the default `end` needs no host row, so it is still honoured");
});

/** The host-page input is a menu, not a list of answers: how it was collected cannot change them. */
test("the host page collection order never changes the answer", () => {
	const providers = [
		provider("top", { placement: "start" }),
		provider("after-top", { placement: { after: "top" } }),
		provider("plain"),
	];

	const first = build(providers, ["Layout", "Banner"]);
	reset();
	const second = build(providers, ["Banner", "Layout", "Layout"]);

	assert.deepEqual(first.places, second.places);
	assert.deepEqual(first.layout, second.layout);
});

// ---------------------------------------------------------------------------------------------
// The same rules through the capture splices
// ---------------------------------------------------------------------------------------------

test("the capture backend keeps a start block and its after follower inside the page", () => {
	const host = createFakeHost({ rows: hostRows(["Cards", "Banner", "Layout"]) });
	registerRows(OWNER, { id: "loon.top", page: { host: "Layout" }, placement: "start", rows: () => [row("Loon top")] });
	registerRows(OWNER, {
		id: "loon.next",
		page: { host: "Layout" },
		placement: { after: "loon.top" },
		rows: () => [row("Loon next")],
	});
	installCaptureBackend(host.ui);

	host.buildMenu();

	assert.deepEqual(pageLabels(host.liveRows(), "Layout"), ["Loon top", "Loon next", "Layout: builtin"]);
	assert.deepEqual(
		[...new Set(host.categories())],
		["Cards", "Banner", "Layout"],
		"the host's page list is unchanged: the provisional insert cannot hide an existing page",
	);
});

/** A placement the contract could not honour is still a placement the diagnostics can name. */
test("a refused placement never throws and still lands at the end", () => {
	// The registration rule itself belongs to the contract (see the header); what this pins is the
	// capture's half: the provider keeps drawing, at the end, with a landing that says `end`.
	const malformed = { after: "" } as unknown as RowPlacement;

	const { places, layout } = build([provider("broken", { placement: malformed })]);

	assert.deepEqual(places, ["Layout/broken@end"]);
	assert.equal(landingOf("broken")?.requested, "end", "a refused placement is no placement at all");
	assert.deepEqual(layout, ["Layout: builtin", "broken"]);
});
