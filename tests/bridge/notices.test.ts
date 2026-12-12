// The bridge's diagnostics channel: `ctx.ui.notify`, never stdout/stderr.
//
// Ported from `odd-worktree/tests/shell-api/notices.test.ts` (12e9b9a). The leaf half is ported
// verbatim in behaviour; the assertions that need the session entry (`session_start` flushing the
// buffer) or the old handshake (`api.ts`) are set aside for T24a and listed in the T14 report.

import assert from "node:assert/strict";
import test from "node:test";

import {
	MAX_NOTICES,
	flushNotices,
	recordNotice,
	resetNoticesForTests,
	snapshotNotices,
} from "../../src/bridge/notices.ts";

interface RecordingUi {
	notify: (message: string, level?: "info" | "warning" | "error") => void;
}

const recordingUi = (): { ui: RecordingUi; calls: Array<[string, string | undefined]> } => {
	const calls: Array<[string, string | undefined]> = [];
	return {
		ui: { notify: (message, level) => calls.push([message, level]) },
		calls,
	};
};

test.beforeEach(() => {
	resetNoticesForTests();
});

// ---------------------------------------------------------------------------------------------
// The bounded buffer
// ---------------------------------------------------------------------------------------------

test("a notice is buffered as pending, with its level", () => {
	recordNotice("the slot holds a foreign object", "warning");

	assert.deepEqual(snapshotNotices(), {
		entries: [{ message: "the slot holds a foreign object", level: "warning", emitted: false }],
		dropped: 0,
	});
});

test("the default level is warning: every notice here is a problem report", () => {
	recordNotice("no registerToolRenderer");

	assert.equal(snapshotNotices().entries[0]?.level, "warning");
});

test("an identical message is recorded once, not once per load", () => {
	recordNotice("same fact", "warning");
	recordNotice("same fact", "warning");
	recordNotice("same fact", "error");

	assert.deepEqual(
		snapshotNotices().entries.map((entry) => [entry.message, entry.level]),
		[
			["same fact", "warning"],
			["same fact", "error"],
		],
	);
});

test("the buffer is bounded and counts what it had to drop", () => {
	for (let index = 0; index < MAX_NOTICES + 3; index += 1) recordNotice(`notice ${index}`);

	const snapshot = snapshotNotices();
	assert.equal(snapshot.entries.length, MAX_NOTICES, "never unbounded");
	assert.equal(snapshot.dropped, 3, "and the loss is reported, not silent");
	assert.equal(snapshot.entries[0]?.message, "notice 3", "the newest messages survive");
	assert.equal(snapshot.entries.at(-1)?.message, `notice ${MAX_NOTICES + 2}`);
});

test("delivered entries are evicted before a pending one, and nothing is dropped", () => {
	for (let index = 0; index < MAX_NOTICES; index += 1) recordNotice(`delivered ${index}`);
	flushNotices(recordingUi().ui);
	recordNotice("still pending");
	recordNotice("later 1");
	recordNotice("later 2");

	const snapshot = snapshotNotices();
	assert.equal(snapshot.entries.length, MAX_NOTICES);
	assert.equal(snapshot.dropped, 0, "only already-delivered entries made room");
	assert.equal(
		snapshot.entries.some((entry) => entry.message === "still pending"),
		true,
		"a message the user never saw is never the first to go",
	);
	assert.equal(
		snapshot.entries.some((entry) => entry.message === "delivered 0"),
		false,
		"the oldest delivered notice made the room",
	);
});

// ---------------------------------------------------------------------------------------------
// The flush: once, through the UI, and only when a UI exists
// ---------------------------------------------------------------------------------------------

test("the first UI session delivers every pending notice exactly once", () => {
	const { ui, calls } = recordingUi();
	recordNotice("first", "warning");
	recordNotice("second", "error");

	assert.equal(flushNotices(ui), 2);
	assert.equal(flushNotices(ui), 0, "a second session_start never repeats a delivered message");
	assert.deepEqual(calls, [
		["first", "warning"],
		["second", "error"],
	]);
	assert.deepEqual(
		snapshotNotices().entries.map((entry) => entry.emitted),
		[true, true],
		"and they stay reported for the diagnostics record",
	);
});

test("a session without a UI flushes nothing and keeps the message pending", () => {
	recordNotice("waiting for a UI");

	assert.equal(flushNotices(undefined), 0);
	assert.equal(flushNotices({}), 0, "a context without notify cannot deliver anything");
	assert.deepEqual(
		snapshotNotices().entries.map((entry) => entry.emitted),
		[false],
		"nothing was marked delivered",
	);
});

test("a notify that throws leaves the message pending instead of losing it", () => {
	recordNotice("retry me");

	assert.doesNotThrow(() =>
		flushNotices({
			notify: () => {
				throw new Error("ui bug");
			},
		}),
	);
	assert.equal(snapshotNotices().entries[0]?.emitted, false);

	const { ui, calls } = recordingUi();
	assert.equal(flushNotices(ui), 1, "the next session delivers it");
	assert.deepEqual(calls, [["retry me", "warning"]]);
});

test("a snapshot is a copy: a reader cannot mutate the buffer", () => {
	recordNotice("one");
	const snapshot = snapshotNotices();
	const [entry] = snapshot.entries;
	assert.ok(entry !== undefined);
	entry.message = "rewritten";

	assert.equal(snapshotNotices().entries[0]?.message, "one");
});

test("the test-only reset forgets the buffer, so a later notice starts clean", () => {
	recordNotice("gone");
	resetNoticesForTests();

	assert.deepEqual(snapshotNotices(), { entries: [], dropped: 0 });
});
