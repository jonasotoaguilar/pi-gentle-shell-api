// The config home the bridge and its stores read.
//
// Ported from `odd-worktree/tests/shell-api/config.test.ts` (12e9b9a). The v2 package has ONE config
// rule (`src/contract/store.ts`), so this module wraps it instead of carrying a second resolver with
// its own tilde and relative-path rules; the oracle's tilde/cwd assertions are therefore not ported
// (listed in the T14 report). The directory is `gentle-shell`, the contract's store directory.

import assert from "node:assert/strict";
import { homedir } from "node:os";
import test from "node:test";

import {
	getConfigHome,
	getShellApiConfigHome,
	resolveConfigHome,
	resolveShellApiConfigHome,
} from "../../src/bridge/config.ts";

const HOME = "/home/tester";

test("GENTLE_PI_CONFIG_HOME set is used verbatim", () => {
	assert.equal(resolveConfigHome({ env: { GENTLE_PI_CONFIG_HOME: "/srv/gentle" }, homeDir: HOME }), "/srv/gentle");
});

test("unset GENTLE_PI_CONFIG_HOME falls back to <home>/.pi/gentle-ai", () => {
	assert.equal(resolveConfigHome({ env: {}, homeDir: HOME }), `${HOME}/.pi/gentle-ai`);
});

test("empty GENTLE_PI_CONFIG_HOME falls back to the default", () => {
	assert.equal(resolveConfigHome({ env: { GENTLE_PI_CONFIG_HOME: "" }, homeDir: HOME }), `${HOME}/.pi/gentle-ai`);
});

test("a configured value is used as given, which is the contract store's one rule", () => {
	assert.equal(
		resolveConfigHome({ env: { GENTLE_PI_CONFIG_HOME: "/srv/./gentle//../gentle/" }, homeDir: HOME }),
		"/srv/./gentle//../gentle/",
		"normalization is the host's business, not a second resolver's (the oracle normalized here)",
	);
});

test("the shell api directory is <config home>/gentle-shell, the contract's store directory", () => {
	assert.equal(resolveShellApiConfigHome("/srv/gentle"), "/srv/gentle/gentle-shell");
	assert.equal(
		resolveShellApiConfigHome("/srv/gentle/"),
		"/srv/gentle/gentle-shell",
		"a trailing separator must not produce a doubled separator",
	);
});

test("getConfigHome reads the process environment; getShellApiConfigHome appends the store dir", () => {
	const restore = process.env.GENTLE_PI_CONFIG_HOME;
	try {
		process.env.GENTLE_PI_CONFIG_HOME = "/srv/from-env";
		assert.equal(getConfigHome(), "/srv/from-env");
		assert.equal(getShellApiConfigHome(), "/srv/from-env/gentle-shell");
		delete process.env.GENTLE_PI_CONFIG_HOME;
		assert.equal(getConfigHome(), `${homedir()}/.pi/gentle-ai`);
		assert.equal(getShellApiConfigHome(), `${homedir()}/.pi/gentle-ai/gentle-shell`);
	} finally {
		if (restore === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
		else process.env.GENTLE_PI_CONFIG_HOME = restore;
	}
});
