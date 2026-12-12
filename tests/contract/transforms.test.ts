// T9 / S2, S5: one ordered pass over the conversation's lines, keyed by `(owner, id)`.
//
// A transform is a function called once per pass, never at registration, and the pass feeds each
// transform the previous transform's output. Three invariants are what these cases pin:
//
// - order is `(order, owner, id)`, so two owners with the same `order` always draw in the same
//   sequence no matter which one registered first; load order never decides;
// - the frame is the terminal's: every returned line is clipped to `ctx.width`, so no transform can
//   widen what the host measured;
// - a transform that throws or answers something a host cannot print is skipped for that pass only.
//   The pass continues from the previous output and the failure is reported once per
//   `(owner, id, cause)`, because a transform runs on every frame.

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
	CONTRACT_VERSION,
	SHELL_API,
	applyTransforms,
	createShellApi,
	entriesOf,
	registerTransform,
	reportOf,
	resolveNames,
} from "../../src/contract/index.ts";
import type { TransformContext, TransformInput, TransformRow } from "../../src/contract/index.ts";

type SymbolHolder = { [key: symbol]: unknown };

function reset(): void {
	delete (globalThis as unknown as SymbolHolder)[SHELL_API];
}

beforeEach(() => {
	reset();
});

const shellFor = (owner: string) => createShellApi({ owner, contract: CONTRACT_VERSION });

/** One transform declaration; a case says only what it needs to. */
function transform(id: string, call: (lines: readonly string[]) => readonly string[], extra: Partial<TransformInput> = {}): TransformInput {
	return { id, transform: (lines) => call(lines), ...extra };
}

/** A transform that tags every line with its owner, so the sequence of the pass is readable. */
function tagging(owner: string): (lines: readonly string[]) => readonly string[] {
	return (lines) => lines.map((line) => `${line}|${owner}`);
}

// ---------------------------------------------------------------------------------------------
// Order: (order, owner, id), never load order
// ---------------------------------------------------------------------------------------------

test("an equal order across two owners resolves by owner, in both registration orders", () => {
	shellFor("app").transforms.register(transform("z", tagging("app"), { order: 1 }));
	shellFor("beta").transforms.register(transform("a", tagging("beta"), { order: 1 }));
	const first = applyTransforms(["in"], { width: 80 });
	assert.deepEqual(first, ["in|app|beta"], "app sorts before beta, so it runs first");

	reset();
	// The same two registrations the other way round: evaluation order must change nothing.
	shellFor("beta").transforms.register(transform("a", tagging("beta"), { order: 1 }));
	shellFor("app").transforms.register(transform("z", tagging("app"), { order: 1 }));
	assert.deepEqual(applyTransforms(["in"], { width: 80 }), first, "the same pass in the other load order");
});

test("two owners may use one id: they are two transforms, ordered by owner", () => {
	shellFor("beta").transforms.register(transform("same", tagging("beta")));
	shellFor("app").transforms.register(transform("same", tagging("app")));
	assert.deepEqual(applyTransforms(["in"], { width: 80 }), ["in|app|beta"]);
	assert.deepEqual(
		entriesOf("transforms").map((entry) => [entry.owner, entry.id]),
		[["beta", "same"], ["app", "same"]],
		"one owner never replaces another owner's transform",
	);
});

test("a same-owner re-registration replaces in place and is reported, keeping its identity", () => {
	const shell = shellFor("app");
	shell.transforms.register(transform("x", () => ["first"], { order: 1 }));
	shell.transforms.register(transform("x", () => ["second"], { order: 1 }));

	assert.deepEqual(applyTransforms(["in"], { width: 80 }), ["second"], "only the live declaration runs");
	assert.deepEqual(
		entriesOf("transforms").map((entry) => [entry.owner, entry.id]),
		[["app", "x"]],
		"the registry key is the identity, so the replacement keeps the one slot",
	);
	assert.deepEqual(reportOf("app").replaced, [{ surface: "transforms", key: "x" }], "and the replacement is reported");
});

// ---------------------------------------------------------------------------------------------
// The pass: input in, output out, clipped to the terminal
// ---------------------------------------------------------------------------------------------

test("a transform is called once per pass, never at registration, and may return the input unchanged", () => {
	let calls = 0;
	const input = ["one", "two"];
	shellFor("app").transforms.register(
		transform("t", (lines) => {
			calls += 1;
			return lines;
		}),
	);
	assert.equal(calls, 0, "registration never calls the transform");
	const out = applyTransforms(input, { width: 80 });
	assert.equal(calls, 1, "one call per pass");
	assert.deepEqual(out, input, "returning the input unchanged is legal");
	assert.notEqual(out, input, "and the pass still answers its own array");
});

test("every returned line is clipped to the terminal width, so no transform can widen the frame", () => {
	shellFor("app").transforms.register(transform("wide", () => ["0123456789", "abc"], { order: 1 }));
	shellFor("beta").transforms.register(
		transform("suffix", (lines) => lines.map((line) => `${line}${"x".repeat(10)}`), { order: 2 }),
	);

	assert.deepEqual(
		applyTransforms(["seed"], { width: 4 }),
		["0123", "abcx"],
		"the long line and the suffix are cut at the terminal's columns before the next transform sees them",
	);
});

test("returning an empty array means no lines, not a skipped pass", () => {
	const seen: string[][] = [];
	shellFor("app").transforms.register(transform("clear", () => [], { order: 1 }));
	shellFor("app").transforms.register(
		transform(
			"after",
			(lines) => {
				seen.push([...lines]);
				return ["drawn"];
			},
			{ order: 2 },
		),
	);

	assert.deepEqual(applyTransforms(["in"], { width: 80 }), ["drawn"]);
	assert.deepEqual(seen, [[]], "the next transform was handed the empty frame");
	assert.deepEqual(applyTransforms([], { width: 80 }), ["drawn"], "and the empty frame is a frame, never a skip");
});

// ---------------------------------------------------------------------------------------------
// Failures: skipped for the pass, reported once
// ---------------------------------------------------------------------------------------------

test("a throwing transform is skipped and the next one still runs on the previous output", () => {
	const shell = shellFor("app");
	shell.transforms.register(
		transform(
			"boom",
			() => {
				throw new Error("transform exploded");
			},
			{ order: 1 },
		),
	);
	shell.transforms.register(transform("next", (lines) => lines.map((line) => `${line}+next`), { order: 2 }));

	assert.deepEqual(applyTransforms(["in"], { width: 80 }), ["in+next"]);
	assert.deepEqual(
		reportOf("app").refused.map((entry) => [entry.code, entry.key]),
		[["provider-threw", "boom"]],
	);
	assert.match(reportOf("app").refused[0]?.detail ?? "", /transform exploded/, "the cause is named");

	applyTransforms(["in"], { width: 80 });
	assert.equal(reportOf("app").refused.length, 1, "the same failure is reported once, not once per frame");
});

test("a transform answering a non-array or a non-string member is skipped and reported", () => {
	const shell = shellFor("app");
	shell.transforms.register(
		{ id: "not-array", order: 1, transform: () => "nope" as unknown as readonly string[] },
	);
	shell.transforms.register(
		{ id: "not-string", order: 2, transform: () => ["fine", 7] as unknown as readonly string[] },
	);
	shell.transforms.register(transform("after", (lines) => [...lines, "after"], { order: 3 }));

	assert.deepEqual(applyTransforms(["in"], { width: 80 }), ["in", "after"], "the previous output stays the frame");
	const refused = reportOf("app").refused;
	assert.deepEqual(
		refused.map((entry) => [entry.code, entry.key]),
		[
			["provider-threw", "not-array"],
			["provider-threw", "not-string"],
		],
	);
	assert.match(refused[0]?.detail ?? "", /array/, "the non-array is named");
	assert.match(refused[1]?.detail ?? "", /string/, "the member a host cannot print is named");
});

test("a registration without a callable transform is refused and stores nothing", () => {
	const dispose = registerTransform("app", { id: "t", transform: "nope" as unknown as TransformInput["transform"] });
	dispose();

	assert.deepEqual(entriesOf("transforms"), []);
	assert.deepEqual(
		reportOf("app").refused.map((entry) => [entry.code, entry.key]),
		[["invalid-provider", "t"]],
	);
});

// ---------------------------------------------------------------------------------------------
// Context: the terminal and the host children
// ---------------------------------------------------------------------------------------------

test("the rows context reaches the transform, and malformed rows are dropped whole", () => {
	const seen: TransformContext[] = [];
	// The transform under test records the context it was handed.
	shellFor("app").transforms.register({
		id: "ctx",
		transform: (_lines, context) => {
			seen.push(context);
			return [];
		},
	});

	const rows: readonly TransformRow[] = [{ index: 0, toolName: "bash" }, { index: 1 }];
	applyTransforms(["a", "b"], { width: 40, rows });
	assert.equal(seen[0]?.width, 40, "the measured width is handed through");
	assert.deepEqual(seen[0]?.rows, rows, "the row origins are handed through as the host described them");

	applyTransforms(["a"], { width: 40, rows: [{ index: 0, toolName: 7 }] as unknown as readonly TransformRow[] });
	assert.equal(seen[1]?.rows, undefined, "one unreadable member drops the whole map");

	applyTransforms(["a"], { width: 40, rows: "bash" as unknown as readonly TransformRow[] });
	assert.equal(seen[2]?.rows, undefined, "and a value that is not a list is dropped too");
});

// ---------------------------------------------------------------------------------------------
// Purity, disposal and the shared pipeline
// ---------------------------------------------------------------------------------------------

test("applyTransforms mutates neither the input array nor the registry and answers a frozen array", () => {
	shellFor("app").transforms.register(transform("t", (lines) => [...lines, "extra"]));
	const input = ["one"];
	const before = entriesOf("transforms").map((entry) => [entry.owner, entry.id]);

	const out = applyTransforms(input, { width: 80 });
	assert.deepEqual(input, ["one"], "the caller's array is untouched");
	assert.ok(Object.isFrozen(out), "the result is frozen");
	assert.deepEqual(out, ["one", "extra"]);
	assert.deepEqual(
		entriesOf("transforms").map((entry) => [entry.owner, entry.id]),
		before,
		"a pass registers nothing",
	);
	assert.ok(Object.isFrozen(applyTransforms([], { width: 80 })), "a pass with no transform answers a frozen array too");
});

test("a disposed transform no longer runs", () => {
	const shell = shellFor("app");
	const dispose = shell.transforms.register(transform("t", () => ["drawn"]));
	assert.deepEqual(applyTransforms([], { width: 80 }), ["drawn"]);
	dispose();
	assert.deepEqual(applyTransforms([], { width: 80 }), []);
});

test("two module evaluations share one pipeline", async () => {
	shellFor("app").transforms.register(transform("t", tagging("app")));

	const specifier = "../../src/contract/transforms.ts?second-copy";
	const fresh = (await import(specifier)) as typeof import("../../src/contract/transforms.ts");
	assert.notEqual(fresh.applyTransforms, applyTransforms, "the second evaluation is a fresh module instance");
	assert.deepEqual(fresh.applyTransforms(["in"], { width: 80 }), ["in|app"], "and it runs the same pipeline");
});

// ---------------------------------------------------------------------------------------------
// The visible name
// ---------------------------------------------------------------------------------------------

test("two owners with one transform name keep both, and the later one is disambiguated", () => {
	shellFor("app").transforms.register(transform("a", (lines) => lines, { name: "Cleanup" }));
	shellFor("beta").transforms.register(transform("b", (lines) => lines, { name: "Cleanup" }));

	assert.deepEqual(
		resolveNames("transform.name").map((entry) => [entry.owner, entry.display]),
		[
			["app", "Cleanup"],
			["beta", "Cleanup · beta"],
		],
	);
	assert.deepEqual(
		reportOf("beta").nameConflicts.map((conflict) => [conflict.surface, conflict.claimant, conflict.display]),
		[["transform.name", "beta", "Cleanup · beta"]],
		"both owners see the collision, not just the renamed one",
	);
});
