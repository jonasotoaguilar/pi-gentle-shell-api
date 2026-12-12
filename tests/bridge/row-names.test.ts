// The row-name shape: one rule, one vocabulary, enforced instead of trusted.
//
// Ported from `odd-worktree/tests/shell-api/row-names.test.ts` (12e9b9a). The rule, the reserved
// page and the rejection record are ported with their assertions. The oracle assertions that need a
// backend (the capture menu, the provider build record, the section/card-style/tool-design rows) are
// listed in the T14 report with the unit that owns them; the preview rule is the CONTRACT's now
// (`buildRows` refuses a row without one), so it is not re-implemented here.

import assert from "node:assert/strict";
import test from "node:test";

import {
	MAX_ROW_NAME_WORDS,
	RESERVED_CATEGORIES,
	RESERVED_CATEGORY_RULE,
	ROW_NAME_MARKS,
	clearRowNameRejections,
	getRowNameRejections,
	recordRowNameRejection,
	rejectReservedCategory,
	rejectRowName,
	reservedCategory,
	resetRowNameRejectionsForTests,
	rowNameProblem,
} from "../../src/bridge/row-names.ts";
import { cardStyleRowLabelText, deriveRowLabel } from "../../src/bridge/row-labels.ts";

const MARK_RULE = "a row name is one to three plain words with no arrow, colon, dot, pipe, slash or bracket";
const WORD_RULE = "a row name is one to three plain words";

test.beforeEach(() => {
	resetRowNameRejectionsForTests();
});

// ---------------------------------------------------------------------------------------------
// The rule: each mark, and the word limit
// ---------------------------------------------------------------------------------------------

test("every structural mark is rejected, named in the reason with the rule it broke", () => {
	const expected = new Map<string, string>();
	for (const mark of ["→", "←", "↑", "↓", ":", ".", "|", "/", "\\", "[", "]", "(", ")", "{", "}"]) {
		expected.set(mark, `it contains ${JSON.stringify(mark)}; ${MARK_RULE}`);
	}

	for (const [mark, reason] of expected) {
		assert.ok(ROW_NAME_MARKS.includes(mark), `${mark} is part of the documented mark list`);
		assert.deepEqual(rowNameProblem(`Bash ${mark} rendering`), { rule: "mark", reason });
	}

	assert.deepEqual(rowNameProblem("Bash card → Bash rendering"), {
		rule: "mark",
		reason: `it contains "→"; ${MARK_RULE}`,
	});
});

test("a name is one to three plain words, and the limit is exact", () => {
	assert.equal(rowNameProblem("Bash rendering"), undefined);
	assert.equal(rowNameProblem("Bash"), undefined, "one word is a row name");
	assert.equal(rowNameProblem("Bash card rendering"), undefined, "three words are the limit");
	assert.equal(rowNameProblem("  Bash   rendering  "), undefined, "runs of spaces are not words");

	assert.deepEqual(rowNameProblem("Bash card rendering extra"), {
		rule: "words",
		reason: `it has 4 words; ${WORD_RULE}`,
	});
	assert.deepEqual(rowNameProblem(""), { rule: "words", reason: `it has 0 words; ${WORD_RULE}` });
	assert.deepEqual(rowNameProblem("   "), { rule: "words", reason: `it has 0 words; ${WORD_RULE}` });
	assert.equal(MAX_ROW_NAME_WORDS, 3, "the documented limit");
});

// ---------------------------------------------------------------------------------------------
// The one reserved page
// ---------------------------------------------------------------------------------------------

test("the reserved page is matched trimmed and case-insensitively, and a near miss is ordinary", () => {
	assert.deepEqual(RESERVED_CATEGORIES, ["Keymaps"]);
	assert.equal(reservedCategory("Keymaps"), "Keymaps");
	assert.equal(reservedCategory(" keymaps "), "Keymaps", "the same page, however typed");
	assert.equal(reservedCategory("KEYMAPS"), "Keymaps");
	assert.equal(reservedCategory("Keymap"), undefined, "a near miss is a page of its own");
	assert.equal(reservedCategory("Key maps"), undefined);
	assert.equal(reservedCategory(42), undefined, "not a string is not the reserved page");
});

test("a row asking for the reserved page is dropped and reported verbatim", () => {
	assert.equal(rejectReservedCategory("acme.rows", "Layout"), false, "an ordinary page records nothing");
	assert.deepEqual(getRowNameRejections(), []);

	assert.equal(rejectReservedCategory("acme.rows", "keymaps"), true);
	assert.deepEqual(getRowNameRejections(), [
		{
			surface: "rows",
			id: "acme.rows",
			field: "category",
			value: "keymaps",
			rule: "reserved category",
			reason: `it is the reserved category "Keymaps", which ${RESERVED_CATEGORY_RULE}`,
		},
	]);
});

// ---------------------------------------------------------------------------------------------
// The record: replace in place, clear by registration, never a growing history
// ---------------------------------------------------------------------------------------------

test("an identical rejection replaces itself instead of piling up", () => {
	const rejection = {
		surface: "rows" as const,
		id: "acme.rows",
		field: "row label" as const,
		value: "Loon: banner",
		rule: "mark" as const,
		reason: "first",
	};
	recordRowNameRejection(rejection);
	recordRowNameRejection({ ...rejection, reason: "second" });

	assert.equal(getRowNameRejections().length, 1);
	assert.equal(getRowNameRejections()[0]?.reason, "second", "the latest evidence wins");
});

test("two different offending strings from one registration are two records", () => {
	recordRowNameRejection({
		surface: "rows",
		id: "acme.one",
		field: "row label",
		value: "a.b",
		rule: "mark",
		reason: "x",
	});
	recordRowNameRejection({
		surface: "rows",
		id: "acme.one",
		field: "row label",
		value: "c:d",
		rule: "mark",
		reason: "y",
	});

	assert.equal(getRowNameRejections().length, 2, "each is a name the author has to fix");
});

test("clearing one registration forgets only that registration's records", () => {
	rejectRowName("rows", "acme.one", "row label", "a.b");
	rejectRowName("rows", "acme.two", "row label", "c:d");

	clearRowNameRejections("rows", "acme.one");

	assert.deepEqual(
		getRowNameRejections().map((rejection) => rejection.id),
		["acme.two"],
	);
});

test("a conforming name records nothing, and rejectRowName answers false", () => {
	assert.equal(rejectRowName("rows", "acme.rows", "line name", "Bash rendering"), false);
	assert.deepEqual(getRowNameRejections(), []);

	assert.equal(rejectRowName("rows", "acme.rows", "line name", "Bash card: rendering"), true);
	assert.equal(getRowNameRejections()[0]?.rule, "mark");
});

test("a reader gets a copy of the record, so a report cannot edit the registry", () => {
	rejectRowName("rows", "acme.rows", "row label", "a.b");
	const read = getRowNameRejections();
	if (read[0] !== undefined) read[0].value = "rewritten";
	assert.equal(getRowNameRejections()[0]?.value, "a.b");
});

// ---------------------------------------------------------------------------------------------
// Derivation can never produce a rejected value
// ---------------------------------------------------------------------------------------------

test("a derived row label always conforms: marks become word breaks, long titles are clamped", () => {
	const derived = [
		cardStyleRowLabelText({ label: "BASH CARD → STATUS" }),
		cardStyleRowLabelText({ label: "MUSIC PLAYER NOW PLAYING TODAY" }),
		cardStyleRowLabelText({ label: "Cute → card | frame" }),
		cardStyleRowLabelText({ label: "a very long style label with many words" }),
		cardStyleRowLabelText({ label: "···" }),
	];

	for (const name of derived) {
		assert.equal(rowNameProblem(name), undefined, `${JSON.stringify(name)} must conform`);
	}
	assert.deepEqual(derived, ["bash card status", "music player now", "cute card frame", "a very long", "card style"]);
	assert.equal(deriveRowLabel("BASH CARD → STATUS"), "bash card status", "derivation marks become word breaks");
});

test("PRESERVE: a conforming row name records nothing", () => {
	assert.equal(rejectRowName("rows", "acme.rows", "row label", "Loon banner source"), false);
	assert.deepEqual(getRowNameRejections(), [], "a conforming row is not reported");
});
