// S5: two plugins that each inline their own copy of this package never collide.
//
// A query suffix re-evaluates only the module it is attached to: the static
// specifiers inside that module are resolved without it, so `index.ts?copy=1`
// and `index.ts?copy=2` still share one `slot.ts`. A collision that inlining can
// actually cause is therefore only observable when every module of the graph is
// a separate instance. The collaboration assertions below evaluate one copied
// source tree per package copy (what an inlined plugin bundle is), and the query
// suffix is exercised separately for entry-level freshness and import silence.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { beforeEach } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Contribution, ContributionReport, PluginRow } from "../src/types.ts";
import { createFakeHost } from "./bridge/fake-host.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "src");
const CONTRIBUTIONS = Symbol.for("gentle-pi.contributions/v1");
const CONTRACT_VERSION = 1;
const PLUGIN_COPIES = 5;
const READER_COPIES = 3;

interface PluginApi {
	CONTRACT_VERSION: number;
	CONTRIBUTIONS: symbol;
	contribute(contribution: Contribution): void;
}

interface ReaderApi {
	CONTRACT_VERSION: number;
	CONTRIBUTIONS: symbol;
	contributionSlot(): Map<string, Contribution>;
	readContributions(options?: { order?: readonly string[] }): Contribution[];
	readContributionReport(): ContributionReport;
}

interface Fleet {
	plugins: PluginApi[];
	readers: ReaderApi[];
}

interface Endpoints {
	pluginCopy(index: number): Promise<PluginApi>;
	readerCopy(index: number): Promise<ReaderApi>;
}

type SymbolHolder = { [key: symbol]: unknown };

interface SourceViolation {
	line: number;
	rule: string;
	text: string;
}

function reset(): void {
	delete (globalThis as unknown as SymbolHolder)[CONTRIBUTIONS];
}

beforeEach(() => {
	reset();
});

function contribution(id: string, category = "Rows"): Contribution {
	const separator = id.indexOf(".");
	assert.ok(separator > 0 && separator < id.length - 1, `test id ${id} must be namespaced <owner>.<name>`);
	const row: PluginRow = { category, label: id, action: () => {} };
	return { id, owner: id.slice(0, separator), contract: CONTRACT_VERSION, rows: [row] };
}

function symbolBox(): Map<string, Contribution> {
	const holder = globalThis as unknown as SymbolHolder;
	const box = holder[CONTRIBUTIONS];
	if (!(box instanceof Map)) assert.fail("the symbol must hold a Map");
	return box as Map<string, Contribution>;
}

// Every file of the graph is copied, so the copies share nothing but globalThis.
function writeSourceTree(directory: string): void {
	mkdirSync(directory, { recursive: true });
	writeFileSync(join(directory, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
	for (const file of readdirSync(SRC).filter((name) => name.endsWith(".ts"))) {
		writeFileSync(join(directory, file), readFileSync(join(SRC, file)));
	}
}

function sourceDirectories(root: string, kind: string, count: number): string[] {
	const directories: string[] = [];
	for (let index = 0; index < count; index += 1) {
		const directory = join(root, `${kind}-${index}`);
		writeSourceTree(directory);
		directories.push(directory);
	}
	return directories;
}

function sourceEndpoints(root: string, kind: string): Endpoints {
	const pluginDirs = sourceDirectories(root, `${kind}-plugin`, PLUGIN_COPIES);
	const readerDirs = sourceDirectories(root, `${kind}-reader`, READER_COPIES);
	return {
		pluginCopy: async (index) => (await import(pathToFileURL(join(pluginDirs[index]!, "index.ts")).href)) as PluginApi,
		readerCopy: async (index) => (await import(pathToFileURL(join(readerDirs[index]!, "reader.ts")).href)) as ReaderApi,
	};
}

async function withSourceCopies(run: (endpoints: Endpoints) => Promise<void>): Promise<void> {
	const root = mkdtempSync(join(tmpdir(), "pi-gentle-shell-api-src-copies-"));
	try {
		await run(sourceEndpoints(root, "src"));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

async function loadFleet(endpoints: Endpoints): Promise<Fleet> {
	const plugins: PluginApi[] = [];
	for (let index = 0; index < PLUGIN_COPIES; index += 1) plugins.push(await endpoints.pluginCopy(index));
	const readers: ReaderApi[] = [];
	for (let index = 0; index < READER_COPIES; index += 1) readers.push(await endpoints.readerCopy(index));
	assert.equal(plugins.length, PLUGIN_COPIES, "every plugin copy was evaluated");
	assert.equal(readers.length, READER_COPIES, "every reader copy was evaluated");
	return { plugins, readers };
}

// A shared dependency instance would make the collision assertions vacuous.
function assertFreshFleet(fleet: Fleet, label: string): void {
	const first = fleet.plugins[0]!;
	for (const copy of fleet.plugins.slice(1)) {
		assert.notEqual(first.contribute, copy.contribute, `${label}: each plugin copy evaluates its own module instance`);
	}
	const reader = fleet.readers[0]!;
	for (const copy of fleet.readers.slice(1)) {
		assert.notEqual(reader.contributionSlot, copy.contributionSlot, `${label}: each reader copy owns its slot function`);
		assert.notEqual(reader.readContributions, copy.readContributions, `${label}: each reader copy owns its read function`);
	}
}

async function assertOneBox(endpoints: Endpoints, label: string): Promise<void> {
	const fleet = await loadFleet(endpoints);
	assertFreshFleet(fleet, label);
	const holder = globalThis as unknown as SymbolHolder;
	assert.equal(holder[CONTRIBUTIONS], undefined, `${label}: loading every copy creates no box`);

	const boxes: unknown[] = [];
	for (let index = 0; index < fleet.plugins.length; index += 1) {
		const copy = fleet.plugins[index]!;
		assert.equal(copy.CONTRACT_VERSION, CONTRACT_VERSION, `${label}: every copy knows the same contract version`);
		assert.equal(copy.CONTRIBUTIONS, CONTRIBUTIONS, `${label}: every copy uses the process-wide symbol`);
		copy.contribute(contribution(`copy${index}.rows`));
		boxes.push(holder[CONTRIBUTIONS]);
	}
	const box = symbolBox();
	assert.equal(box.size, PLUGIN_COPIES, `${label}: one box holds every copy's contribution`);
	for (const seen of boxes) assert.equal(seen, box, `${label}: every copy sees the same box object`);
	for (const reader of fleet.readers) {
		assert.equal(reader.CONTRACT_VERSION, CONTRACT_VERSION, `${label}: a reader copy knows the same contract version`);
		assert.equal(reader.CONTRIBUTIONS, CONTRIBUTIONS, `${label}: a reader copy uses the process-wide symbol`);
		assert.equal(reader.contributionSlot(), box, `${label}: every reader copy resolves the same box`);
	}
}

async function assertOneWrapper(endpoints: Endpoints, label: string): Promise<void> {
	const fleet = await loadFleet(endpoints);
	assertFreshFleet(fleet, label);
	const first = contribution("wrap.same", "First");
	fleet.plugins[0]!.contribute(first);
	const box = fleet.readers[0]!.contributionSlot();
	const wrapper = box.set;
	assert.ok(Object.prototype.hasOwnProperty.call(box, "set"), `${label}: the box owns its set wrapper`);
	assert.notEqual(wrapper, Map.prototype.set, `${label}: the wrapper replaces the native set`);
	const descriptor = Object.getOwnPropertyDescriptor(box, "set");
	assert.ok(descriptor !== undefined, `${label}: the wrapper has an own property descriptor`);
	assert.equal(descriptor.enumerable, false, `${label}: the wrapper stays hidden from enumeration`);

	// Every other copy uses the box: a copy that wrapped `set` again would install a new function.
	for (let index = 1; index < fleet.plugins.length; index += 1) {
		fleet.plugins[index]!.contribute(contribution(`wrap.extra${index}`));
	}
	for (const reader of fleet.readers) reader.readContributions();
	assert.equal(box.set, wrapper, `${label}: no copy double-wraps set`);
	assert.equal(Object.getOwnPropertyDescriptor(box, "set")?.value, wrapper, `${label}: the wrapper is installed once`);

	// A duplicate id is refused and recorded exactly once.
	fleet.plugins[3]!.contribute(contribution("wrap.same", "Second"));
	assert.equal(box.get("wrap.same"), first, `${label}: the first value stays in the box`);
	assert.equal(box.size, PLUGIN_COPIES, `${label}: a refused set adds no entry`);
	const loaded = fleet.readers[1]!.readContributions();
	assert.equal(loaded.length, PLUGIN_COPIES, `${label}: a read keeps every stored contribution once`);
	const report = fleet.readers[1]!.readContributionReport();
	assert.deepEqual(report.skipped.map((entry) => [entry.id, entry.code]), [["wrap.same", "duplicate-id"]], `${label}: the refusal is reported once`);
	assert.deepEqual(report.replaced, ["wrap.same"], `${label}: the refused id is replaced once`);
	assert.equal(box.set, wrapper, `${label}: a refused set does not rewrap the box`);
}

async function assertNoLostIds(endpoints: Endpoints, label: string): Promise<void> {
	const fleet = await loadFleet(endpoints);
	assertFreshFleet(fleet, label);
	const ids = fleet.plugins.map((_, index) => `copy${index}.rows`);
	fleet.plugins.forEach((copy, index) => copy.contribute(contribution(ids[index]!)));
	const box = fleet.readers[0]!.contributionSlot();
	assert.equal(box.size, ids.length, `${label}: no copy overwrote another copy's id`);
	for (const reader of fleet.readers) {
		assert.deepEqual(reader.readContributions().map((entry) => entry.id), ids, `${label}: every reader copy reads all ids in insertion order`);
	}
}

async function assertDuplicateRefused(endpoints: Endpoints, label: string): Promise<void> {
	const fleet = await loadFleet(endpoints);
	assertFreshFleet(fleet, label);
	const first = contribution("dup.one", "First");
	const second = contribution("dup.one", "Second");
	fleet.plugins[0]!.contribute(first);
	fleet.plugins[3]!.contribute(second);
	const box = fleet.readers[2]!.contributionSlot();
	assert.equal(box.get("dup.one"), first, `${label}: the first copy wins`);
	assert.notEqual(box.get("dup.one"), second, `${label}: a later copy never replaces the first value`);
	assert.equal(box.size, 1, `${label}: the duplicate added no entry`);

	const loaded = fleet.readers[0]!.readContributions();
	assert.deepEqual(loaded.map((entry) => entry.id), ["dup.one"], `${label}: the duplicate is stored once`);
	assert.equal(loaded[0]!.rows?.[0]!.category, "First", `${label}: the stored payload is the first copy's`);
	const report = fleet.readers[0]!.readContributionReport();
	assert.deepEqual(report.skipped.map((entry) => [entry.id, entry.code]), [["dup.one", "duplicate-id"]], `${label}: the duplicate is reported once as duplicate-id`);
	assert.deepEqual(report.replaced, ["dup.one"], `${label}: the refused id is recorded once as replaced`);

	// A report belongs to one read: the next reader copy reports the same single refusal, not an accumulation.
	assert.deepEqual(fleet.readers[1]!.readContributions().map((entry) => entry.id), ["dup.one"]);
	const again = fleet.readers[1]!.readContributionReport();
	assert.deepEqual(again.skipped.map((entry) => [entry.id, entry.code]), [["dup.one", "duplicate-id"]]);
	assert.deepEqual(again.replaced, ["dup.one"]);
}

let nextCopy = 0;

function copySuffix(): number {
	nextCopy += 1;
	return nextCopy;
}

test("a query suffix yields a fresh module instance and the entries keep the box untouched at import", async () => {
	const holder = globalThis as unknown as SymbolHolder;
	const spec = `../src/index.ts?copy=${copySuffix()}`;
	const first = (await import(spec)) as PluginApi;
	const cached = (await import(spec)) as PluginApi;
	assert.equal(first, cached, "the same specifier is one module instance");
	const other = (await import(`../src/index.ts?copy=${copySuffix()}`)) as PluginApi;
	assert.notEqual(first, other, "a distinct query suffix yields a distinct module instance");
	assert.equal(holder[CONTRIBUTIONS], undefined, "importing the plugin entry creates no box");

	const readerA = (await import(`../src/reader.ts?copy=${copySuffix()}`)) as ReaderApi;
	const readerB = (await import(`../src/reader.ts?copy=${copySuffix()}`)) as ReaderApi;
	// `contributionSlot` is re-exported from `slot.ts`, which both query copies share;
	// only the definitions reader.ts owns itself differ. That sharing is exactly why
	// the collaboration assertions evaluate a whole copied tree per copy.
	assert.notEqual(readerA.readContributions, readerB.readContributions, "a fresh reader instance defines its own functions");
	assert.equal(holder[CONTRIBUTIONS], undefined, "importing the reader entry creates no box");

	first.contribute(contribution("query.one"));
	const box = readerA.contributionSlot();
	assert.equal(holder[CONTRIBUTIONS], box, "the box only appears on the first write");
	assert.deepEqual(readerB.readContributions().map((entry) => entry.id), ["query.one"], "a later reader copy reads the box at use time");
});

test("(a) one box: five plugin copies and three reader copies share one Map under the symbol", async () => {
	await withSourceCopies(async (endpoints) => {
		await assertOneBox(endpoints, "src");
	});
});

test("(b) one set wrapper: identical after every copy loads, and a refused duplicate recorded once", async () => {
	await withSourceCopies(async (endpoints) => {
		await assertOneWrapper(endpoints, "src");
	});
});

test("(c) no lost ids: every copy's distinct id is read back in insertion order by every reader copy", async () => {
	await withSourceCopies(async (endpoints) => {
		await assertNoLostIds(endpoints, "src");
	});
});

test("(d) a duplicate across copies is refused, first copy wins and is reported once", async () => {
	await withSourceCopies(async (endpoints) => {
		await assertDuplicateRefused(endpoints, "src");
	});
});

test("(e) the registry is read at use time, never at import", async () => {
	const root = mkdtempSync(join(tmpdir(), "pi-gentle-shell-api-use-time-"));
	try {
		const earlyReaderDir = join(root, "early-reader");
		writeSourceTree(earlyReaderDir);
		const pluginDir = join(root, "plugin");
		writeSourceTree(pluginDir);
		const holder = globalThis as unknown as SymbolHolder;

		// A reader copy loaded before any box exists must not cache its absence.
		const early = (await import(pathToFileURL(join(earlyReaderDir, "reader.ts")).href)) as ReaderApi;
		assert.equal(holder[CONTRIBUTIONS], undefined, "the early reader imported without creating a box");

		const plugin = (await import(pathToFileURL(join(pluginDir, "index.ts")).href)) as PluginApi;
		plugin.contribute(contribution("late.one", "First"));
		assert.deepEqual(early.readContributions().map((entry) => entry.id), ["late.one"], "the early reader sees a box created after its import");

		const box = symbolBox();
		delete holder[CONTRIBUTIONS];
		assert.deepEqual(early.readContributions(), [], "the reader recovers an empty list after the box disappears");
		const rebuilt = symbolBox();
		assert.notEqual(rebuilt, box, "the reader rebuilt the box instead of returning the lost one");

		plugin.contribute(contribution("late.two", "Second"));
		assert.deepEqual(early.readContributions().map((entry) => entry.id), ["late.two"], "the rebuilt box is read at use time too");

		// The reverse direction: a reader module instance loaded after the box exists adopts it.
		const lateReaderDir = join(root, "late-reader");
		writeSourceTree(lateReaderDir);
		const late = (await import(pathToFileURL(join(lateReaderDir, "reader.ts")).href)) as ReaderApi;
		assert.notEqual(late.contributionSlot, early.contributionSlot, "the late reader is a fresh module instance");
		assert.equal(late.contributionSlot(), rebuilt, "a late reader copy resolves the live box");
		assert.deepEqual(late.readContributions().map((entry) => entry.id), ["late.two"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

function buildPackage(outDir: string): void {
	const tsc = join(ROOT, "node_modules", "typescript", "bin", "tsc");
	assert.ok(existsSync(tsc), "typescript is installed for the private build");
	const build = spawnSync(process.execPath, [tsc, "-p", "tsconfig.build.json", "--outDir", outDir], { cwd: ROOT, encoding: "utf8" });
	assert.equal(build.status, 0, `the private build failed:\n${build.stderr}\n${build.stdout}`);
	assert.ok(existsSync(join(outDir, "index.js")), "the build emitted index.js");
	assert.ok(existsSync(join(outDir, "reader.js")), "the build emitted reader.js");
}

// One emitted file set per package copy: an inlined plugin carries its own files.
function emittedEndpoints(root: string, emitted: string): Endpoints {
	const pluginDirs: string[] = [];
	const readerDirs: string[] = [];
	for (let index = 0; index < PLUGIN_COPIES; index += 1) {
		const directory = join(root, `built-plugin-${index}`);
		cpSync(emitted, directory, { recursive: true });
		writeFileSync(join(directory, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
		pluginDirs.push(directory);
	}
	for (let index = 0; index < READER_COPIES; index += 1) {
		const directory = join(root, `built-reader-${index}`);
		cpSync(emitted, directory, { recursive: true });
		writeFileSync(join(directory, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
		readerDirs.push(directory);
	}
	return {
		pluginCopy: async (index) => (await import(pathToFileURL(join(pluginDirs[index]!, "index.js")).href)) as PluginApi,
		readerCopy: async (index) => (await import(pathToFileURL(join(readerDirs[index]!, "reader.js")).href)) as ReaderApi,
	};
}

test("built output: (a)-(d) hold across five inlined plugin copies and three reader copies", async () => {
	const root = mkdtempSync(join(tmpdir(), "pi-gentle-shell-api-built-"));
	try {
		const emitted = join(root, "emitted");
		buildPackage(emitted);
		const endpoints = emittedEndpoints(root, emitted);
		await assertOneBox(endpoints, "built");
		reset();
		await assertOneWrapper(endpoints, "built");
		reset();
		await assertNoLostIds(endpoints, "built");
		reset();
		await assertDuplicateRefused(endpoints, "built");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

const MODULE_SCOPE_VIOLATIONS: ReadonlyArray<readonly [RegExp, string]> = [
	[/^(export )?(let|var) /, "module-scope let/var"],
	[/^(export )?const \w+[^=]*=\s*new (Map|Set|WeakMap|WeakSet)\b/, "module-scope Map/Set cache"],
	[/setTimeout\(/, "setTimeout"],
	[/setInterval\(/, "setInterval"],
];

function moduleScopeViolations(source: string): SourceViolation[] {
	const violations: SourceViolation[] = [];
	source.split("\n").forEach((text, index) => {
		for (const [pattern, rule] of MODULE_SCOPE_VIOLATIONS) {
			if (pattern.test(text)) violations.push({ line: index + 1, rule, text });
		}
	});
	return violations;
}

test("no src module keeps module-scope mutable state or a timer (S5)", () => {
	const files = readdirSync(SRC).filter((name) => name.endsWith(".ts")).sort();
	assert.ok(files.length >= 4, `found the source modules to check: ${files.join(", ")}`);
	const found: string[] = [];
	for (const file of files) {
		for (const violation of moduleScopeViolations(readFileSync(join(SRC, file), "utf8"))) {
			found.push(`${file}:${violation.line}: ${violation.rule}: ${violation.text}`);
		}
	}
	assert.deepEqual(found, [], `module-scope mutable state found:\n${found.join("\n")}`);
});

test("the static checker catches a planted violation in a copy of a source string", () => {
	const clean = readFileSync(join(SRC, "slot.ts"), "utf8");
	assert.deepEqual(moduleScopeViolations(clean), [], "the real slot source keeps its state in Symbol.for slots only");

	const planted = `${clean}\nexport let plantedCounter = 0;\nconst plantedCache = new Map<string, number>();\nsetTimeout(() => {}, 0);\n`;
	assert.deepEqual(
		moduleScopeViolations(planted).map((violation) => [violation.rule, violation.text]),
		[
			["module-scope let/var", "export let plantedCounter = 0;"],
			["module-scope Map/Set cache", "const plantedCache = new Map<string, number>();"],
			["setTimeout", "setTimeout(() => {}, 0);"],
		],
		"the checker reports every planted violation",
	);

	// The checker is scoped to module scope: a local variable is not shared state.
	assert.deepEqual(moduleScopeViolations("export function inside(): void {\n\tlet local = 0;\n}\n"), [], "a function-scope let is not module state");
});

// =============================================================================================
// Contract v2 (S3, T24): N inlined copies of the package, one box, one registry, one wrapper
// =============================================================================================
//
// The v1 cases above pin the versioned `gentle-pi.contributions/v1` box. The v2 package inlines the
// whole source tree a second time (a plugin bundle carries `contract/` and `bridge/` with it), so the
// copies below are a full recursive copy of `src/`, evaluated as separate module instances: they share
// nothing but `globalThis`, which is exactly what an inlined bundle gives two plugins in one process.
//
// The static module-scope check above stays scoped to the v1 leaf modules: run recursively it also
// matches two immutable `Set` LITERALS in `src/bridge/card-style-wiring.ts` (a reset-parameter list and
// a zero-width-mark list), which are constants rather than shared mutable state. Widening it would
// report a false positive, so the v2 coverage below is behavioural instead: one registry, one entry per
// identity, one wrapper, one selection reader.

const V2_COPIES = 3;
const SHELL_API_V2 = Symbol.for("gentle-pi.shell-api/v2");
const SELECTION_STORE_V2 = Symbol.for("gentle-pi.shell-api/v2/selections");
const CAPTURE_WRAPPED_V2 = Symbol.for("gentle-pi.shell-api/v2/bridge/capture/wrapped");

interface V2ShellApi {
	readonly owner: string;
	readonly rows: { register(input: unknown): () => void };
	readonly toolDesigns: { register(input: unknown): () => void };
}

interface V2Contract {
	readonly CONTRACT_VERSION: number;
	readonly SHELL_API: symbol;
	createShellApi(input: { readonly owner: string; readonly contract: number }): V2ShellApi;
	entriesOf(surface: string): ReadonlyArray<{ readonly owner: string; readonly id: string }>;
	resolveToolDesignSelection(tool: string, args?: unknown): { readonly kind: string; readonly design?: { readonly id: string } };
}

interface V2Wiring {
	installToolDesignSelectionStore(): void;
	readStoredSelection(kind: string, key: string): string | undefined;
	getToolDesignSelection(line: string): string | undefined;
	setToolDesignSelection(line: string, id: string): void;
}

interface V2DesignRows {
	installToolDesignRows(): () => void;
}

interface V2SectionsRows {
	installSectionRows(): () => void;
}

interface V2Bus {
	readonly SHELL_API_ROWS_OWNER: string;
	snapshotProviders(): ReadonlyArray<{ readonly owner: string; readonly id: string; readonly page: unknown }>;
}

interface V2Arm {
	armShellApi(ui: unknown): { readonly outcome: string; readonly backend: string };
}

interface V2Capture {
	getCaptureDiagnostics(): { readonly armedTargets: number };
}

interface V2Copy {
	readonly contract: V2Contract;
	readonly wiring: V2Wiring;
	readonly designRows: V2DesignRows;
	readonly sectionsRows: V2SectionsRows;
	readonly bus: V2Bus;
	readonly arm: V2Arm;
	readonly capture: V2Capture;
}

/** One copy of the whole v2 source tree: what a plugin bundle carries after inlining. */
function writeV2SourceTree(directory: string): void {
	mkdirSync(directory, { recursive: true });
	writeFileSync(join(directory, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
	cpSync(SRC, directory, { recursive: true });
}

async function loadV2Copies(root: string): Promise<V2Copy[]> {
	const copies: V2Copy[] = [];
	for (let index = 0; index < V2_COPIES; index += 1) {
		const directory = join(root, `v2-${index}`);
		writeV2SourceTree(directory);
		const load = async (subpath: string) => import(pathToFileURL(join(directory, subpath)).href);
		copies.push({
			contract: (await load("contract/index.ts")) as unknown as V2Contract,
			wiring: (await load("bridge/tool-design-wiring.ts")) as unknown as V2Wiring,
			designRows: (await load("bridge/tool-design-rows.ts")) as unknown as V2DesignRows,
			sectionsRows: (await load("bridge/sections-rows.ts")) as unknown as V2SectionsRows,
			bus: (await load("bridge/bus.ts")) as unknown as V2Bus,
			arm: (await load("bridge/arm.ts")) as unknown as V2Arm,
			capture: (await load("bridge/capture.ts")) as unknown as V2Capture,
		});
	}
	return copies;
}

/** Every copy is a distinct module instance: a shared one would make the assertions vacuous. */
function assertFreshV2Copies(copies: readonly V2Copy[]): void {
	const first = copies[0];
	assert.ok(first !== undefined);
	for (const copy of copies.slice(1)) {
		assert.notEqual(first.contract.createShellApi, copy.contract.createShellApi, "each copy evaluates its own contract module");
		assert.notEqual(first.arm.armShellApi, copy.arm.armShellApi, "and its own arm module");
		assert.notEqual(first.bus.snapshotProviders, copy.bus.snapshotProviders, "and its own bus adapter");
	}
}

async function withV2Copies(run: (copies: V2Copy[]) => Promise<void>): Promise<void> {
	const root = mkdtempSync(join(tmpdir(), "pi-gentle-shell-api-v2-copies-"));
	try {
		await run(await loadV2Copies(root));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

const v2Registry = (): { entries: Map<string, Map<string, unknown>> } => {
	const box = (globalThis as unknown as SymbolHolder)[SHELL_API_V2];
	assert.ok(box !== undefined, "the symbol holds the one registry");
	return box as unknown as { entries: Map<string, Map<string, unknown>> };
};

const hostPageProvider = (id: string) => ({ id, page: { host: "Cards" }, rows: () => [] });

test("(v2-a) one registry: every copy writes into the Map at the symbol, and every (owner, id) survives", async () => {
	await withV2Copies(async (copies) => {
		assertFreshV2Copies(copies);
		const holder = globalThis as unknown as SymbolHolder;
		assert.equal(holder[SHELL_API_V2], undefined, "loading every copy creates no registry");

		const handles = copies.map((copy, index) =>
			copy.contract.createShellApi({ owner: `copy${index}`, contract: copy.contract.CONTRACT_VERSION }),
		);
		handles.forEach((handle) => handle.rows.register(hostPageProvider("rows")));

		const registry = v2Registry();
		assert.deepEqual([...registry.entries.keys()], ["rows"], "one surface map, created once");
		// The same id on every copy, kept apart by the owner: that is what `(owner, id)` buys (S4).
		for (const copy of copies) {
			assert.deepEqual(
				copy.contract.entriesOf("rows").map((entry) => [entry.owner, entry.id]),
				["copy0", "copy1", "copy2"].map((owner) => [owner, "rows"]),
				"every copy reads every other copy's registration, in insertion order",
			);
		}
		assert.equal(copies[0]?.contract.SHELL_API, SHELL_API_V2, "and every copy agrees on the process-wide symbol");
		assert.equal(copies[0]?.contract.CONTRACT_VERSION, 2, "the contract version is the package's own");
	});
});

test("(v2-b) one registration per identity: every copy's installer leaves ONE provider per shell-api id", async () => {
	await withV2Copies(async (copies) => {
		for (const copy of copies) {
			copy.sectionsRows.installSectionRows();
			copy.designRows.installToolDesignRows();
		}

		const owners = copies.map((copy) => copy.bus.SHELL_API_ROWS_OWNER);
		assert.deepEqual(owners, [owners[0], owners[0], owners[0]], "the package's own owner is one constant, not a per-copy name");
		for (const copy of copies) {
			const installed = copy.bus.snapshotProviders().filter((provider) => provider.owner === owners[0]);
			assert.deepEqual(
				installed.map((provider) => provider.id),
				["shell-api.sections", "shell-api.tool-designs"],
				"each package surface is one provider, however many copies installed it",
			);
		}

		// The reverse direction: withdrawing one copy's registration withdraws the one provider, because
		// every copy wrote the same `(owner, id)` and the last write is the one that stands.
		const disposers = copies.map((copy) => copy.sectionsRows.installSectionRows());
		for (const dispose of disposers) dispose();
		assert.equal(
			copies[0]?.bus.snapshotProviders().some((provider) => provider.id === "shell-api.sections"),
			false,
			"and withdrawing it removes exactly that provider",
		);
	});
});

test("(v2-c) one wrapper: every copy arms the same ui once, and the plugin's rows are injected once", async () => {
	await withV2Copies(async (copies) => {
		const host = createFakeHost();
		copies[1]?.contract
			.createShellApi({ owner: "acme", contract: 2 })
			.rows.register({ id: "once", page: { host: "Cards" }, rows: () => [{ label: "Once", preview: () => ({ title: "t", sample: "s" }), action: () => {} }] });

		const outcomes = copies.map((copy) => copy.arm.armShellApi(host.ui));
		assert.deepEqual(outcomes[0], { outcome: "capture-armed", backend: "capture" }, "the first copy arms");
		for (const outcome of outcomes.slice(1)) {
			assert.deepEqual(outcome, { outcome: "already-armed", backend: "capture" }, "every later copy finds the first copy's wrapper");
		}

		// The marker is an own, `Symbol.for`-keyed property naming the LIVE wrapper, which is what makes
		// a second copy resolve to `already-armed` without a guard of its own.
		const marker = (host.ui as unknown as Record<symbol, unknown>)[CAPTURE_WRAPPED_V2];
		assert.equal(marker, host.ui.custom, "one wrapper, and the marker names it");
		for (const copy of copies) assert.equal(copy.capture.getCaptureDiagnostics().armedTargets, 1, "one armed target in the process");

		host.buildMenu();
		assert.deepEqual(host.rendered().filter((label) => label === "Once"), ["Once"], "the plugin's row appears once, not once per copy");
		assert.equal(host.invalidateCount(), 1, "and the menu was invalidated once");
	});
});

test("(v2-d) one selection reader: every copy installs one reader, and one user choice is read by all of them", async () => {
	const home = mkdtempSync(join(tmpdir(), "pi-gentle-shell-api-v2-selections-"));
	const previous = process.env.GENTLE_PI_CONFIG_HOME;
	process.env.GENTLE_PI_CONFIG_HOME = home;
	try {
		await withV2Copies(async (copies) => {
			for (const copy of copies) copy.wiring.installToolDesignSelectionStore();

			const store = (globalThis as unknown as SymbolHolder)[SELECTION_STORE_V2] as { reader?: unknown } | undefined;
			assert.ok(store !== undefined, "the slot holds the one reader");
			assert.ok(
				copies.some((copy) => copy.wiring.readStoredSelection === store.reader),
				"the slot holds ONE copy's own reader, never a wrapper stacked by the others",
			);

			// One copy's press is one user choice: every other copy reads it back, and every copy's
			// contract resolution answers the same design for it.
			const design = { tool: "bash", id: "heading", label: "heading", apply: (lines: readonly string[]) => [...lines] };
			copies[0]?.contract.createShellApi({ owner: "acme", contract: 2 }).toolDesigns.register(design);
			copies[0]?.wiring.setToolDesignSelection("bash", "heading");
			for (const copy of copies) {
				assert.equal(copy.wiring.getToolDesignSelection("bash"), "heading", "every copy reads the one stored choice");
				assert.equal(copy.contract.resolveToolDesignSelection("bash").kind, "design", "and resolves it through the same seam");
			}

			// Installing again (a reload, a second copy) does not stack a reader either.
			copies[1]?.wiring.installToolDesignSelectionStore();
			const again = (globalThis as unknown as SymbolHolder)[SELECTION_STORE_V2] as { reader?: unknown };
			assert.equal(typeof again.reader, "function", "one reader after a reinstall");
			assert.equal(copies[0]?.wiring.getToolDesignSelection("bash"), "heading", "and the stored choice still reads");
		});
	} finally {
		if (previous === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
		else process.env.GENTLE_PI_CONFIG_HOME = previous;
		rmSync(home, { recursive: true, force: true });
	}
});
