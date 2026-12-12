// T7 / S1: prove the devDependency claim on the real packed artifact.
//
// `npm pack` produces the tarball a plugin project installs. The scratch
// projects here (`acme-one`, `acme-two`) install that tarball as a
// devDependency, bundle it with a dev bundler, and keep `dependencies: {}`.
// After bundling, no bare `pi-gentle-shell-api` specifier survives and no `node:`
// specifier appears, so the contract code is inline. Both bundles meet in the
// one `Symbol.for` box and the installed reader returns both contributions.
// Everything lives under `os.tmpdir()` and is removed in `after`.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CONTRIBUTIONS = Symbol.for("gentle-pi.contributions/v1");
const ALLOWED_OUTSIDE_DIST = ["LICENSE", "README.md", "package.json"];
const FORBIDDEN_PREFIXES = ["reference/", "odd/", "docs/", "tests/", "scripts/", "src/"];
const PACKAGE = "pi-gentle-shell-api";
const TSC = join(ROOT, "node_modules", "typescript", "bin", "tsc");

type SymbolHolder = { [key: symbol]: unknown };

interface PackFile {
	path: string;
}

interface PackOutput {
	filename: string;
	files: PackFile[];
}

interface Project {
	name: string;
	root: string;
}

interface Scratch {
	root: string;
	tarball: string;
	packed: PackOutput;
	one: Project;
	two: Project;
}

interface Contribution {
	id: string;
	owner: string;
	contract: number;
	rows?: { category: string; label: string | (() => string); action(): void }[];
}

interface PluginBundle {
	contribute(contribution: Contribution): void;
	register(): void;
}

let scratchRoot: string | undefined;
let scratch: Scratch | undefined;

function scratchDir(): Scratch {
	assert.ok(scratch !== undefined, "the before hook must build the scratch projects");
	return scratch;
}

function pluginManifest(name: string, tarball: string): string {
	const manifest = {
		name,
		version: "0.0.0",
		private: true,
		type: "module",
		files: ["dist"],
		dependencies: {},
		devDependencies: { [PACKAGE]: `file:${tarball}` },
	};
	return `${JSON.stringify(manifest, null, "\t")}\n`;
}

const SOURCE_ONE = `import { contribute } from "pi-gentle-shell-api";

export { contribute };

export function register(): void {
	contribute({
		id: "acme-one.rows",
		owner: "acme-one",
		contract: 1,
		rows: [
			{ category: "Acme", label: "From acme-one", action: () => {} },
			{ category: "Acme", label: "Second row", action: () => {} },
		],
	});
}
`;

const SOURCE_TWO = `import { contribute } from "pi-gentle-shell-api";

export { contribute };

export function register(): void {
	contribute({
		id: "acme-two.panels",
		owner: "acme-two",
		contract: 1,
		rows: [{ category: "Acme", label: "From acme-two", action: () => {} }],
	});
	// One deliberate duplicate of acme-one's id: the box keeps the first value.
	contribute({
		id: "acme-one.rows",
		owner: "acme-one",
		contract: 1,
		rows: [{ category: "Acme", label: "Acme-two tried to replace", action: () => {} }],
	});
}
`;

const CONSUMER = `import { contribute } from "pi-gentle-shell-api";
import type { Contribution } from "pi-gentle-shell-api";
import { readContributions } from "pi-gentle-shell-api/reader";
import { forwardToShellApi } from "pi-gentle-shell-api/forward";

const contribution: Contribution = {
	id: "acme-one.typed",
	owner: "acme-one",
	contract: 1,
	rows: [{ category: "Acme", label: "Typed", action: () => {} }],
};

export function typedSurface(): number {
	contribute(contribution);
	const forwarded = forwardToShellApi({ addRows: () => () => {} });
	return readContributions().length + forwarded.unsupported.length;
}
`;

/**
 * `npm run` exports every npm config to the script's environment, and a
 * CLI-only option such as `allow-scripts` aborts a nested install. The scratch
 * project must see only its own manifest, so that inherited key is dropped.
 */
function cleanNpmEnv(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const key of Object.keys(env)) {
		if (key.toLowerCase() === "npm_config_allow_scripts") delete env[key];
	}
	return env;
}

function createProject(parent: string, name: string, tarball: string, source: string): Project {
	const root = join(parent, name);
	mkdirSync(join(root, "src"), { recursive: true });
	writeFileSync(join(root, "package.json"), pluginManifest(name, tarball));
	writeFileSync(join(root, "src", "index.ts"), source);
	execFileSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], {
		cwd: root,
		encoding: "utf8",
		env: cleanNpmEnv(),
	});
	return { name, root };
}

async function bundle(project: Project, outfile: string, external: string[] = []): Promise<void> {
	await build({
		entryPoints: [join(project.root, "src", "index.ts")],
		absWorkingDir: project.root,
		bundle: true,
		format: "esm",
		platform: "node",
		target: "node22",
		outfile,
		external,
		logLevel: "silent",
	});
}

const SPECIFIER_PATTERNS = [
	/\bfrom\s*["']([^"'\n]+)["']/g,
	/\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
	/\bimport\s*["']([^"'\n]+)["']/g,
	/\brequire\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
];

/** Every module specifier the bundle still names, across static and dynamic imports. */
function specifiers(code: string): string[] {
	const found: string[] = [];
	for (const pattern of SPECIFIER_PATTERNS) {
		for (const match of code.matchAll(pattern)) {
			const specifier = match[1];
			if (specifier !== undefined) found.push(specifier);
		}
	}
	return found;
}

function bundlePath(project: Project): string {
	return join(project.root, "dist", "index.js");
}

before(async () => {
	const root = mkdtempSync(join(tmpdir(), "pi-gentle-shell-api-packed-"));
	scratchRoot = root;
	assert.ok(existsSync(TSC), `the repository's typescript must exist at ${TSC}`);
	const packed = execFileSync("npm", ["pack", "--pack-destination", root, "--json", "--ignore-scripts"], {
		cwd: ROOT,
		encoding: "utf8",
	});
	const [tarball] = JSON.parse(packed) as PackOutput[];
	assert.ok(tarball !== undefined, "npm pack --json must report the tarball");
	const tarballPath = join(root, tarball.filename);
	const one = createProject(root, "acme-one", tarballPath, SOURCE_ONE);
	const two = createProject(root, "acme-two", tarballPath, SOURCE_TWO);
	await bundle(one, bundlePath(one));
	await bundle(two, bundlePath(two));
	writeFileSync(join(one.root, "consumer.ts"), CONSUMER);
	scratch = { root, tarball: tarballPath, packed: tarball, one, two };
});

after(() => {
	if (scratchRoot !== undefined) rmSync(scratchRoot, { recursive: true, force: true });
});

test("the packed tarball ships dist, package.json, README and LICENSE only, with no runtime dependency", () => {
	const paths = scratchDir().packed.files.map((file) => file.path);
	const outsideDist = paths.filter((path) => !path.startsWith("dist/")).sort();
	assert.deepEqual(outsideDist, [...ALLOWED_OUTSIDE_DIST].sort());
	const dist = paths.filter((path) => path.startsWith("dist/"));
	assert.ok(dist.length > 0, "the tarball must carry the built dist/");
	for (const path of dist) {
		assert.match(path, /^dist(?:\/[a-z-]+)*\/[a-z0-9-]+\.(?:js|d\.ts)$/, `unexpected file in dist/: ${path}`);
	}
	for (const prefix of FORBIDDEN_PREFIXES) {
		assert.ok(!paths.some((path) => path.startsWith(prefix)), `the tarball must not ship ${prefix}`);
	}
	const manifest = JSON.parse(
		execFileSync("tar", ["-xzOf", scratchDir().tarball, "package/package.json"], { encoding: "utf8" }),
	) as {
		dependencies?: Record<string, string>;
		exports?: Record<string, { types?: string; default?: string }>;
	};
	assert.deepEqual(Object.keys(manifest.dependencies ?? {}), [], "the packed package.json must declare no runtime dependency");
	// Every entry point the manifest advertises must be a file the tarball really carries: a
	// dangling `exports` path is exactly how `0.1.0` shipped a package with no code (L2).
	for (const [entry, targets] of Object.entries(manifest.exports ?? {})) {
		assert.ok(entry.startsWith("."), `${entry} must be a subpath entry`);
		for (const target of [targets.types, targets.default]) {
			assert.ok(target !== undefined, `${entry} must declare both a types and a default target`);
			assert.ok(
				paths.includes(target.replace(/^\.\//u, "")),
				`${entry} points at ${target}, which the tarball must ship`,
			);
		}
	}
	assert.ok("./bridge" in (manifest.exports ?? {}), "the host-side ./bridge entry must be exported");
});

test("both scratch plugins keep dependencies empty and bundle the contract inline", () => {
	for (const project of [scratchDir().one, scratchDir().two]) {
		const manifest = JSON.parse(readFileSync(join(project.root, "package.json"), "utf8")) as {
			dependencies: Record<string, string>;
			devDependencies: Record<string, string>;
		};
		assert.deepEqual(manifest.dependencies, {}, `${project.name} must keep dependencies: {}`);
		assert.ok(PACKAGE in manifest.devDependencies, `${project.name} must list the contract as a devDependency`);

		const code = readFileSync(bundlePath(project), "utf8");
		assert.ok(code.includes("gentle-pi.contributions/v1"), `${project.name}'s bundle must inline the contract box key`);
		const leaked = specifiers(code).filter((specifier) => specifier === PACKAGE || specifier.startsWith(`${PACKAGE}/`));
		assert.deepEqual(leaked, [], `${project.name}'s bundle must not keep a bare ${PACKAGE} specifier`);
		const nodeSpecifiers = specifiers(code).filter((specifier) => specifier.startsWith("node:"));
		assert.deepEqual(nodeSpecifiers, [], `${project.name}'s bundle must not pull a node: builtin`);

		const dryRun = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
			cwd: project.root,
			encoding: "utf8",
		});
		const [plugin] = JSON.parse(dryRun) as PackOutput[];
		assert.ok(plugin !== undefined);
		const shipped = plugin.files.map((file) => file.path);
		assert.ok(shipped.includes("dist/index.js"), `${project.name} must publish dist/index.js`);
		assert.deepEqual(
			shipped.filter((path) => path.includes("node_modules")),
			[],
			`${project.name} must not publish node_modules`,
		);
	}
});

test("contributions from two inlined bundles round-trip through the installed reader", async () => {
	const { one, two } = scratchDir();
	delete (globalThis as unknown as SymbolHolder)[CONTRIBUTIONS];

	const first = (await import(`${pathToFileURL(bundlePath(one)).href}?bundle=one`)) as PluginBundle;
	const second = (await import(`${pathToFileURL(bundlePath(two)).href}?bundle=two`)) as PluginBundle;
	assert.equal(typeof first.contribute, "function", "the bundle must expose the inlined contribute()");
	assert.equal(typeof second.contribute, "function");
	assert.notEqual(first.contribute, second.contribute, "each inlined bundle holds its own contribute function");

	first.register();
	second.register();

	const readerPath = join(one.root, "node_modules", PACKAGE, "dist", "reader.js");
	const reader = (await import(pathToFileURL(readerPath).href)) as {
		contributionSlot(): Map<string, Contribution>;
		readContributions(): Contribution[];
		readContributionReport(): { skipped: { id: string; code: string }[] };
	};
	const contributions = reader.readContributions();
	assert.deepEqual(
		contributions.map((contribution) => contribution.id),
		["acme-one.rows", "acme-two.panels"],
		"both bundles must meet in one box, in insertion order",
	);
	const rows = contributions[0]?.rows ?? [];
	assert.deepEqual(
		rows.map((row) => row.label),
		["From acme-one", "Second row"],
		"the duplicate must be refused: the first contribution wins",
	);
	const report = reader.readContributionReport();
	const duplicates = report.skipped.filter((issue) => issue.code === "duplicate-id");
	assert.equal(duplicates.length, 1, "exactly one duplicate-id must be reported");
	assert.equal(duplicates[0]?.id, "acme-one.rows");
	const box = (globalThis as unknown as SymbolHolder)[CONTRIBUTIONS];
	assert.equal(box, reader.contributionSlot(), "the installed reader must share the box the bundles wrote");
	assert.equal(reader.contributionSlot().size, 2, "the box holds one entry per distinct id");
});

test("a strict consumer type-checks against the emitted declarations", () => {
	const consumer = join(scratchDir().one.root, "consumer.ts");
	const result = spawnSync(
		process.execPath,
		[
			TSC,
			"--noEmit",
			"--strict",
			"--module",
			"nodenext",
			"--moduleResolution",
			"nodenext",
			"--target",
			"es2022",
			"--skipLibCheck",
			"false",
			consumer,
		],
		{ cwd: scratchDir().one.root, encoding: "utf8" },
	);
	assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

test("the scanner catches a bare specifier when the package stays external", async () => {
	const { one } = scratchDir();
	const outfile = join(scratchDir().root, "negative", "index.js");
	await bundle(one, outfile, [PACKAGE]);
	const leaked = specifiers(readFileSync(outfile, "utf8")).filter(
		(specifier) => specifier === PACKAGE || specifier.startsWith(`${PACKAGE}/`),
	);
	assert.deepEqual(leaked, [PACKAGE], "an external package must leave one bare specifier the scanner reports");
});
