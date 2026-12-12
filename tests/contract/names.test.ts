// T2 / S5: two owners that print the same words keep both entries, and the one
// that loses the plain name is disambiguated with its owner.
//
// The claim is recorded per surface and the display name is derived from the
// whole claim set, sorted by `(name, owner)`, so neither the registration order
// nor a reload can move the suffix from one owner to the other.

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
	CONTRACT_VERSION,
	SHELL_API,
	claimName,
	createShellApi,
	disambiguate,
	displayName,
	entriesOf,
	registerNamed,
	release,
	reportOf,
	resolveNames,
} from "../../src/contract/index.ts";
import type { Disposer } from "../../src/contract/index.ts";

type SymbolHolder = { [key: symbol]: unknown };

function reset(): void {
	delete (globalThis as unknown as SymbolHolder)[SHELL_API];
}

beforeEach(() => {
	reset();
});

/** A section registration: the entry is keyed by `(owner, id)`, its card title is the visible name. */
function section(owner: string, id: string, title: string): Disposer {
	return registerNamed({
		surface: "sections",
		nameSurface: "section.title",
		owner,
		id,
		name: title,
		value: { owner, id, title },
	});
}

test("the plain name is used while it is free", () => {
	const shell = createShellApi({ owner: "app", contract: CONTRACT_VERSION });
	const dispose = section("app", "worktrees", "Worktrees");
	assert.equal(displayName("section.title", "app", "Worktrees"), "Worktrees");
	assert.deepEqual(resolveNames("section.title"), [{ name: "Worktrees", owner: "app", display: "Worktrees" }]);
	assert.deepEqual(shell.report().nameConflicts, [], "one owner claiming a name is not a conflict");
	assert.deepEqual(shell.report().accepted, { sections: 1 });
	dispose();
});

test("two owners with the same title both survive, the second with its owner appended", () => {
	const app = createShellApi({ owner: "app", contract: CONTRACT_VERSION });
	const comments = createShellApi({ owner: "comments", contract: CONTRACT_VERSION });
	const disposeApp = section("app", "worktrees", "Worktrees");
	const disposeComments = section("comments", "worktrees", "Worktrees");

	const entries = entriesOf("sections");
	assert.deepEqual(
		entries.map((entry) => [entry.owner, entry.id]),
		[
			["app", "worktrees"],
			["comments", "worktrees"],
		],
		"both entries survive: the disambiguation never drops the second one",
	);
	assert.deepEqual(
		entries.map((entry) => entry.value),
		[
			{ owner: "app", id: "worktrees", title: "Worktrees" },
			{ owner: "comments", id: "worktrees", title: "Worktrees" },
		],
		"each owner keeps his own payload",
	);
	assert.equal(displayName("section.title", "app", "Worktrees"), "Worktrees", "the owner that sorts first keeps the plain name");
	assert.equal(displayName("section.title", "comments", "Worktrees"), "Worktrees · comments");
	assert.deepEqual(
		resolveNames("section.title").map((entry) => [entry.owner, entry.display]),
		[
			["app", "Worktrees"],
			["comments", "Worktrees · comments"],
		],
	);
	assert.deepEqual(comments.report().nameConflicts, [
		{
			surface: "section.title",
			name: "Worktrees",
			keeper: "app",
			claimant: "comments",
			display: "Worktrees · comments",
		},
	]);
	assert.deepEqual(app.report().nameConflicts, comments.report().nameConflicts, "both sides of the collision see the same record");
	disposeApp();
	disposeComments();
});

test("the owner that keeps the plain name still sees the collision", () => {
	section("app", "worktrees", "Worktrees");
	section("comments", "worktrees", "Worktrees");
	const conflict = {
		surface: "section.title",
		name: "Worktrees",
		keeper: "app",
		claimant: "comments",
		display: "Worktrees · comments",
	};
	assert.deepEqual(
		reportOf("app").nameConflicts,
		[conflict],
		"the keeper is told that the name he renders plain is now shared",
	);
	assert.deepEqual(reportOf("comments").nameConflicts, [conflict], "and the claimant is told the same thing");
	assert.deepEqual(
		entriesOf("sections").map((entry) => entry.owner),
		["app", "comments"],
		"the record names the other owner without copying his entry into the keeper's report",
	);
});

test("the same owner re-claiming his own name gets no suffix", () => {
	section("app", "worktrees", "Worktrees");
	section("app", "worktrees-index", "Worktrees");
	assert.deepEqual(
		resolveNames("section.title"),
		[{ name: "Worktrees", owner: "app", display: "Worktrees" }],
		"one owner is one claim, however many entries claim it",
	);
	assert.deepEqual(reportOf("app").nameConflicts, []);
});

test("name resolution is order independent, so a reload cannot flip the suffix", () => {
	section("comments", "worktrees", "Worktrees");
	section("app", "worktrees", "Worktrees");
	const lateFirst = { names: resolveNames("section.title"), comments: reportOf("comments").nameConflicts };
	assert.deepEqual(
		lateFirst.names.map((entry) => [entry.owner, entry.display]),
		[
			["app", "Worktrees"],
			["comments", "Worktrees · comments"],
		],
		"the first owner to claim does not keep the plain name",
	);
	assert.deepEqual(
		lateFirst.comments.map((conflict) => conflict.display),
		["Worktrees · comments"],
		"the conflict is derived from the claim set, not from the claim order",
	);

	reset();
	section("app", "worktrees", "Worktrees");
	section("comments", "worktrees", "Worktrees");
	assert.deepEqual(resolveNames("section.title"), lateFirst.names, "the same claims resolve identically in either order");
	assert.deepEqual(reportOf("comments").nameConflicts, lateFirst.comments);
});

test("the disposer frees the id and the name, and a double dispose is a no-op", () => {
	const disposeApp = section("app", "worktrees", "Worktrees");
	section("comments", "worktrees", "Worktrees");
	assert.equal(displayName("section.title", "comments", "Worktrees"), "Worktrees · comments");

	disposeApp();
	assert.deepEqual(entriesOf("sections").map((entry) => entry.owner), ["comments"], "the disposed entry is gone");
	assert.equal(displayName("section.title", "app", "Worktrees"), undefined, "the disposed claim is released");
	assert.equal(displayName("section.title", "comments", "Worktrees"), "Worktrees", "the freed name falls back to plain");
	assert.deepEqual(reportOf("comments").nameConflicts, [], "a released claim leaves no conflict");

	disposeApp();
	assert.deepEqual(entriesOf("sections").map((entry) => entry.owner), ["comments"], "a double dispose changes nothing");
	assert.equal(displayName("section.title", "comments", "Worktrees"), "Worktrees");
});

test("claimName and release are the claim primitives the registry composes", () => {
	assert.equal(displayName("row.label", "app", "Run"), undefined, "an unclaimed name has no display");
	const dispose = claimName("row.label", "app", "Run");
	assert.equal(displayName("row.label", "app", "Run"), "Run");
	assert.equal(disambiguate("Run", "comments"), "Run · comments");

	dispose();
	release("app", "row.label", "Run");
	assert.equal(displayName("row.label", "app", "Run"), undefined, "a second release is a no-op");
});

test("a name that cannot be read is refused with its reason and stores nothing", () => {
	const shell = createShellApi({ owner: "app", contract: CONTRACT_VERSION });
	const refused = section("app", "blank", "");
	assert.equal(typeof refused, "function", "a refused registration still returns a disposer");
	refused();

	assert.deepEqual(entriesOf("sections"), [], "a refused name stores no entry");
	assert.equal(displayName("section.title", "app", ""), undefined, "and claims no name");
	assert.deepEqual(
		shell.report().refused.map((entry) => [entry.code, entry.key]),
		[["invalid-name", "blank"]],
	);
});
