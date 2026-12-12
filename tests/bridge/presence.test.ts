// Runtime presence of the host this bridge feeds (Gentle Shell).
//
// Ported from `odd-worktree/tests/shell-api/presence.test.ts` (12e9b9a). The predicate, the
// process-global record and the warning budget are ported with their assertions; the half that
// drives the real session entry (arming, resolvers, widgets, footer lines) needs `extension.ts`,
// which is T24a, and is listed verbatim in the T14 report.

import assert from "node:assert/strict";
import test from "node:test";

import {
	GENTLE_SHELL_COMMAND,
	checkGentleShell,
	gentleShellPresence,
	getGentleShellPresence,
	hasGentleShell,
	missingGentleShellWarning,
	resetPresenceForTests,
	warnMissingGentleShell,
} from "../../src/bridge/presence.ts";

test.beforeEach(() => {
	resetPresenceForTests();
});

// ---------------------------------------------------------------------------------------------
// The predicate
// ---------------------------------------------------------------------------------------------

test("the predicate is true only for a command list that names gentle:customize", () => {
	assert.equal(GENTLE_SHELL_COMMAND, "gentle:customize");
	assert.equal(hasGentleShell({ getCommands: () => [{ name: GENTLE_SHELL_COMMAND }] }), true);
	assert.equal(
		hasGentleShell({ getCommands: () => [{ name: "other:command" }, { name: GENTLE_SHELL_COMMAND }] }),
		true,
		"the list is searched, not required to be a single entry",
	);

	for (const [what, host] of [
		["no getCommands", {}],
		["an undefined host", undefined],
		["a null host", null],
		["a non-object host", "gentle-shell"],
		["a non-function getCommands", { getCommands: "gentle:customize" }],
		[
			"a throwing getCommands",
			{
				getCommands: () => {
					throw new Error("host exploded");
				},
			},
		],
		["a non-array command list", { getCommands: () => "gentle:customize" }],
		["an entry without a name", { getCommands: () => [{ label: GENTLE_SHELL_COMMAND }] }],
		["a non-object entry", { getCommands: () => ["gentle:customize"] }],
		["a non-string name", { getCommands: () => [{ name: 42 }] }],
		["a near-miss name", { getCommands: () => [{ name: "gentle:customize " }] }],
		["an empty list", { getCommands: () => [] }],
	] as const) {
		assert.equal(hasGentleShell(host), false, `${what} means missing`);
	}
});

test("the verdict carries the reason only when the host is missing", () => {
	assert.deepEqual(gentleShellPresence({ getCommands: () => [{ name: GENTLE_SHELL_COMMAND }] }), { present: true });
	assert.deepEqual(gentleShellPresence(undefined), {
		present: false,
		reason: "the host has no getCommands()",
	});
	assert.deepEqual(gentleShellPresence({ getCommands: () => "nope" }), {
		present: false,
		reason: "getCommands() returned no command list",
	});
	assert.deepEqual(
		gentleShellPresence({
			getCommands: () => {
				throw new Error("host exploded");
			},
		}),
		{ present: false, reason: "getCommands() threw: host exploded" },
	);
	assert.deepEqual(gentleShellPresence({ getCommands: () => [{ name: "other:command" }] }), {
		present: false,
		reason: "getCommands() lists no gentle:customize",
	});
});

test("a throwing getCommands accessor is missing, never a crash", () => {
	const host = {
		get getCommands(): () => unknown {
			throw new Error("accessor exploded");
		},
	};
	assert.deepEqual(gentleShellPresence(host), {
		present: false,
		reason: "getCommands() threw: accessor exploded",
	});
});

// ---------------------------------------------------------------------------------------------
// The warning budget: one per absence, re-armed by a present check
// ---------------------------------------------------------------------------------------------

test("one check per absence: warnNow is true exactly once", () => {
	const present = { getCommands: () => [{ name: GENTLE_SHELL_COMMAND }] };

	assert.deepEqual(checkGentleShell(present), { present: true, warnNow: false });
	assert.deepEqual(checkGentleShell(undefined), {
		present: false,
		reason: "the host has no getCommands()",
		warnNow: true,
	});
	assert.equal(checkGentleShell(undefined).warnNow, false, "the same absence does not warn again");
	assert.equal(checkGentleShell({ getCommands: () => [] }).warnNow, false, "nor does a second shape of it");

	assert.deepEqual(checkGentleShell(present), { present: true, warnNow: false }, "the host is back");
	assert.equal(checkGentleShell(undefined).warnNow, true, "a NEW absence owes its own warning");
});

// ---------------------------------------------------------------------------------------------
// The process-global record
// ---------------------------------------------------------------------------------------------

test("no check has run, so the record answers nothing", () => {
	assert.equal(getGentleShellPresence(), undefined);
});

test("the record keeps the last verdict, and reset forgets it", () => {
	checkGentleShell({ getCommands: () => [{ name: "other:command" }] });
	assert.deepEqual(getGentleShellPresence(), {
		present: false,
		reason: "getCommands() lists no gentle:customize",
	});

	checkGentleShell({ getCommands: () => [{ name: GENTLE_SHELL_COMMAND }] });
	assert.deepEqual(getGentleShellPresence(), { present: true });

	resetPresenceForTests();
	assert.equal(getGentleShellPresence(), undefined);
});

// ---------------------------------------------------------------------------------------------
// The one warning, delivered through ctx.ui.notify
// ---------------------------------------------------------------------------------------------

test("the warning names the missing host and the surfaces that stay off", () => {
	const message = missingGentleShellWarning("the host has no getCommands()");
	assert.match(message, /Gentle Shell is missing/u);
	assert.match(message, /the host has no getCommands\(\)/u);
	assert.match(message, /sections|rows|designs/u);
});

test("warnMissingGentleShell delivers once through notify and survives a hostile UI", () => {
	const calls: Array<[string, string | undefined]> = [];
	const delivered = warnMissingGentleShell(
		{ notify: (message: string, level?: string) => calls.push([message, level]) },
		"the host has no getCommands()",
	);
	assert.equal(delivered, true);
	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0]?.[1], "warning", "a problem report, never info");

	assert.equal(warnMissingGentleShell(undefined, "x"), false, "no UI hands it nowhere");
	assert.equal(warnMissingGentleShell({}, "x"), false, "a UI without notify cannot show it");
	assert.equal(
		warnMissingGentleShell(
			{
				notify: () => {
					throw new Error("ui bug");
				},
			},
			"x",
		),
		false,
		"a throwing notify is reported, never thrown into the session handler",
	);
});
