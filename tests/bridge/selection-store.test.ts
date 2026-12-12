// The bridge's ONE selection document (S3, S5): the contract exposes a single
// `setSelectionStore(reader)` seam, so the bridge must not install a competing reader per design
// surface. This suite pins the property that made the previous shape a bug: a card style and a tool
// design written in the same session must both survive, and one reader must answer both.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { getCardStyleSelection, setCardStyleSelection } from "../../src/bridge/card-style-rows.ts";
import {
	SINGLE_VALUE_KEY,
	getToolDesignSelection,
	installToolDesignSelectionStore,
	readStoredSelection,
	setToolDesignSelection,
} from "../../src/bridge/tool-design-wiring.ts";

let configHome: string;
let previousConfigHome: string | undefined;

test.before(() => {
	configHome = mkdtempSync(join(tmpdir(), "gsb-selection-store-"));
	previousConfigHome = process.env.GENTLE_PI_CONFIG_HOME;
	process.env.GENTLE_PI_CONFIG_HOME = configHome;
});

test.after(() => {
	if (previousConfigHome === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
	else process.env.GENTLE_PI_CONFIG_HOME = previousConfigHome;
	rmSync(configHome, { recursive: true, force: true });
});

test("a card style and a tool design live in one document and neither erases the other", () => {
	setCardStyleSelection("neon");
	setToolDesignSelection("bash", "acme.quiet");

	assert.equal(getCardStyleSelection(), "neon");
	assert.equal(getToolDesignSelection("bash"), "acme.quiet");

	// The order must not matter either: writing the style again keeps the tool line.
	setCardStyleSelection("float");
	assert.equal(getToolDesignSelection("bash"), "acme.quiet");
	assert.equal(getCardStyleSelection(), "float");
});

test("the card-style space answers the key the contract asks with", () => {
	setCardStyleSelection("neon");

	assert.equal(readStoredSelection("card-style", "style"), "neon");
	assert.equal(readStoredSelection("card-style", SINGLE_VALUE_KEY), "neon");
	// It does not claim a space it does not hold.
	assert.equal(readStoredSelection("tool", "style"), undefined);
});

test("installing the reader twice keeps one document readable for every space", () => {
	installToolDesignSelectionStore();
	installToolDesignSelectionStore();

	setCardStyleSelection("neon");
	setToolDesignSelection("bash", "acme.quiet");

	assert.equal(readStoredSelection("card-style", "style"), "neon");
	assert.equal(readStoredSelection("tool", "bash"), "acme.quiet");
	assert.equal(readStoredSelection("message", "assistant-answer"), undefined);
});
