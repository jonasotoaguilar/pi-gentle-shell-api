import assert from "node:assert/strict";
import test from "node:test";
import { CONTRACT_VERSION } from "../src/index.ts";

test("the scaffold builds, runs and exposes the contract version", () => {
	assert.equal(CONTRACT_VERSION, 1);
});
