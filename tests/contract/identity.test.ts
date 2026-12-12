// T1 / S3, S4: identity is declared by the plugin, and every key is `(owner, id)`.
//
// The registry lives on the versioned `Symbol.for` slot, so the second module
// evaluation a plugin bundle can produce meets the first one there. These tests
// read the state through the contract entry (the way the other suites import
// `src/*.ts`) and reset the slot before each case, so one case never leaks into
// the next.

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
	CONTRACT_VERSION,
	SHELL_API,
	checkOwner,
	createShellApi,
	entriesOf,
	reportOf,
	setEntry,
} from "../../src/contract/index.ts";
import * as contractEntry from "../../src/contract/index.ts";

type SymbolHolder = { [key: symbol]: unknown };

function reset(): void {
	delete (globalThis as unknown as SymbolHolder)[SHELL_API];
}

beforeEach(() => {
	reset();
});

const REFUSED_OWNERS: ReadonlyArray<readonly [string, string]> = [
	["", "owner-empty"],
	["x".repeat(65), "owner-too-long"],
	["Acme", "owner-characters"],
	["acme shell", "owner-characters"],
	["acme.shell!", "owner-characters"],
	[".acme", "owner-separator-edge"],
	["acme.", "owner-separator-edge"],
	["-.acme", "owner-separator-edge"],
	["acme..shell", "owner-traversal"],
	["acme/shell", "owner-path-separator"],
	["acme\\shell", "owner-path-separator"],
	["acme/nested/owner", "owner-path-separator"],
];

test("createShellApi refuses every owner that breaks a rule and names the rule", () => {
	for (const [owner, code] of REFUSED_OWNERS) {
		const label = JSON.stringify(owner);
		assert.equal(checkOwner(owner)?.code, code, `checkOwner reports ${code} for ${label}`);
		assert.throws(() => createShellApi({ owner, contract: CONTRACT_VERSION }), new RegExp(code), `${label} must be refused as ${code}`);
	}
});

test("createShellApi accepts an owner that keeps every rule", () => {
	for (const owner of ["a", "pi-odd-workspace", "acme.shell_api-2", "o".repeat(64)]) {
		assert.equal(checkOwner(owner), undefined, `${owner} is a valid owner`);
		assert.doesNotThrow(() => createShellApi({ owner, contract: CONTRACT_VERSION }), `${owner} must be accepted`);
	}
});

test("createShellApi refuses a contract this package does not implement", () => {
	assert.throws(() => createShellApi({ owner: "acme", contract: 1 }), /contract-mismatch/);
	assert.throws(() => createShellApi({ owner: "acme", contract: 3 }), /contract-mismatch/);
});

test("the handle is frozen, names its owner and declares the contract it implements", () => {
	const shell = createShellApi({ owner: "acme", contract: CONTRACT_VERSION });
	assert.equal(shell.owner, "acme");
	assert.equal(shell.contract, CONTRACT_VERSION);
	assert.equal(shell.contract, 2);
	assert.ok(Object.isFrozen(shell), "a plugin cannot rewrite its own handle");
	assert.equal(Reflect.set(shell, "owner", "other"), false, "a frozen handle rejects a write");
	assert.equal(shell.owner, "acme");
});

test("two handles for one owner share the one registry on the symbol slot", () => {
	const holder = globalThis as unknown as SymbolHolder;
	const first = createShellApi({ owner: "acme", contract: CONTRACT_VERSION });
	assert.equal(holder[SHELL_API], undefined, "creating a handle writes no state");
	const second = createShellApi({ owner: "acme", contract: CONTRACT_VERSION });
	assert.deepEqual(first.report(), { owner: "acme", accepted: {}, replaced: [], refused: [], nameConflicts: [] });

	setEntry("rows", "acme", "one", { label: "One" });
	assert.notEqual(holder[SHELL_API], undefined, "a registration lives on the one symbol slot");
	assert.equal(first.report().accepted["rows"], 1, "the first handle reads the registration");
	assert.equal(second.report().accepted["rows"], 1, "the second handle reads the same registry");
	assert.deepEqual(entriesOf("rows").map((entry) => entry.id), ["one"]);
});

test("two owners with the same id do not collide", () => {
	setEntry("rows", "acme", "shared", { label: "acme" });
	setEntry("rows", "beta", "shared", { label: "beta" });
	const entries = entriesOf("rows");
	assert.deepEqual(
		entries.map((entry) => [entry.owner, entry.id]),
		[
			["acme", "shared"],
			["beta", "shared"],
		],
		"both entries survive, each under its own owner",
	);
	assert.deepEqual(
		entries.map((entry) => entry.value),
		[{ label: "acme" }, { label: "beta" }],
		"neither owner's value replaced the other's",
	);
	assert.deepEqual(reportOf("acme").replaced, [], "another owner's id is not a replacement");
	assert.deepEqual(reportOf("beta").replaced, []);
	assert.equal(reportOf("acme").accepted["rows"], 1);
	assert.equal(reportOf("beta").accepted["rows"], 1);
});

test("the same owner repeating an id replaces in place, keeps its position and is reported", () => {
	setEntry("rows", "acme", "x", { label: "x1" });
	const disposeReplaced = setEntry("rows", "acme", "y", { label: "y1" });
	setEntry("rows", "acme", "z", { label: "z1" });
	setEntry("rows", "acme", "y", { label: "y2" });

	assert.deepEqual(entriesOf("rows").map((entry) => entry.id), ["x", "y", "z"], "the replacement keeps y's position");
	assert.deepEqual(
		entriesOf("rows").map((entry) => entry.value),
		[{ label: "x1" }, { label: "y2" }, { label: "z1" }],
		"the later registration is the stored value",
	);
	const report = reportOf("acme");
	assert.equal(report.accepted["rows"], 4, "every accepted registration is counted");
	assert.deepEqual(report.replaced, [{ surface: "rows", key: "y" }], "the replacement is reported once");

	disposeReplaced();
	assert.deepEqual(entriesOf("rows").map((entry) => entry.id), ["x", "y", "z"], "a disposer for a replaced entry removes nothing");
});

test("a disposer removes exactly its own entry and a double dispose is a no-op", () => {
	const dispose = setEntry("rows", "acme", "one", { label: "One" });
	setEntry("rows", "acme", "two", { label: "Two" });
	assert.deepEqual(entriesOf("rows").map((entry) => entry.id), ["one", "two"]);

	dispose();
	assert.deepEqual(entriesOf("rows").map((entry) => entry.id), ["two"], "only the disposed entry is gone");
	dispose();
	assert.deepEqual(entriesOf("rows").map((entry) => entry.id), ["two"], "a double dispose changes nothing");
});

test("an invalid owner is refused with its reason and leaves another owner untouched", () => {
	setEntry("sections", "acme", "agents", { title: "Agents" });
	const refused = setEntry("sections", "Bad/Owner", "agents", { title: "Agents" });
	assert.equal(typeof refused, "function", "a refused registration still returns a disposer");
	refused();
	refused();

	assert.deepEqual(
		entriesOf("sections").map((entry) => [entry.owner, entry.id]),
		[["acme", "agents"]],
		"the invalid owner stored nothing",
	);
	const refusedReport = reportOf("Bad/Owner");
	assert.deepEqual(
		refusedReport.refused.map((entry) => [entry.code, entry.surface, entry.key]),
		[["invalid-owner", "sections", "agents"]],
		"the refusal is recorded once, under the owner string it was asked for",
	);
	assert.match(refusedReport.refused[0]?.detail ?? "", /path separator/, "the reason names the rule that failed");
	assert.deepEqual(refusedReport.accepted, {}, "a refused registration accepts nothing");

	const acceptedReport = reportOf("acme");
	assert.deepEqual(acceptedReport.refused, [], "another owner's report carries no refusal");
	assert.equal(acceptedReport.accepted["sections"], 1);
});

test("report() is an immutable snapshot that holds only its owner's entries", () => {
	setEntry("rows", "acme", "one", { label: "One" });
	setEntry("rows", "beta", "two", { label: "Two" });
	const snapshot = reportOf("acme");
	assert.ok(Object.isFrozen(snapshot), "the report cannot be edited by its reader");
	assert.ok(Object.isFrozen(snapshot.accepted));
	assert.ok(Object.isFrozen(snapshot.replaced));
	assert.ok(Object.isFrozen(snapshot.refused));
	assert.ok(Object.isFrozen(snapshot.nameConflicts));
	assert.equal(Reflect.set(snapshot.accepted, "rows", 9), false, "the accepted counts are frozen");
	assert.equal(snapshot.accepted["rows"], 1);
	assert.deepEqual(snapshot.replaced, [], "beta's registration is not acme's replacement");
	assert.equal(snapshot.refused.length, 0);

	setEntry("rows", "acme", "three", { label: "Three" });
	assert.equal(snapshot.accepted["rows"], 1, "an earlier snapshot is not a live view");
	assert.equal(reportOf("acme").accepted["rows"], 2);
});

test("a second module evaluation shares the one registry on the symbol", async () => {
	const holder = globalThis as unknown as SymbolHolder;
	setEntry("rows", "acme", "one", { label: "One" });

	const entrySpecifier = "../../src/contract/index.ts?second-copy";
	const secondEntry = (await import(entrySpecifier)) as typeof contractEntry;
	assert.notEqual(secondEntry, contractEntry, "the query suffix evaluates a fresh module namespace");
	const handle = secondEntry.createShellApi({ owner: "acme", contract: secondEntry.CONTRACT_VERSION });
	assert.deepEqual(handle.report(), reportOf("acme"), "the second evaluation reports the same owner state");
	secondEntry.setEntry("rows", "acme", "two", { label: "Two" });
	assert.deepEqual(entriesOf("rows").map((entry) => entry.id), ["one", "two"], "both evaluations write one registry");

	// A fresh module instance of each module that owns functions: they can only
	// see the first instance through the process-wide slot, never through a shared
	// import, so a module-scope registry would show up here as a second, empty one.
	const shellSpecifier = "../../src/contract/shell.ts?second-copy";
	const freshShell = (await import(shellSpecifier)) as typeof import("../../src/contract/shell.ts");
	assert.notEqual(freshShell.createShellApi, createShellApi, "the shell module is a fresh instance too");
	assert.deepEqual(freshShell.reportOf("acme"), reportOf("acme"), "a fresh shell module reads the same registry");

	const registrySpecifier = "../../src/contract/registry.ts?second-copy";
	const fresh = (await import(registrySpecifier)) as typeof import("../../src/contract/registry.ts");
	assert.notEqual(fresh.entriesOf, entriesOf, "the registry module is a fresh instance too");
	assert.deepEqual(fresh.entriesOf("rows").map((entry) => entry.id), ["one", "two"], "a fresh registry instance sees the same entries");
	assert.notEqual(holder[SHELL_API], undefined);

	delete holder[SHELL_API];
	assert.deepEqual(entriesOf("rows"), [], "no entry survives on module scope");
	assert.deepEqual(fresh.entriesOf("rows"), []);
});
