// T6 / S2, S5: one store file per owner, and no way for a second party to name it.
//
// The original shell api took the file name from a `pluginId` the caller passed
// to `createStore`, so two plugins that picked the same id shared one file and
// overwrote each other's keys in silence. Here the owner is declared once, the
// file is derived from it, and this module re-validates the owner with the same
// rule `createShellApi` applies, so no string a caller passes can address
// another owner's file.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createStoreSurface } from "../../src/contract/store.ts";

const OWNER = "acme-workspace";

/** A config home for one test, removed when that test ends. */
function scratch(t: TestContext): string {
	const root = mkdtempSync(join(tmpdir(), "pi-gentle-shell-contract-store-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	return root;
}

/** The directory the store owns inside a config home. */
function storeDirectory(configHome: string): string {
	return join(configHome, "gentle-shell");
}

/** The one file an owner gets: `<configHome>/gentle-shell/<owner>.json`. */
function documentPath(configHome: string, owner: string): string {
	return join(storeDirectory(configHome), `${owner}.json`);
}

/** Write a document the store did not produce, the way an older or a broken writer would. */
function writeDocument(configHome: string, owner: string, document: unknown): void {
	mkdirSync(storeDirectory(configHome), { recursive: true });
	writeFileSync(documentPath(configHome, owner), JSON.stringify(document), "utf8");
}

function readDocument(configHome: string, owner: string): unknown {
	return JSON.parse(readFileSync(documentPath(configHome, owner), "utf8")) as unknown;
}

test("one file per owner: two owners never see each other's keys", (t) => {
	const configHome = scratch(t);
	const app = createStoreSurface(OWNER, { configHome });
	const comments = createStoreSurface("acme-comments", { configHome });

	assert.equal(app.path, documentPath(configHome, OWNER));
	assert.equal(comments.path, documentPath(configHome, "acme-comments"));
	assert.notEqual(app.path, comments.path, "two owners can never share one file");

	app.set("theme", "dark");
	comments.set("theme", "light");
	app.set("only-app", 1);

	assert.equal(app.get("theme", "unset"), "dark");
	assert.equal(comments.get("theme", "unset"), "light", "the same key is owner-local, so each owner keeps his own value");
	assert.equal(comments.get("only-app", 0), 0, "one owner's key is not readable by another");
	assert.ok(existsSync(documentPath(configHome, OWNER)));
	assert.ok(existsSync(documentPath(configHome, "acme-comments")));
	assert.deepEqual(
		readdirSync(storeDirectory(configHome)).sort(),
		["acme-comments.json", `${OWNER}.json`],
		"one file per owner, nothing else",
	);
	assert.deepEqual(app.problems(), []);
	assert.deepEqual(comments.problems(), []);
});

test("the document is schema 1 with a values envelope, and a write keeps the owner's other keys", (t) => {
	const configHome = scratch(t);
	const store = createStoreSurface(OWNER, { configHome });

	store.set("theme", "dark");
	store.set("columns", 3);

	assert.deepEqual(readDocument(configHome, OWNER), { schemaVersion: 1, values: { theme: "dark", columns: 3 } });
	assert.equal(store.get("theme", "unset"), "dark");
	assert.equal(store.get("columns", 0), 3);
	assert.equal(store.get("missing", "fallback"), "fallback", "an absent key reads as the caller's fallback");
});

test("the config home comes from the option, then GENTLE_PI_CONFIG_HOME, then the home directory", (t) => {
	const configHome = scratch(t);
	const previous = process.env.GENTLE_PI_CONFIG_HOME;
	t.after(() => {
		if (previous === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
		else process.env.GENTLE_PI_CONFIG_HOME = previous;
	});

	process.env.GENTLE_PI_CONFIG_HOME = join(configHome, "from-env");
	assert.equal(
		createStoreSurface(OWNER).path,
		documentPath(join(configHome, "from-env"), OWNER),
		"the original's env var names the config home when no option is given",
	);
	assert.equal(
		createStoreSurface(OWNER, { configHome: join(configHome, "from-option") }).path,
		documentPath(join(configHome, "from-option"), OWNER),
		"the option wins over the environment",
	);

	delete process.env.GENTLE_PI_CONFIG_HOME;
	assert.equal(
		createStoreSurface(OWNER).path,
		join(homedir(), ".pi", "gentle-ai", "gentle-shell", `${OWNER}.json`),
		"with neither, the config home is the host's default",
	);
});

test("a hostile owner is refused before any file outside the store directory is read or written", (t) => {
	const configHome = scratch(t);
	mkdirSync(storeDirectory(configHome), { recursive: true });
	const victimPath = join(configHome, "victim.json");
	const victim = JSON.stringify({ schemaVersion: 1, values: { stolen: true } });
	writeFileSync(victimPath, victim, "utf8");

	for (const owner of ["../victim", "..", "../../etc/passwd", "app/other", "app\\other", "", ".", "APP"]) {
		assert.throws(
			() => createStoreSurface(owner, { configHome }),
			/invalid shell api owner/,
			`the owner ${JSON.stringify(owner)} must be refused`,
		);
	}
	assert.equal(readFileSync(victimPath, "utf8"), victim, "nothing outside the store directory was written");
	assert.deepEqual(readdirSync(storeDirectory(configHome)), [], "and nothing was created inside it either");
});

test("a corrupt file is reported and reads continue from empty defaults", (t) => {
	const configHome = scratch(t);
	mkdirSync(storeDirectory(configHome), { recursive: true });
	writeFileSync(documentPath(configHome, OWNER), "{ not json", "utf8");
	const store = createStoreSurface(OWNER, { configHome });

	assert.equal(store.get("theme", "light"), "light");
	assert.deepEqual(
		store.problems().map((problem) => problem.kind),
		["invalid-json"],
	);
	assert.equal(store.get("theme", "light"), "light", "a second read still does not throw");
	assert.deepEqual(
		store.problems().map((problem) => problem.kind),
		["invalid-json"],
		"one record per problem, however many reads report it",
	);

	store.set("theme", "dark");
	assert.deepEqual(store.problems(), [], "a successful write repairs the file and clears the record");
	assert.deepEqual(
		readDocument(configHome, OWNER),
		{ schemaVersion: 1, values: { theme: "dark" } },
		"a payload that could not be read is not carried into the write",
	);
});

test("an unsupported schemaVersion is reported and never served", (t) => {
	const configHome = scratch(t);
	writeDocument(configHome, OWNER, { schemaVersion: 2, values: { theme: "dark", kept: 1 } });
	const store = createStoreSurface(OWNER, { configHome });

	assert.equal(store.get("theme", "light"), "light", "a future payload is not served as if it were schema 1");
	assert.equal(store.get("kept", 0), 0);
	assert.deepEqual(
		store.problems().map((problem) => problem.kind),
		["unsupported-schema-version"],
	);

	store.set("theme", "dark");
	assert.deepEqual(
		readDocument(configHome, OWNER),
		{ schemaVersion: 1, values: { theme: "dark" } },
		"the write re-labels nothing it could not interpret",
	);
});

test("a non-object values payload is reported and reads fall back", (t) => {
	const configHome = scratch(t);
	mkdirSync(storeDirectory(configHome), { recursive: true });
	const store = createStoreSurface(OWNER, { configHome });

	for (const values of [5, [], "theme", null]) {
		writeFileSync(documentPath(configHome, OWNER), JSON.stringify({ schemaVersion: 1, values }), "utf8");
		assert.equal(store.get("theme", "light"), "light", `values: ${JSON.stringify(values)} must not be served`);
	}
	assert.deepEqual(
		store.problems().map((problem) => problem.kind),
		["not-an-object"],
		"every one of them is reported, and the record does not repeat itself",
	);
});

test("a value that cannot be serialised is refused and the previous value is kept", (t) => {
	const configHome = scratch(t);
	const store = createStoreSurface(OWNER, { configHome });
	store.set("theme", "dark");

	const circular: Record<string, unknown> = {};
	circular.self = circular;
	store.set("theme", circular);
	assert.equal(store.get("theme", "unset"), "dark", "the refused write changed nothing");
	assert.deepEqual(
		store.problems().map((problem) => [problem.kind, problem.key]),
		[["not-serialisable", "theme"]],
	);
	assert.deepEqual(
		readDocument(configHome, OWNER),
		{ schemaVersion: 1, values: { theme: "dark" } },
		"the file on disk still holds the previous value",
	);

	store.set("render", () => {});
	assert.deepEqual(
		store.problems().map((problem) => [problem.kind, problem.key]),
		[
			["not-serialisable", "theme"],
			["not-serialisable", "render"],
		],
		"a function serialises to undefined, so it is refused too",
	);
});

test("a write is atomic and leaves no temporary file behind", (t) => {
	const configHome = scratch(t);
	const store = createStoreSurface(OWNER, { configHome });

	store.set("theme", "dark");
	assert.deepEqual(readdirSync(storeDirectory(configHome)), [`${OWNER}.json`], "no .tmp survives a successful write");
	assert.deepEqual(store.problems(), []);

	// A rename that cannot land must clean up after itself: the target is a directory here.
	rmSync(documentPath(configHome, OWNER));
	mkdirSync(documentPath(configHome, OWNER));
	store.set("theme", "light");
	assert.deepEqual(readdirSync(storeDirectory(configHome)), [`${OWNER}.json`], "no .tmp survives a failed rename");
	assert.deepEqual(
		store.problems().map((problem) => problem.kind),
		["write-failed"],
	);
});

test("a second surface on the same owner and directory sees the first one's write", (t) => {
	const configHome = scratch(t);
	const first = createStoreSurface(OWNER, { configHome });
	const second = createStoreSurface(OWNER, { configHome });

	// Nothing is cached between calls: every read goes to the file, so there is no
	// in-memory cache that has to be disabled before the second surface is trusted.
	first.set("theme", "dark");
	assert.equal(second.get("theme", "unset"), "dark");
	second.set("theme", "light");
	assert.equal(first.get("theme", "unset"), "light", "the last writer wins, exactly as two processes would");
});

test("a store handle exposes only its own owner's file", (t) => {
	const configHome = scratch(t);
	const store = createStoreSurface(OWNER, { configHome });

	assert.equal(store.owner, OWNER);
	assert.deepEqual(
		Object.keys(store).sort(),
		["get", "owner", "path", "problems", "set"],
		"no accessor takes another owner's name",
	);
});
