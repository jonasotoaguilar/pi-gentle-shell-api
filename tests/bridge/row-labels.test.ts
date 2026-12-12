// Row labels: a row is a LABEL, not an id.
//
// Ported from `odd-worktree/tests/shell-api/row-labels.test.ts` (12e9b9a). In v2 the SECTION label
// rule (derivation, disambiguation, the id never shown) lives in `src/contract/sections.ts`, so its
// assertions are kept as PRESERVE tests through the contract's render instead of a second copy of
// the implementation here. What the bridge still owns is the CARD STYLE label, which the contract
// does not derive; that half is ported as-is.

import assert from "node:assert/strict";
import test from "node:test";

import {
	CARD_STYLE_LABEL_FALLBACK,
	deriveRowLabel,
	cardStyleRowLabelText,
} from "../../src/bridge/row-labels.ts";
import { registerSection, renderSections } from "../../src/contract/sections.ts";

const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<string, unknown>;

test.beforeEach(() => {
	delete holder()[REGISTRY];
});

// ---------------------------------------------------------------------------------------------
// Derivation
// ---------------------------------------------------------------------------------------------

test("the derivation lowercases and joins words, and drops dots and punctuation", () => {
	assert.equal(deriveRowLabel("BASH CARD"), "bash card");
	assert.equal(deriveRowLabel("usageCost"), "usage cost");
	assert.equal(deriveRowLabel("bash-card.status"), "bash card status");
	assert.equal(deriveRowLabel("Loon's banner"), "loons banner", "a possessive loses its apostrophe");
	assert.equal(deriveRowLabel("XMLHttp"), "xml http", "an acronym is one word, then split");
	assert.equal(deriveRowLabel("···"), "", "text with no letters or digits derives nothing");
});

test("a card-style row reads its own rowLabel, else its label made readable", () => {
	assert.equal(cardStyleRowLabelText({ label: "Cute Card" }), "cute card");
	assert.equal(cardStyleRowLabelText({ label: "Cute Card", rowLabel: "Plain card" }), "Plain card");
	assert.equal(cardStyleRowLabelText({ label: "···" }), CARD_STYLE_LABEL_FALLBACK);
	assert.equal(CARD_STYLE_LABEL_FALLBACK, "card style");
});

test("a derived card-style label is clamped to the row-name word limit", () => {
	assert.equal(cardStyleRowLabelText({ label: "a very long style label with many words" }), "a very long");
});

// ---------------------------------------------------------------------------------------------
// PRESERVE: the section label rule moved to the contract, and still reads the same
// ---------------------------------------------------------------------------------------------

const lines = (): readonly string[] => ["body"];

const rendered = (): readonly { title: string; rowLabel: string }[] =>
	renderSections({ theme: "dark", width: 80 }).map((section) => ({
		title: section.title,
		rowLabel: section.rowLabel,
	}));

test("PRESERVE: a section's toggle reads its title as a label: no prefix, no id", () => {
	registerSection("acme", { id: "bash-card.status", title: "BASH CARD", lines });

	assert.deepEqual(rendered(), [{ title: "BASH CARD", rowLabel: "bash card" }]);
	assert.equal(
		rendered().some((section) => section.rowLabel.includes("bash-card.status")),
		false,
		"the id never reaches a label",
	);
});

test("PRESERVE: an explicit rowLabel wins over the derived label", () => {
	registerSection("acme", { id: "acme.music", title: "MUSIC", rowLabel: "Music now playing", lines });

	assert.equal(rendered()[0]?.rowLabel, "Music now playing");
});

test("PRESERVE: two sections with equal labels are disambiguated by an ordinal, never by id", () => {
	registerSection("acme", { id: "acme.one", title: "MUSIC", lines });
	registerSection("acme", { id: "acme.two", title: "MUSIC", lines });

	assert.deepEqual(
		rendered().map((section) => section.rowLabel),
		["music", "music 2"],
	);
	assert.equal(
		rendered().some((section) => section.rowLabel.includes("acme.")),
		false,
		"a readable suffix, never the raw id",
	);
});
