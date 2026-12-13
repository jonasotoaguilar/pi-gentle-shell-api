// T4 / S2, S5: rows are a lazy provider per build, on a page the provider joins explicitly.
//
// The row surface has three invariants these cases pin. `rows(ctx)` is a function, so a build can see
// state the registration never had. The page is the union `own` / `join` / `host`, so rows never land
// in a stranger's page because two owners typed the same words. And a build is a pure read of the
// registry: the same state builds the same rows twice, and everything the build could not honour is
// reported in its result instead of on the console.

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
	CONTRACT_VERSION,
	SHELL_API,
	buildRows,
	createShellApi,
	definePage,
	entriesOf,
	registerRows,
	reportOf,
	resolveNames,
	resolvePages,
} from "../../src/contract/index.ts";
import type { BuiltRow, PageReference, Row, RowBuild, RowContext, RowPlacement } from "../../src/contract/index.ts";

type SymbolHolder = { [key: symbol]: unknown };

function reset(): void {
	delete (globalThis as unknown as SymbolHolder)[SHELL_API];
}

beforeEach(() => {
	reset();
});

const ctx: RowContext = { theme: undefined, configHome: "/tmp/contract-rows" };

/** A row that passes the shape rule: a label, the required preview and an action. */
function row(label: string): Row {
	return { label, preview: () => ({ title: label, sample: label }), action: () => {} };
}

/** The text a host draws for each entry, so an order assertion reads like the screen. */
function labels(rows: readonly BuiltRow[]): string[] {
	return rows.map((entry) =>
		entry.kind === "row" ? entry.label : `${entry.setting}=${entry.values.map((value) => value.value).join(",")}`,
	);
}

function ownPage(id: string, title: string): { own: { id: string; title: string } } {
	return { own: { id, title } };
}

const tools: PageReference = { owner: "app", id: "tools" };

// ---------------------------------------------------------------------------------------------
// A provider is a function, called once per build
// ---------------------------------------------------------------------------------------------

test("rows(ctx) is called once per build, so two builds can see different rows", () => {
	let calls = 0;
	const seen: unknown[] = [];
	registerRows("app", {
		id: "p",
		page: ownPage("tools", "Tools"),
		rows: (context) => {
			calls += 1;
			seen.push(context);
			return [row(`build ${calls}`)];
		},
	});

	assert.equal(calls, 0, "registration never calls the provider");
	const first = buildRows(tools, ctx);
	const second = buildRows(tools, ctx);
	assert.equal(calls, 2, "one call per build, never a static array");
	assert.deepEqual(labels(first.rows), ["build 1"]);
	assert.deepEqual(labels(second.rows), ["build 2"]);
	assert.deepEqual(seen, [ctx, ctx], "the host's context is handed through untouched");
});

test("a provider that is not a function is refused with the field it broke", () => {
	const notAFunction = "rows" as unknown as (context: RowContext) => readonly Row[];
	const dispose = registerRows("app", { id: "p", page: ownPage("tools", "Tools"), rows: notAFunction });
	dispose();
	assert.deepEqual(labels(buildRows(tools, ctx).rows), []);
	assert.deepEqual(
		reportOf("app").refused.map((entry) => [entry.code, entry.key]),
		[["invalid-provider", "p"]],
	);
	assert.deepEqual(reportOf("app").accepted, {}, "a refused provider registers nothing");
});

// ---------------------------------------------------------------------------------------------
// Pages: own, join and host
// ---------------------------------------------------------------------------------------------

test("two owners with one page id keep two pages and two blocks of rows", () => {
	registerRows("app", { id: "p", page: ownPage("tools", "Tools"), rows: () => [row("app row")] });
	registerRows("beta", { id: "p", page: ownPage("tools", "Tools"), rows: () => [row("beta row")] });
	assert.deepEqual(labels(buildRows({ owner: "app", id: "tools" }, ctx).rows), ["app row"]);
	assert.deepEqual(labels(buildRows({ owner: "beta", id: "tools" }, ctx).rows), ["beta row"]);
	assert.deepEqual(resolvePages().map((page) => page.title), ["Tools", "Tools · beta"], "the shared page title is disambiguated");
});

test("own defines the page it draws into, and the title goes through the name policy", () => {
	const dispose = registerRows("app", { id: "p", page: ownPage("tools", "Tools"), rows: () => [row("app row")] });
	assert.deepEqual(resolvePages().map((page) => `${page.owner}/${page.id}`), ["app/tools"]);
	assert.equal(reportOf("app").accepted["pages"], 1, "the page is a real registration");
	dispose();
	assert.deepEqual(resolvePages(), [], "disposing the provider removes the page it created too");
});

test("own keeps a page this owner already declared, so pages.define stays the richer declaration", () => {
	definePage("app", { id: "tools", title: "Tools", order: 1 });
	registerRows("app", { id: "p", page: ownPage("tools", "Renamed"), rows: () => [row("app row")] });
	assert.deepEqual(
		resolvePages().map((page) => [page.title, page.order]),
		[["Tools", 1]],
		"the declared title and position stand instead of being overwritten by a row provider",
	);
	assert.deepEqual(reportOf("app").replaced, [], "and it is not reported as a replacement");
});

test("a join draws only into the page of exactly that owner, never into a page that shares the id", () => {
	registerRows("comments", { id: "c", page: { join: { owner: "app", id: "tools" } }, rows: () => [row("joined")] });
	registerRows("beta", { id: "b", page: ownPage("tools", "Tools"), rows: () => [row("beta row")] });

	assert.deepEqual(labels(buildRows({ owner: "beta", id: "tools" }, ctx).rows), ["beta row"], "beta's page does not attract the join");
	assert.deepEqual(labels(buildRows(tools, ctx).rows), [], "the target page does not exist yet");
	assert.deepEqual(
		reportOf("comments").refused.map((entry) => [entry.code, entry.key]),
		[["unresolved-join", "c"]],
		"and the rows that went nowhere are reported, not silently dropped",
	);
});

test("a join made before its target registers starts drawing once the target does, with no re-registration", () => {
	const build = (): string[] => labels(buildRows(tools, ctx).rows);
	registerRows("comments", { id: "c", page: { join: { owner: "app", id: "tools" } }, rows: () => [row("joined")] });
	assert.deepEqual(build(), []);
	assert.deepEqual(reportOf("comments").refused.map((entry) => entry.code), ["unresolved-join"]);

	const disposeTarget = definePage("app", { id: "tools", title: "Tools" });
	assert.deepEqual(build(), ["joined"], "the same registration draws as soon as the page exists");
	assert.deepEqual(reportOf("comments").refused, [], "and the report stops claiming it is unresolved");

	disposeTarget();
	assert.deepEqual(build(), [], "disposal takes the rows out of the page again");
	assert.deepEqual(
		reportOf("comments").refused.map((entry) => [entry.code, entry.key]),
		[["unresolved-join", "c"]],
		"the join is unresolved again instead of the rows vanishing silently",
	);
});

test("a join made after its target registers draws at once, the other way round", () => {
	definePage("app", { id: "tools", title: "Tools" });
	const dispose = registerRows("comments", { id: "c", page: { join: { owner: "app", id: "tools" } }, rows: () => [row("joined")] });
	assert.deepEqual(labels(buildRows(tools, ctx).rows), ["joined"]);
	assert.deepEqual(reportOf("comments").refused, []);
	dispose();
	assert.deepEqual(labels(buildRows(tools, ctx).rows), []);
});

test("a host page is accepted and resolved as the host, and never creates or becomes an owned page", () => {
	registerRows("app", { id: "p", page: { host: "Tools" }, rows: () => [row("host row")] });
	assert.deepEqual(resolvePages(), [], "a host join creates no page");

	definePage("app", { id: "Tools", title: "Tools" });
	assert.deepEqual(labels(buildRows({ host: "Tools" }, ctx).rows), ["host row"], "the host page draws its rows");
	assert.deepEqual(
		labels(buildRows({ owner: "app", id: "Tools" }, ctx).rows),
		[],
		"an owned page whose id reads the same is not the host page",
	);
});

test("categoryPlacement on a join is refused and reported, and the joining rows still draw", () => {
	definePage("app", { id: "tools", title: "Tools" });
	const dispose = registerRows("comments", {
		id: "c",
		page: { join: { owner: "app", id: "tools" } },
		categoryPlacement: { after: { owner: "app", id: "tools" } },
		rows: () => [row("joined")],
	});
	assert.deepEqual(labels(buildRows(tools, ctx).rows), ["joined"], "one ignored field never costs the rows");
	assert.deepEqual(
		reportOf("comments").refused.map((entry) => [entry.code, entry.key]),
		[["invalid-category-placement", "c"]],
	);
	dispose();
});

test("categoryPlacement on a host page is refused and reported, and the page is not created", () => {
	registerRows("app", {
		id: "p",
		page: { host: "Tools" },
		categoryPlacement: { after: { owner: "app", id: "tools" } },
		rows: () => [row("host row")],
	});
	assert.deepEqual(resolvePages(), []);
	assert.deepEqual(
		reportOf("app").refused.map((entry) => [entry.code, entry.key]),
		[["invalid-category-placement", "p"]],
	);
});

test("categoryPlacement on an own page positions the page the provider defines", () => {
	definePage("app", { id: "first", title: "First" });
	registerRows("app", {
		id: "p",
		page: ownPage("tools", "Tools"),
		categoryPlacement: { after: { owner: "app", id: "first" } },
		rows: () => [row("app row")],
	});
	assert.deepEqual(
		resolvePages().map((page) => `${page.owner}/${page.id}`),
		["app/first", "app/tools"],
		"the page follows the anchor its provider named",
	);
	assert.deepEqual(reportOf("app").refused, []);
});

// ---------------------------------------------------------------------------------------------
// The row contract
// ---------------------------------------------------------------------------------------------

test("a row that fails the shape rule is dropped and reported under the field it broke", () => {
	registerRows("app", {
		id: "p",
		page: ownPage("tools", "Tools"),
		rows: () => [
			{ label: "No preview" } as unknown as Row,
			{ label: "Bad preview", preview: "nope" } as unknown as Row,
			{ label: 7, preview: () => ({ title: "t", sample: "s" }) } as unknown as Row,
			{ label: "Bad visible", preview: () => ({ title: "t", sample: "s" }), visible: true } as unknown as Row,
			{ label: "Bad choice", preview: () => ({ title: "t", sample: "s" }), choice: { setting: "Layout", value: "x" } } as unknown as Row,
			{ label: "Bad keyhint", preview: () => ({ title: "t", sample: "s" }), keyhint: 4 } as unknown as Row,
			row("Good"),
		],
	});

	const build = buildRows(tools, ctx);
	assert.deepEqual(labels(build.rows), ["Good"], "only the row that obeys the contract reaches the page");
	const details = build.refused.map((entry) => entry.detail);
	assert.equal(build.refused.length, 6);
	assert.deepEqual(new Set(build.refused.map((entry) => entry.code)), new Set(["invalid-row"]));
	assert.ok(details.some((detail) => detail.includes("`preview`")), "the missing preview is named");
	assert.ok(details.some((detail) => detail.includes("`label`")), "the unreadable label is named");
	assert.ok(details.some((detail) => detail.includes("`visible`")), "the visible field is named");
	assert.ok(details.some((detail) => detail.includes("`choice.current`")), "the missing current is named");
	assert.ok(details.some((detail) => detail.includes("`keyhint`")), "the keyhint field is named");
	assert.ok(
		build.refused.every((entry) => entry.key === "p"),
		"every drop names the provider whose row it was",
	);
});

test("a throwing visible() hides that row and does not fail the build", () => {
	registerRows("app", {
		id: "p",
		page: ownPage("tools", "Tools"),
		rows: () => [
			{ label: "Hidden by throw", preview: () => ({ title: "t", sample: "s" }), visible: () => { throw new Error("boom"); } },
			{ label: "Hidden by false", preview: () => ({ title: "t", sample: "s" }), visible: () => false },
			{ label: "Shown", preview: () => ({ title: "t", sample: "s" }) },
		],
	});
	const build = buildRows(tools, ctx);
	assert.deepEqual(labels(build.rows), ["Shown"]);
	assert.deepEqual(build.failures, [], "a hidden row is not a provider failure");
	assert.deepEqual(build.refused, []);
});

test("a throwing provider drops exactly its own rows and is reported", () => {
	registerRows("app", {
		id: "a",
		page: ownPage("tools", "Tools"),
		rows: () => {
			throw new Error("provider boom");
		},
	});
	registerRows("app", { id: "b", page: { join: { owner: "app", id: "tools" } }, rows: () => [row("sibling")] });

	const build = buildRows(tools, ctx);
	assert.deepEqual(labels(build.rows), ["sibling"], "every other provider still contributes");
	assert.deepEqual(
		build.failures.map((failure) => [failure.owner, failure.provider, failure.detail]),
		[["app", "a", "provider boom"]],
	);
});

// ---------------------------------------------------------------------------------------------
// Settings: keyed (owner, setting), coalesced inside one owner
// ---------------------------------------------------------------------------------------------

test("consecutive rows of one owner with one setting coalesce into one entry with its values", () => {
	registerRows("app", {
		id: "p",
		page: ownPage("tools", "Tools"),
		rows: () => [
			{ label: "Accent neon", choice: { setting: "Accent", value: "neon", current: () => true }, preview: () => ({ title: "Accent", sample: "neon" }) },
			{ label: "Accent float", choice: { setting: "Accent", value: "float", current: () => false }, preview: () => ({ title: "Accent", sample: "float" }) },
			row("Run"),
			{ label: "Accent matrix", choice: { setting: "Accent", value: "matrix", current: () => false }, preview: () => ({ title: "Accent", sample: "matrix" }) },
		],
	});
	const build = buildRows(tools, ctx);
	assert.deepEqual(
		labels(build.rows),
		["Accent=neon,float", "Run", "Accent=matrix"],
		"a setting interrupted by another row is a new line, because only consecutive rows share one",
	);
	const entry = build.rows[0];
	assert.equal(entry?.kind, "choice");
	if (entry?.kind !== "choice") return;
	assert.deepEqual(
		entry.values.map((value) => value.label),
		["Accent neon", "Accent float"],
		"each value keeps the text its author wrote",
	);
	assert.deepEqual(
		entry.values.map((value) => value.preview().sample),
		["neon", "float"],
		"and its own preview: the preview is how a human sees what the highlighted value does",
	);
});

test("two owners can never share a setting: each owner gets its own line", () => {
	registerRows("app", {
		id: "p",
		page: ownPage("tools", "Tools"),
		rows: () => [{ label: "Layout a", choice: { setting: "Layout", value: "a", current: () => true }, preview: () => ({ title: "Layout", sample: "a" }) }],
	});
	registerRows("comments", {
		id: "p",
		page: { join: { owner: "app", id: "tools" } },
		rows: () => [{ label: "Layout b", choice: { setting: "Layout", value: "b", current: () => true }, preview: () => ({ title: "Layout", sample: "b" }) }],
	});

	const entries = buildRows(tools, ctx).rows;
	assert.deepEqual(labels(entries), ["Layout=a", "Layout=b"], "two lines, never one merged line");
	assert.deepEqual(
		entries.map((entry) => entry.owner),
		["app", "comments"],
	);
});

test("a duplicate value inside one coalesced entry is refused and reported", () => {
	registerRows("app", {
		id: "p",
		page: ownPage("tools", "Tools"),
		rows: () => [
			{ label: "Accent neon", choice: { setting: "Accent", value: "neon", current: () => true }, preview: () => ({ title: "Accent", sample: "neon" }) },
			{ label: "Accent neon again", choice: { setting: "Accent", value: "neon", current: () => false }, preview: () => ({ title: "Accent", sample: "neon" }) },
			{ label: "Accent float", choice: { setting: "Accent", value: "float", current: () => false }, preview: () => ({ title: "Accent", sample: "float" }) },
		],
	});
	const build = buildRows(tools, ctx);
	assert.deepEqual(labels(build.rows), ["Accent=neon,float"], "one value per line reads once");
	assert.deepEqual(
		build.refused.map((entry) => [entry.code, entry.key]),
		[["duplicate-value", "p"]],
	);
	assert.match(build.refused[0]?.detail ?? "", /neon/, "the reason names the duplicated value");
});

// ---------------------------------------------------------------------------------------------
// Placement inside the page
// ---------------------------------------------------------------------------------------------

test("placement and order decide the position of each block inside the page", () => {
	registerRows("app", { id: "start", page: ownPage("tools", "Tools"), placement: "start", rows: () => [row("start")] });
	registerRows("app", { id: "anchor", page: { join: { owner: "app", id: "tools" } }, order: 1, rows: () => [row("anchor")] });
	registerRows("app", { id: "middle", page: { join: { owner: "app", id: "tools" } }, order: 5, rows: () => [row("middle")] });
	registerRows("app", { id: "follower", page: { join: { owner: "app", id: "tools" } }, placement: { after: "anchor" }, rows: () => [row("follower")] });
	assert.deepEqual(
		labels(buildRows(tools, ctx).rows),
		["start", "anchor", "follower", "middle"],
		"start first, then the ordered blocks, and a follower right after its anchor",
	);
});

test("an equal order across two owners breaks by owner, never by load order", () => {
	registerRows("app", { id: "x", page: ownPage("tools", "Tools"), order: 1, rows: () => [row("app")] });
	registerRows("beta", { id: "y", page: { join: { owner: "app", id: "tools" } }, order: 1, rows: () => [row("beta")] });
	assert.deepEqual(labels(buildRows(tools, ctx).rows), ["app", "beta"]);

	reset();
	registerRows("beta", { id: "y", page: ownPage("tools", "Tools"), order: 1, rows: () => [row("beta")] });
	registerRows("app", { id: "x", page: { join: { owner: "beta", id: "tools" } }, order: 1, rows: () => [row("app")] });
	assert.deepEqual(labels(buildRows({ owner: "beta", id: "tools" }, ctx).rows), ["app", "beta"], "the same blocks in the other order");
});

test("a malformed placement is reported at registration and the block still lands at the end", () => {
	const malformed = { after: 7 } as unknown as RowPlacement;
	registerRows("app", { id: "p", page: ownPage("tools", "Tools"), placement: malformed, rows: () => [row("rows")] });
	assert.deepEqual(labels(buildRows(tools, ctx).rows), ["rows"], "one ignored field never costs the rows");
	const refused = reportOf("app").refused;
	assert.deepEqual(refused.map((entry) => [entry.code, entry.key]), [["invalid-placement", "p"]]);
	assert.match(refused[0]?.detail ?? "", /after/, "the reason names the shape that was expected");
});

test("an unsatisfiable placement is reported in the build and the block lands in the end group", () => {
	registerRows("app", { id: "first", page: ownPage("tools", "Tools"), rows: () => [row("first")] });
	registerRows("app", { id: "p", page: { join: { owner: "app", id: "tools" } }, placement: { after: "missing" }, rows: () => [row("rows")] });
	const build = buildRows(tools, ctx);
	assert.deepEqual(labels(build.rows), ["first", "rows"], "refusing a provider over a placement costs the user its rows");
	assert.deepEqual(
		build.refused.map((entry) => [entry.code, entry.key]),
		[["invalid-placement", "p"]],
	);
	assert.match(build.refused[0]?.detail ?? "", /missing/, "the reason names the anchor that could not be honoured");
});

test("an anchor id two owners share is refused instead of guessed, and the cycle falls back to the end", () => {
	registerRows("app", { id: "p", page: ownPage("tools", "Tools"), rows: () => [row("app")] });
	registerRows("beta", { id: "p", page: { join: { owner: "app", id: "tools" } }, rows: () => [row("beta")] });
	registerRows("app", { id: "zeta", page: { join: { owner: "app", id: "tools" } }, placement: { after: "p" }, rows: () => [row("zeta")] });

	let build = buildRows(tools, ctx);
	assert.deepEqual(
		labels(build.rows),
		["app", "zeta", "beta"],
		"an ambiguous anchor is not guessed: the block lands in the end group, ordered like every other block",
	);
	assert.match(build.refused[0]?.detail ?? "", /more than one provider/, "and the reason says why");

	reset();
	registerRows("app", { id: "a", page: ownPage("tools", "Tools"), placement: { after: "b" }, rows: () => [row("a")] });
	registerRows("app", { id: "b", page: { join: { owner: "app", id: "tools" } }, placement: { after: "a" }, rows: () => [row("b")] });
	build = buildRows(tools, ctx);
	assert.deepEqual(labels(build.rows), ["a", "b"], "a cycle falls back to the end in (order, owner, id) order");
	assert.equal(build.refused.length, 2);
	assert.match(build.refused[0]?.detail ?? "", /cycle/);
});

// ---------------------------------------------------------------------------------------------
// Labels and names
// ---------------------------------------------------------------------------------------------

test("two owners with the same row label on one page keep both rows and the duplication is reported", () => {
	registerRows("app", { id: "p", page: ownPage("tools", "Tools"), rows: () => [row("Run")] });
	registerRows("comments", { id: "p", page: { join: { owner: "app", id: "tools" } }, rows: () => [row("Run")] });
	const build = buildRows(tools, ctx);
	assert.deepEqual(labels(build.rows), ["Run", "Run"], "a label is UI text, so both owners keep their row");
	assert.deepEqual(build.duplicates, [{ page: tools, label: "Run", owners: ["app", "comments"] }], "and the report names both owners");
	assert.deepEqual(build.refused, [], "a reported duplicate is not a refusal: both rows are drawn");
});

test("one owner repeating his own label is not a duplicate", () => {
	registerRows("app", {
		id: "p",
		page: ownPage("tools", "Tools"),
		rows: () => [row("Run"), row("Run")],
	});
	const build = buildRows(tools, ctx);
	assert.deepEqual(labels(build.rows), ["Run", "Run"]);
	assert.deepEqual(build.duplicates, []);
});

test("the INTEGRATIONS line name goes through the name policy", () => {
	registerRows("app", { id: "p", name: "Worktrees", page: ownPage("tools", "Tools"), rows: () => [row("app row")] });
	registerRows("comments", { id: "p", name: "Worktrees", page: { join: { owner: "app", id: "tools" } }, rows: () => [row("comments row")] });
	assert.deepEqual(
		resolveNames("row.name").map((entry) => [entry.owner, entry.display]),
		[
			["app", "Worktrees"],
			["comments", "Worktrees · comments"],
		],
	);
	assert.deepEqual(
		reportOf("comments").nameConflicts.map((conflict) => [conflict.surface, conflict.claimant, conflict.display]),
		[["row.name", "comments", "Worktrees · comments"]],
	);
	assert.deepEqual(reportOf("app").nameConflicts, reportOf("comments").nameConflicts, "both sides see the same record");
});

test("a provider name that cannot be read is refused with its reason and stores nothing", () => {
	registerRows("app", { id: "p", name: "", page: ownPage("tools", "Tools"), rows: () => [row("app row")] });
	assert.deepEqual(entriesOf("rows"), [], "a registration whose line name cannot be read is not stored");
	assert.deepEqual(resolvePages(), [], "and it creates no page either");
	assert.deepEqual(reportOf("app").refused.map((entry) => [entry.code, entry.key]), [["invalid-name", "p"]]);
});

// ---------------------------------------------------------------------------------------------
// A build is a pure read
// ---------------------------------------------------------------------------------------------

test("buildRows is a pure function of the registry state", () => {
	definePage("app", { id: "tools", title: "Tools" });
	const stable = row("Stable");
	registerRows("app", { id: "p", page: { join: { owner: "app", id: "tools" } }, rows: () => [stable] });
	const before = {
		entries: entriesOf("rows").length,
		pages: resolvePages(),
		report: reportOf("app"),
	};

	const first = buildRows(tools, ctx);
	const second = buildRows(tools, ctx);
	assert.deepEqual(first, second, "two builds of one state are equal");
	assert.deepEqual(first.rows, second.rows);
	assert.deepEqual(entriesOf("rows").length, before.entries, "a build registers nothing");
	assert.deepEqual(resolvePages(), before.pages, "and it creates no page");
	assert.deepEqual(reportOf("app"), before.report, "and it writes no diagnostics");
});

test("an owned page ref draws nothing once the page is gone, and a host page is a name only", () => {
	const dispose = registerRows("app", { id: "p", page: ownPage("tools", "Tools"), rows: () => [row("app row")] });
	dispose();
	const build: RowBuild = buildRows(tools, ctx);
	assert.deepEqual(build.rows, []);
	assert.deepEqual(build.page, tools, "a build answers for the page it was asked for");
	assert.deepEqual(labels(buildRows({ host: "Tools" }, ctx).rows), [], "no page and no host page exist");
});

test("a replaced provider's disposer cannot take the rows of its successor off the page", () => {
	const first = registerRows("app", { id: "p", page: ownPage("tools", "Tools"), rows: () => [row("first")] });
	registerRows("app", { id: "p", page: ownPage("tools", "Tools"), rows: () => [row("second")] });
	first();
	assert.deepEqual(labels(buildRows(tools, ctx).rows), ["second"], "the live registration still draws its rows");
});

test("disposing the old registration of a replaced provider keeps the page its replacement declares", () => {
	const stale = registerRows("app", { id: "p", page: ownPage("tools", "Tools"), rows: () => [row("first")] });
	registerRows("app", { id: "p", page: ownPage("tools", "Tools"), rows: () => [row("second")] });
	stale();
	assert.deepEqual(
		resolvePages().map((page) => `${page.owner}/${page.id}`),
		["app/tools"],
		"the page its replacement still declares is listed",
	);
	assert.deepEqual(labels(buildRows(tools, ctx).rows), ["second"], "and the live provider still draws into it");
});

test("disposing the last provider that declares a page removes it, and its joiners are unresolved again", () => {
	const dispose = registerRows("app", { id: "p", page: ownPage("tools", "Tools"), rows: () => [row("app row")] });
	registerRows("comments", { id: "c", page: { join: { owner: "app", id: "tools" } }, rows: () => [row("joined")] });
	assert.deepEqual(labels(buildRows(tools, ctx).rows), ["app row", "joined"], "both providers draw while the page exists");

	dispose();
	assert.deepEqual(resolvePages(), [], "the page follows the lifetime of its last declarer");
	assert.deepEqual(labels(buildRows(tools, ctx).rows), [], "the joiner draws nothing into a page that is gone");
	assert.deepEqual(
		reportOf("comments").refused.map((entry) => [entry.code, entry.key]),
		[["unresolved-join", "c"]],
		"and the join is reported instead of the rows disappearing silently",
	);
});

test("the handle offers the rows surface with the owner it declared", () => {
	const shell = createShellApi({ owner: "app", contract: CONTRACT_VERSION });
	shell.rows.register({ id: "p", page: ownPage("tools", "Tools"), rows: () => [row("app row")] });
	assert.deepEqual(labels(buildRows(tools, ctx).rows), ["app row"]);
	assert.equal(reportOf("app").accepted["rows"], 1);
	assert.ok(Object.isFrozen(shell.rows), "the surface is a frozen handle, like the handle itself");
});

test("a choice value keeps the action its row declared, so the host can run it", () => {
	const api = createShellApi({ owner: "app", contract: 2 });
	const pressed: string[] = [];
	api.rows.register({
		id: "modes",
		page: ownPage("tools", "Tools"),
		rows: () => [
			{ label: "Compact", preview: () => ({ title: "Compact", sample: "" }), choice: { setting: "mode", value: "compact", current: () => true }, action: () => void pressed.push("compact") },
			{ label: "Full", preview: () => ({ title: "Full", sample: "" }), choice: { setting: "mode", value: "full", current: () => false }, action: () => void pressed.push("full") },
		],
	});
	const line = buildRows(tools, ctx).rows.find((row) => row.kind === "choice");
	assert.ok(line !== undefined && line.kind === "choice");
	const first = line.values[0];
	assert.ok(first !== undefined);
	assert.equal(typeof first.action, "function");
	first.action?.();
	assert.deepEqual(pressed, ["compact"]);
});

test("a row's requiresReload reaches the build for a button and for a choice value, and a non-boolean is refused", () => {
	const api = createShellApi({ owner: "app", contract: 2 });
	api.rows.register({
		id: "restart",
		page: ownPage("tools", "Tools"),
		rows: () => [
			{ label: "Write config", preview: () => ({ title: "Write config", sample: "" }), requiresReload: true, action: () => {} },
			{ label: "Mode Off", preview: () => ({ title: "Off", sample: "" }), requiresReload: true, choice: { setting: "Mode", value: "Off", current: () => false }, action: () => {} },
			{ label: "Mode On", preview: () => ({ title: "On", sample: "" }), choice: { setting: "Mode", value: "On", current: () => true }, action: () => {} },
		],
	});
	api.rows.register({
		id: "bad",
		page: ownPage("tools", "Tools"),
		rows: () => [
			{
				label: "Bad",
				preview: () => ({ title: "Bad", sample: "" }),
				requiresReload: "yes" as unknown as boolean,
				action: () => {},
			},
		],
	});

	const build = buildRows(tools, ctx);
	const button = build.rows.find((row) => row.kind === "row");
	assert.ok(button !== undefined && button.kind === "row");
	assert.equal(button.requiresReload, true, "the button carries the field");

	const line = build.rows.find((row) => row.kind === "choice");
	assert.ok(line !== undefined && line.kind === "choice");
	assert.deepEqual(
		line.values.map((value) => value.requiresReload),
		[true, undefined],
		"only the value whose row declared it carries the field",
	);
	assert.deepEqual(
		build.refused.map((entry) => [entry.code, entry.key]),
		[["invalid-row", "bad"]],
		"a non-boolean is refused with the field named",
	);
	assert.match(build.refused[0]?.detail ?? "", /requiresReload/);
});
