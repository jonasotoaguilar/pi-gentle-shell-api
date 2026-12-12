import assert from "node:assert/strict";
import test from "node:test";
import { PLUGINS_SCHEMA, parsePluginOrderFile, parsePluginOrderText } from "../src/order.ts";

// The declared order is the whole point of `plugins.json`: the file names
// owners, never ids. The package ships only the pure parser, so these tests hand
// it text a host already read itself: a malformed file means insertion order,
// never an exception and never a rewrite.

test("the parser owns the schema", () => {
	assert.equal(PLUGINS_SCHEMA, "gentle-pi.plugins/v1");
});

test("a valid plugins.json supplies the owner order in the sequence it names and reports no reason", () => {
	const raw = `${JSON.stringify({ schema: PLUGINS_SCHEMA, order: ["beta", "acme"] })}\n`;
	assert.deepEqual(parsePluginOrderFile(raw), ["beta", "acme"]);
	assert.deepEqual(parsePluginOrderText(raw), { order: ["beta", "acme"], reason: "none" });
});

test("a plugins.json that is not JSON reports not-json", () => {
	for (const raw of ["", "{", `{"schema":`]) {
		assert.equal(parsePluginOrderFile(raw), undefined, raw);
		assert.deepEqual(parsePluginOrderText(raw), { order: undefined, reason: "not-json" }, raw);
	}
});

test("a plugins.json with another schema reports wrong-schema", () => {
	for (const raw of [`{"schema":"other/v1","order":["acme"]}`, `{"schema":"gentle-pi.plugins/v2","order":["acme"]}`]) {
		assert.equal(parsePluginOrderFile(raw), undefined, raw);
		assert.deepEqual(parsePluginOrderText(raw), { order: undefined, reason: "wrong-schema" }, raw);
	}
});

test("a plugins.json whose shape is not { schema, order } with owner names reports wrong-shape", () => {
	const wrongShape = [
		"[]",
		"null",
		`{"schema":"${PLUGINS_SCHEMA}"}`,
		`{"order":["acme"]}`,
		`{"schema":"${PLUGINS_SCHEMA}","order":"acme"}`,
		`{"schema":"${PLUGINS_SCHEMA}","order":["acme",7]}`,
		`{"schema":"${PLUGINS_SCHEMA}","order":["acme",""]}`,
		`{"schema":"${PLUGINS_SCHEMA}","order":["acme"],"extra":1}`,
	];
	for (const raw of wrongShape) {
		assert.equal(parsePluginOrderFile(raw), undefined, raw);
		assert.deepEqual(parsePluginOrderText(raw), { order: undefined, reason: "wrong-shape" }, raw);
	}
});
