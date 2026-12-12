import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CONTRACT_VERSION, CONTRIBUTIONS, contribute } from "../src/index.ts";
import * as pluginEntry from "../src/index.ts";
import * as readerEntry from "../src/reader.ts";
import * as forwardEntry from "../src/forward.ts";
import { contributionSlot, readContributionReport, readContributions } from "../src/reader.ts";
import type { Contribution, PluginRow } from "../src/reader.ts";

const noop = (): void => {};

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
const INDEX = resolve(SRC, "index.ts");
const READER = resolve(SRC, "reader.ts");
const FORWARD = resolve(SRC, "forward.ts");

function reset(): void {
	delete (globalThis as unknown as { [key: symbol]: unknown })[CONTRIBUTIONS];
}

function row(overrides: Partial<PluginRow> = {}): PluginRow {
	return { category: "Acme", label: "Hello", action: noop, ...overrides };
}

function contribution(overrides: Partial<Contribution> = {}): Contribution {
	const owner = overrides.owner ?? "acme";
	return {
		id: `${owner}.hello`,
		owner,
		contract: CONTRACT_VERSION,
		rows: [row()],
		...overrides,
	};
}

test("contribute() stores a contribution on a fresh box and refuses a later one for the same id", () => {
	// `contribute()` is the first call on a box that does not exist yet: it must
	// adopt the box itself, or the second write would overwrite the first with
	// nothing recorded.
	reset();
	const first = contribution({ id: "acme.hello", rows: [row({ category: "First" })] });
	contribute(first);
	assert.equal(contributionSlot().get("acme.hello"), first, "contribute() stores the contribution it was given");
	assert.deepEqual(readContributions().map((entry) => entry.id), ["acme.hello"]);

	const second = contribution({ id: "acme.hello", rows: [row({ category: "Second" })] });
	contribute(second);
	assert.equal(contributionSlot().get("acme.hello"), first, "the first contribution stays in the box");

	const loaded = readContributions();
	assert.equal(loaded.length, 1);
	assert.equal(loaded[0]!.rows?.[0]!.category, "First");
	const report = readContributionReport();
	assert.deepEqual(report.replaced, ["acme.hello"]);
	assert.deepEqual(report.skipped.map((entry) => [entry.id, entry.code]), [["acme.hello", "duplicate-id"]]);
});

test("contribute() adopts a foreign plain Map already installed under the symbol", () => {
	reset();
	const holder = globalThis as unknown as { [key: symbol]: unknown };
	const foreign = new Map<string, Contribution>([
		["acme.plain", { id: "acme.plain", owner: "acme", contract: CONTRACT_VERSION, palette: { command: "acme:plain" } }],
	]);
	holder[CONTRIBUTIONS] = foreign;

	const added = contribution({ id: "acme.added", rows: [row({ category: "Added" })] });
	contribute(added);
	assert.equal(contributionSlot(), foreign, "the foreign Map is adopted, never replaced");
	assert.equal(foreign.get("acme.added"), added);
	assert.deepEqual(readContributions().map((entry) => entry.id), ["acme.plain", "acme.added"]);

	contribute(contribution({ id: "acme.plain", palette: { command: "acme:later" } }));
	assert.equal(foreign.get("acme.plain")!.palette!.command, "acme:plain", "the adopted value wins");
	assert.deepEqual(readContributions().map((entry) => entry.id), ["acme.plain", "acme.added"]);
	const report = readContributionReport();
	assert.deepEqual(report.replaced, ["acme.plain"]);
	assert.deepEqual(report.skipped.map((entry) => [entry.id, entry.code]), [["acme.plain", "duplicate-id"]]);
});

test("the plugin entry exports exactly the write side", () => {
	assert.deepEqual(Object.keys(pluginEntry).sort(), ["CONTRACT_VERSION", "CONTRIBUTIONS", "contribute"]);
});

test("the reader entry exports the read side, the slot, the contract constants and the order parser", () => {
	assert.deepEqual(Object.keys(readerEntry).sort(), [
		"CONTRACT_VERSION",
		"CONTRIBUTIONS",
		"PLUGINS_SCHEMA",
		"contributionSlot",
		"guard",
		"parsePluginOrderFile",
		"parsePluginOrderText",
		"readContributionReport",
		"readContributions",
		"setContributionReporter",
	]);
});

test("the forward entry exports exactly the forwarder", () => {
	assert.deepEqual(Object.keys(forwardEntry).sort(), ["forwardToShellApi"]);
});

const SPECIFIER = /\bfrom\s+"([^"]+)"|\bimport\s+"([^"]+)"/g;

function specifiersOf(file: string): string[] {
	const found: string[] = [];
	for (const match of readFileSync(file, "utf8").matchAll(SPECIFIER)) found.push(match[1] ?? match[2]!);
	return found;
}

interface Walk {
	files: string[];
	specifiers: string[];
}

/** Follow every relative specifier from `entry`, reading the sources only. */
function walk(entry: string): Walk {
	const files: string[] = [];
	const specifiers: string[] = [];
	const pending = [entry];
	while (pending.length > 0) {
		const file = pending.pop()!;
		if (files.includes(file)) continue;
		files.push(file);
		for (const specifier of specifiersOf(file)) {
			specifiers.push(specifier);
			if (!specifier.startsWith(".")) continue;
			const target = resolve(dirname(file), specifier);
			assert.ok(existsSync(target), `${relative(SRC, file)} imports ${specifier}, which does not exist`);
			pending.push(target);
		}
	}
	return { files, specifiers };
}

test("the plugin entry is a leaf: no node: module, no reader, no bare package import", () => {
	const { files, specifiers } = walk(INDEX);
	assert.ok(!files.includes(READER), "the plugin entry must not reach reader.ts, directly or transitively");
	for (const specifier of specifiers) {
		assert.ok(!specifier.startsWith("node:"), `the plugin entry must not import ${specifier}`);
		assert.ok(specifier.startsWith("."), `the plugin entry must not import the bare package ${specifier}`);
	}
});

test("the reader entry imports no node: module", () => {
	for (const specifier of walk(READER).specifiers) {
		assert.ok(!specifier.startsWith("node:"), `the reader entry must not import ${specifier}`);
	}
});

test("the forward entry imports no node: module", () => {
	for (const specifier of walk(FORWARD).specifiers) {
		assert.ok(!specifier.startsWith("node:"), `the forward entry must not import ${specifier}`);
	}
});
