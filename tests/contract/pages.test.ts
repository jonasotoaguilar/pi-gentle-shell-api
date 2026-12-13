// T3 / S2, S5: a page is an owned registration, and every ordering is `(order, owner, id)`.
//
// Pages are read through `resolvePages()` and through the handle's own surface, so these cases pin
// the two things a host can rely on: two owners never share a page, and the same registrations draw
// the same list whatever order they were made in. A title is a visible name, so it goes through the
// name policy and lands in both owners' reports.

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
	CONTRACT_VERSION,
	SHELL_API,
	createShellApi,
	definePage,
	registerRows,
	reportOf,
	resolvePages,
} from "../../src/contract/index.ts";
import type { CategoryPlacement, ResolvedPage } from "../../src/contract/index.ts";

type SymbolHolder = { [key: symbol]: unknown };

function reset(): void {
	delete (globalThis as unknown as SymbolHolder)[SHELL_API];
}

beforeEach(() => {
	reset();
});

const refs = (pages: readonly ResolvedPage[]): string[] => pages.map((page) => `${page.owner}/${page.id}`);
const titles = (pages: readonly ResolvedPage[]): string[] => pages.map((page) => page.title);

test("a page is owned: two owners with one page id keep two pages and the shared title is disambiguated", () => {
	const app = createShellApi({ owner: "app", contract: CONTRACT_VERSION });
	const comments = createShellApi({ owner: "comments", contract: CONTRACT_VERSION });
	app.pages.define({ id: "customize", title: "Customize" });
	comments.pages.define({ id: "customize", title: "Customize" });

	assert.deepEqual(refs(resolvePages()), ["app/customize", "comments/customize"], "both pages survive, each under its owner");
	assert.deepEqual(titles(resolvePages()), ["Customize", "Customize · comments"], "the later owner reads with its owner appended");

	const conflict = {
		surface: "page.title",
		name: "Customize",
		keeper: "app",
		claimant: "comments",
		display: "Customize · comments",
	};
	assert.deepEqual(app.report().nameConflicts, [conflict], "the conflict lands in the keeper's report");
	assert.deepEqual(comments.report().nameConflicts, [conflict], "and in the claimant's");
	assert.equal(app.report().accepted["pages"], 1);
	assert.equal(comments.report().accepted["pages"], 1);
});

test("two owners with different page ids and the same title still get two pages", () => {
	definePage("app", { id: "worktrees", title: "Tools" });
	definePage("comments", { id: "comments", title: "Tools" });
	assert.deepEqual(refs(resolvePages()), ["app/worktrees", "comments/comments"]);
	assert.deepEqual(titles(resolvePages()), ["Tools", "Tools · comments"]);
	assert.deepEqual(
		reportOf("comments").nameConflicts.map((conflict) => [conflict.name, conflict.keeper, conflict.claimant]),
		[["Tools", "app", "comments"]],
	);
});

test("pages order by (order, owner, id), so an equal order and the load order never decide", () => {
	definePage("beta", { id: "yankee", title: "Yankee" });
	definePage("beta", { id: "alpha", title: "Alpha", order: 1 });
	definePage("app", { id: "zulu", title: "Zulu", order: 1 });

	const ordered = refs(resolvePages());
	assert.deepEqual(
		ordered,
		["app/zulu", "beta/alpha", "beta/yankee"],
		"an equal order breaks by owner, then id, and a page without one follows",
	);

	reset();
	definePage("app", { id: "zulu", title: "Zulu", order: 1 });
	definePage("beta", { id: "alpha", title: "Alpha", order: 1 });
	definePage("beta", { id: "yankee", title: "Yankee" });
	assert.deepEqual(refs(resolvePages()), ordered, "the reversed registration order draws the same list");
});

test("the same owner redefining a page replaces it instead of adding a second page, and is reported", () => {
	definePage("app", { id: "one", title: "One" });
	definePage("app", { id: "two", title: "Two" });
	definePage("app", { id: "two", title: "Second" });

	assert.deepEqual(refs(resolvePages()), ["app/one", "app/two"], "one page under that id, never two");
	assert.deepEqual(titles(resolvePages()), ["One", "Second"], "the later definition is the title a host prints");
	assert.deepEqual(reportOf("app").replaced, [{ surface: "pages", key: "two" }]);
	assert.equal(reportOf("app").accepted["pages"], 3, "every accepted definition is counted");
});

test("replacing a page's title releases the title it no longer claims", () => {
	definePage("app", { id: "one", title: "Worktrees" });
	definePage("comments", { id: "two", title: "Worktrees" });
	assert.equal(titles(resolvePages())[1], "Worktrees · comments", "the two owners collide on the title");

	definePage("app", { id: "one", title: "Trees" });
	assert.deepEqual(titles(resolvePages()), ["Trees", "Worktrees"], "the freed title falls back to plain");
	assert.deepEqual(reportOf("comments").nameConflicts, [], "a released claim leaves no conflict behind");
	assert.deepEqual(reportOf("app").nameConflicts, []);
});

test("a disposer removes the page it created, and a double dispose is a no-op", () => {
	const dispose = definePage("app", { id: "tools", title: "Tools" });
	definePage("app", { id: "other", title: "Other" });
	dispose();
	assert.deepEqual(refs(resolvePages()), ["app/other"], "only the disposed page is gone");
	assert.equal(reportOf("app").accepted["pages"], 2, "a removal is not an erasure of the history");

	dispose();
	assert.deepEqual(refs(resolvePages()), ["app/other"]);
});

test("categoryPlacement places a page after the owned page it names", () => {
	definePage("app", { id: "a", title: "A" });
	definePage("app", { id: "z", title: "Z" });
	definePage("app", { id: "b", title: "B", categoryPlacement: { after: { owner: "app", id: "z" } } });
	assert.deepEqual(refs(resolvePages()), ["app/a", "app/z", "app/b"], "b follows z instead of sorting by id");
});

test("a categoryPlacement anchor is an owned reference, never a string coincidence", () => {
	definePage("app", { id: "z", title: "Z" });
	definePage("app", { id: "b", title: "B", categoryPlacement: { after: { owner: "beta", id: "z" } } });
	assert.deepEqual(refs(resolvePages()), ["app/b", "app/z"], "another owner's page id is not the anchor");
	assert.deepEqual(
		reportOf("app").refused.map((entry) => [entry.code, entry.key]),
		[["invalid-category-placement", "b"]],
		"the unsatisfiable anchor is reported instead of silently ignored",
	);

	definePage("beta", { id: "z", title: "Z" });
	assert.deepEqual(
		refs(resolvePages()),
		["app/z", "beta/z", "app/b"],
		"the anchor starts working once its page exists, and b draws right after it",
	);
	assert.deepEqual(reportOf("app").refused, [], "and the report stops claiming a problem that is gone");
});

test("a malformed categoryPlacement is refused and ignored, and the page still exists at the end", () => {
	const malformed = { after: "a" } as unknown as CategoryPlacement;
	definePage("app", { id: "a", title: "A" });
	definePage("app", { id: "b", title: "B", categoryPlacement: malformed });
	assert.deepEqual(refs(resolvePages()), ["app/a", "app/b"], "costing the page because of one field is not acceptable");
	const refused = reportOf("app").refused;
	assert.deepEqual(refused.map((entry) => [entry.code, entry.key]), [["invalid-category-placement", "b"]]);
	assert.match(refused[0]?.detail ?? "", /after/, "the reason names the field and the shape it expected");
});

test("a page can be placed after a host page, and the anchor is carried on the resolved page", () => {
	definePage("app", { id: "tools", title: "Tools", categoryPlacement: { after: { host: "Sections" } } });
	const [page] = resolvePages();
	assert.equal(page?.hostAnchor, "Sections", "the host anchor is resolved so the bridge can place the page");
	assert.deepEqual(reportOf("app").refused, [], "the contract does not refuse a host page it cannot know");
});

test("a malformed host anchor is refused with the placement rule and the page still exists at the end", () => {
	const malformed = [
		{ after: { host: "" } },
		{ after: { host: 3 } },
		{ after: {} },
		{ after: "Sections" },
	];
	malformed.forEach((placement, index) => {
		definePage("app", {
			id: `bad-${index}`,
			title: `Bad ${index}`,
			categoryPlacement: placement as unknown as CategoryPlacement,
		});
	});
	assert.deepEqual(
		refs(resolvePages()),
		["app/bad-0", "app/bad-1", "app/bad-2", "app/bad-3"],
		"one ignored field never costs the page",
	);
	const refused = reportOf("app").refused;
	assert.deepEqual(
		refused.map((entry) => [entry.code, entry.key]),
		[
			["invalid-category-placement", "bad-0"],
			["invalid-category-placement", "bad-1"],
			["invalid-category-placement", "bad-2"],
			["invalid-category-placement", "bad-3"],
		],
	);
	for (const entry of refused) {
		assert.match(entry.detail, /host/, "the rule names the host form it accepts");
	}
});

test("an anchored cycle falls back to the end and is reported, so no page is lost", () => {
	definePage("app", { id: "a", title: "A", categoryPlacement: { after: { owner: "app", id: "b" } } });
	definePage("app", { id: "b", title: "B", categoryPlacement: { after: { owner: "app", id: "a" } } });
	assert.deepEqual(refs(resolvePages()), ["app/a", "app/b"], "both pages land at the end in id order");
	const refused = reportOf("app").refused;
	assert.deepEqual(refused.map((entry) => entry.code), ["invalid-category-placement", "invalid-category-placement"]);
	assert.match(refused[0]?.detail ?? "", /cycle/, "the reason names the cycle");
});

test("a page whose title cannot be read is refused with its reason and stores nothing", () => {
	const dispose = definePage("app", { id: "blank", title: "" });
	assert.deepEqual(resolvePages(), [], "a page nobody could print is not stored");
	dispose();
	assert.deepEqual(reportOf("app").refused.map((entry) => [entry.code, entry.key]), [["invalid-name", "blank"]]);
	assert.deepEqual(reportOf("app").accepted, {}, "a refused definition accepts nothing");
});

test("a page two providers of one owner declare is removed with the last of them", () => {
	const first = registerRows("app", { id: "one", page: { own: { id: "tools", title: "Tools" } }, rows: () => [] });
	const second = registerRows("app", { id: "two", page: { own: { id: "tools", title: "Tools" } }, rows: () => [] });
	assert.deepEqual(refs(resolvePages()), ["app/tools"], "one page, declared by two providers of its owner");

	first();
	assert.deepEqual(refs(resolvePages()), ["app/tools"], "the provider that still declares it keeps the page");

	second();
	assert.deepEqual(resolvePages(), [], "the last declarer takes the page with it");
});

test("an explicitly defined page is never removed by a provider's disposer", () => {
	definePage("app", { id: "tools", title: "Tools", order: 1 });
	const declaredAfter = registerRows("app", { id: "p", page: { own: { id: "tools", title: "Renamed" } }, rows: () => [] });
	declaredAfter();
	assert.deepEqual(
		resolvePages().map((page) => [page.title, page.order]),
		[["Tools", 1]],
		"a page the owner defined keeps the declaration it made",
	);

	const declaredBefore = registerRows("app", { id: "q", page: { own: { id: "z", title: "Z" } }, rows: () => [] });
	definePage("app", { id: "z", title: "Zulu" });
	declaredBefore();
	assert.deepEqual(refs(resolvePages()), ["app/tools", "app/z"], "the explicit definition outlives the provider that first declared the page");
	assert.deepEqual(
		resolvePages().map((page) => page.title),
		["Tools", "Zulu"],
		"and the title is the one the owner defined",
	);
});

test("resolvePages is a pure read: equal for equal state, and an earlier answer is not a live view", () => {
	definePage("app", { id: "a", title: "A" });
	const first = resolvePages();
	assert.deepEqual(resolvePages(), first, "two reads of one state are equal");

	definePage("app", { id: "b", title: "B" });
	assert.deepEqual(refs(first), ["app/a"], "an earlier answer is a snapshot, not a live view");
	assert.deepEqual(refs(resolvePages()), ["app/a", "app/b"]);
});
