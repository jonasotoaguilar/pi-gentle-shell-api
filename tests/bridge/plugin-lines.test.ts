// The INTEGRATIONS line: exactly one footer row per owner that registers with this shell API.
//
// Ported from `odd-worktree/tests/shell-api/plugin-integration-lines.test.ts` (12e9b9a). The oracle
// proved attribution by writing real plugin modules into temporary packages and reading their stack
// frames and `package.json` walks. That machinery is deliberately GONE in v2: the owner is declared
// once (`createShellApi({ owner })`), so nothing is inferred (S4). What is ported is the behaviour the
// line has — one row per plugin, one key, `ready`/`degraded`, the derived name, the explicit name, the
// host's own filters, `setStatus` containment, paint on session start and clear on shutdown — now
// driven by the contract's owner report instead of a stack walk.
//
// The oracle assertions that need the session entry (`session_start`/`session_shutdown` handlers) and
// the ones that need a backend (the sidebar rail, card styles) belong to T24a and their units.
//
// Collisions the original did not handle, added here (S5):
// - two owners declaring the SAME line name: two rows, the loser's text carries its owner;
// - the same owner re-registering: one row, the same key, repainted in place, never a second entry.
//
// The footer is a FAKE, and that is the whole of Pi's contract here: `setStatus(key, text?)` stores one
// opaque string. Verified against the host checkout
// (`/home/sv-home/.pi/agent/git/github.com/Gentleman-Programming/gentle-shell`):
// `extensions/gentle-shell.ts:383-386` reads that map with `footerData.getExtensionStatuses()`, drops
// `gentle-fast` and `gentle-jobs`, and sorts by key; `lib/shell-bar.ts:299-305` renders every remaining
// value as one Integrations row. So the text is opaque, and only the KEY is this package's business.

import assert from "node:assert/strict";
import test from "node:test";

import {
	HOST_OWN_STATUS_KEYS,
	PLUGIN_LINE_PREFIX,
	clearPluginStatus,
	derivePluginName,
	getPluginLineReport,
	installPluginStatus,
	refreshPluginLines,
	resetPluginLinesForTests,
} from "../../src/bridge/plugin-lines.ts";
import { rowNameProblem } from "../../src/bridge/row-names.ts";
import { CONTRACT_VERSION, createShellApi, registerRows } from "../../src/contract/index.ts";
import type { RowProviderInput, ShellApi } from "../../src/contract/types.ts";

const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const PLUGIN_LINES = Symbol.for("gentle-pi.shell-api/v2/bridge/plugin-lines");

const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

interface FakeFooter {
	ui: { setStatus(key: string, text?: string): void };
	statuses: Map<string, string>;
	calls: Array<{ key: string; text?: string }>;
}

/** The whole of the host's footer contract: one opaque string per key, `undefined` clears it. */
const fakeFooter = (initial: Record<string, string> = {}): FakeFooter => {
	const statuses = new Map<string, string>(Object.entries(initial));
	const calls: Array<{ key: string; text?: string }> = [];
	return {
		statuses,
		calls,
		ui: {
			setStatus(key, text) {
				calls.push({ key, text });
				if (text === undefined) statuses.delete(key);
				else statuses.set(key, text);
			},
		},
	};
};

/** A plugin handle, declared once, exactly as a consumer gets it. */
const api = (owner: string): ShellApi => createShellApi({ owner, contract: CONTRACT_VERSION });

const provider = (id: string, extra: Partial<RowProviderInput> = {}): RowProviderInput => ({
	id,
	page: { host: "Cards" },
	rows: () => [],
	...extra,
});

/** The line texts, sorted, so an assertion never depends on map insertion order. */
const texts = (footer: FakeFooter): string[] => [...footer.statuses.values()].sort();

test.beforeEach(() => {
	delete holder()[REGISTRY];
	resetPluginLinesForTests();
});

// ---------------------------------------------------------------------------------------------
// One owner, one row
// ---------------------------------------------------------------------------------------------

test("an owner's registrations paint exactly one line, under a key of its own", () => {
	const shell = api("acme-tools");
	shell.rows.register(provider("acme.one"));
	shell.rows.register(provider("acme.two"));

	const footer = fakeFooter();
	assert.equal(installPluginStatus(footer.ui), true, "a footer with setStatus is the installed case");

	assert.equal(footer.statuses.size, 1, "two registrations, one footer entry");
	assert.deepEqual(texts(footer), ["Acme tools · ready"]);
	const record = getPluginLineReport().plugins[0];
	assert.equal(record?.owner, "acme-tools");
	assert.deepEqual(record?.accepted, { rows: 2 }, "the report counts the owner's registrations");
	assert.equal(record?.line, "set");
});

test("a plugin that registered before any ui existed gets its line on session_start", () => {
	const shell = api("acme-tools");
	shell.rows.register(provider("acme.one"));

	assert.equal(getPluginLineReport().availability, "not-armed", "no ui yet, so nothing is painted");
	const record = getPluginLineReport().plugins[0];
	assert.equal(record?.line, "not-set");
	assert.match(record?.reason ?? "", /no ui yet/u);

	const footer = fakeFooter();
	installPluginStatus(footer.ui);

	assert.deepEqual(texts(footer), ["Acme tools · ready"], "the line is painted when the ui arrives");
	assert.equal(getPluginLineReport().availability, "installed");
});

test("a registration after the session started paints on the next refresh, once", () => {
	const footer = fakeFooter();
	installPluginStatus(footer.ui);

	const shell = api("acme-tools");
	shell.rows.register(provider("acme.one"));
	assert.equal(footer.statuses.size, 0, "nothing paints itself: the host refreshes the line");

	refreshPluginLines();
	refreshPluginLines();

	assert.deepEqual(texts(footer), ["Acme tools · ready"]);
	assert.equal(footer.calls.length, 1, "an unchanged line costs no host call, and no frame");
});

// ---------------------------------------------------------------------------------------------
// The derived name
// ---------------------------------------------------------------------------------------------

test("the derived name is cleaned of separators, clamped to three words, and always conforms", () => {
	assert.equal(derivePluginName("acme-tools"), "Acme tools");
	assert.equal(derivePluginName("a-b-c-d-e"), "A b c");
	assert.equal(derivePluginName("gentle.shell.kit"), "Gentle shell kit");
	assert.equal(derivePluginName("!!!"), undefined, "nothing usable is left, so nothing is invented");
	for (const owner of ["acme-tools", "gentle.shell.kit", "a_b-c.d", "x"]) {
		const derived = derivePluginName(owner);
		assert.ok(derived !== undefined);
		assert.equal(rowNameProblem(derived), undefined, `"${derived}" must satisfy the shape rule`);
	}
});

test("an owner string with no usable words gets no line, and the report says why", () => {
	// Reachable through the contract's own surface: an owner the handle would refuse still gets its
	// refusal recorded, so the line is reported and nothing is invented from the string.
	registerRows("---", provider("odd.rows"));

	const footer = fakeFooter();
	installPluginStatus(footer.ui);

	assert.equal(footer.statuses.size, 0, "a name that cannot exist is never shown");
	const record = getPluginLineReport().plugins[0];
	assert.equal(record?.name, undefined);
	assert.equal(record?.line, "not-set");
	assert.match(record?.reason ?? "", /no usable words/u);
});

// ---------------------------------------------------------------------------------------------
// The explicit name
// ---------------------------------------------------------------------------------------------

test("an explicit name on a registration names the line, whatever surface declared it", () => {
	api("acme-tools").rows.register(provider("acme.rows", { name: "Bash card" }));

	const footer = fakeFooter();
	installPluginStatus(footer.ui);

	assert.deepEqual(texts(footer), ["Bash card · ready"]);
	const record = getPluginLineReport().plugins[0];
	assert.equal(record?.name, "Bash card");
	assert.equal(record?.nameSource, "explicit");
});

test("repeating the same name from the same owner is inheritance, not a conflict", () => {
	const shell = api("acme-tools");
	shell.rows.register(provider("acme.rows", { name: "Bash card" }));
	shell.sections.register({ id: "acme.section", title: "Loon", name: "Bash card", lines: () => [] });

	const footer = fakeFooter();
	installPluginStatus(footer.ui);

	assert.deepEqual(texts(footer), ["Bash card · ready"]);
	assert.equal(footer.statuses.size, 1, "one owner still means one row");
	const record = getPluginLineReport().plugins[0];
	assert.deepEqual(record?.nameConflicts, [], "the same owner naming his own shell is not a collision");
	assert.deepEqual(record?.refused, []);
	assert.deepEqual(record?.accepted, { rows: 1, sections: 1 });
});

test("an explicit name the contract refuses is reported, and the derived name is what the line reads", () => {
	api("acme-tools").rows.register(provider("acme.rows", { name: "" }));

	const footer = fakeFooter();
	installPluginStatus(footer.ui);

	assert.deepEqual(texts(footer), ["Acme tools · degraded"], "a refused registration degrades the line");
	const record = getPluginLineReport().plugins[0];
	assert.equal(record?.status, "degraded");
	assert.equal(record?.refused[0]?.code, "invalid-name");
	assert.equal(record?.name, "Acme tools", "an unusable name is never shown");
});

// ---------------------------------------------------------------------------------------------
// Collision: two owners, the same line name (the original left this unguarded)
// ---------------------------------------------------------------------------------------------

test("two owners declaring the same line name get two rows, and the later one carries its owner", () => {
	api("app").rows.register(provider("app.rows", { name: "Worktrees" }));
	api("comments").rows.register(provider("comments.rows", { name: "Worktrees" }));

	const footer = fakeFooter();
	installPluginStatus(footer.ui);

	assert.equal(footer.statuses.size, 2, "two plugins are two rows, never one merged row");
	assert.equal(new Set(footer.statuses.keys()).size, 2, "and two keys");
	assert.deepEqual(texts(footer), ["Worktrees · comments · ready", "Worktrees · ready"]);

	const records = getPluginLineReport().plugins;
	assert.deepEqual(
		records.map((record) => [record.owner, record.name, record.display]),
		[
			["app", "Worktrees", "Worktrees"],
			["comments", "Worktrees", "Worktrees · comments"],
		],
		"the keeper sorts first by owner, so a reload cannot move the suffix",
	);
	for (const record of records) {
		assert.equal(record.nameConflicts.length, 1, "both owners see the collision the contract recorded");
		assert.equal(record.nameConflicts[0]?.keeper, "app");
		assert.equal(record.nameConflicts[0]?.claimant, "comments");
	}
});

test("two owners deriving the same name from different owners are still told apart", () => {
	api("acme-tools").rows.register(provider("acme.rows"));
	api("acme_tools").rows.register(provider("other.rows"));

	const footer = fakeFooter();
	installPluginStatus(footer.ui);

	assert.deepEqual(
		texts(footer),
		["Acme tools · acme_tools · ready", "Acme tools · ready"],
		"a derived name collides exactly like a declared one",
	);
});

test("a later registration names an owner whose first one left it unnamed", () => {
	const footer = fakeFooter();
	installPluginStatus(footer.ui);

	const shell = api("acme-tools");
	shell.rows.register(provider("acme.rows"));
	refreshPluginLines();
	assert.deepEqual(texts(footer), ["Acme tools · ready"], "the derived name is what an unnamed owner reads");

	shell.sections.register({ id: "acme.section", title: "Loon", name: "Bash card", lines: () => [] });
	refreshPluginLines();

	assert.deepEqual(texts(footer), ["Bash card · ready"], "one identity, still one row, now named");
	assert.equal(footer.statuses.size, 1);
	const record = getPluginLineReport().plugins[0];
	assert.equal(record?.nameSource, "explicit");
	assert.deepEqual(record?.accepted, { rows: 1, sections: 1 });
});

// ---------------------------------------------------------------------------------------------
// Collision: the same owner re-registering (replace in place, never duplicate)
// ---------------------------------------------------------------------------------------------

test("the same owner re-registering keeps one row: same key, repainted in place, no duplicate", () => {
	const footer = fakeFooter();
	installPluginStatus(footer.ui);

	const shell = api("acme-tools");
	shell.rows.register(provider("acme.rows"));
	refreshPluginLines();
	shell.rows.register(provider("acme.rows", { name: "Bash card" }));
	refreshPluginLines();

	assert.equal(footer.statuses.size, 1, "one owner, one row, however many times it registers");
	assert.deepEqual(texts(footer), ["Bash card · ready"]);
	assert.equal(new Set(footer.calls.map((call) => call.key)).size, 1, "every repaint uses the same key");
	assert.deepEqual(
		footer.calls.map((call) => call.text),
		["Acme tools · ready", "Bash card · ready"],
		"the same key was updated, never a second row added",
	);
	const record = getPluginLineReport().plugins[0];
	assert.deepEqual(record?.accepted, { rows: 2 });
	assert.deepEqual(record?.replaced, [{ surface: "rows", key: "acme.rows" }], "the replacement is reported");
});

// ---------------------------------------------------------------------------------------------
// A refusal degrades the SAME key
// ---------------------------------------------------------------------------------------------

test("a refused registration repaints the same key as degraded, naming the refused item", () => {
	const shell = api("acme-tools");
	shell.rows.register(provider("acme.one"));

	const footer = fakeFooter();
	installPluginStatus(footer.ui);

	shell.rows.register(provider(""));
	refreshPluginLines();

	assert.equal(footer.statuses.size, 1, "still one row");
	assert.deepEqual(texts(footer), ["Acme tools · degraded"]);
	assert.equal(new Set(footer.calls.map((call) => call.key)).size, 1, "the same key was reused");
	assert.deepEqual(
		footer.calls.map((call) => call.text),
		["Acme tools · ready", "Acme tools · degraded"],
		"the unchanged registration cost no repaint; the change repainted the same key",
	);
	const record = getPluginLineReport().plugins[0];
	assert.equal(record?.status, "degraded");
	assert.equal(record?.refused[0]?.code, "invalid-id");
});

test("an owner whose only registration was refused still gets one degraded row", () => {
	api("acme-tools").rows.register(provider(""));

	const footer = fakeFooter();
	installPluginStatus(footer.ui);

	assert.deepEqual(texts(footer), ["Acme tools · degraded"], "a refusal is never silent");
	const record = getPluginLineReport().plugins[0];
	assert.deepEqual(record?.accepted, {}, "nothing was accepted, and the owner is still reported");
	assert.equal(record?.refused[0]?.code, "invalid-id");
});

// ---------------------------------------------------------------------------------------------
// The host's own keys, and the host's own filters
// ---------------------------------------------------------------------------------------------

test("the line is disjoint from the host's own status keys, and survives the host's filter once", () => {
	// The host's own statuses, including the four keys its Integrations list never shows
	// (`extensions/gentle-shell.ts:383-386`).
	const footer = fakeFooter({
		"gentle-pi": "🧠 gentle-pi · ready",
		"gentle:mode": "Permissions: edit",
		"gentle:yolo": "YOLO — edit",
		"gentle-jobs": "2 jobs",
		"gentle-fast": "fast",
	});
	installPluginStatus(footer.ui);
	api("acme-tools").rows.register(provider("acme.rows"));
	refreshPluginLines();

	const own = getPluginLineReport().plugins[0]?.key;
	assert.ok(own !== undefined);
	assert.ok(own.startsWith(PLUGIN_LINE_PREFIX), "the key names this package, so no host key can match it");
	assert.equal(HOST_OWN_STATUS_KEYS.includes(own), false);

	// The host's own filter, read as it reads the map.
	const integrations = [...footer.statuses.entries()]
		.filter(([key]) => key !== "gentle-fast" && key !== "gentle-jobs")
		.sort(([left], [right]) => left.localeCompare(right))
		.filter(([key]) => key !== "gentle:mode" && key !== "gentle:yolo")
		.map(([, text]) => text);

	assert.equal(integrations.filter((text) => text === "🧠 gentle-pi · ready").length, 1, "the host's own row is untouched");
	assert.equal(integrations.filter((text) => text === "Acme tools · ready").length, 1, "the plugin row is shown exactly once");
});

// ---------------------------------------------------------------------------------------------
// Shutdown, and a ui that cannot paint
// ---------------------------------------------------------------------------------------------

test("clearing the lines removes exactly the keys this package painted", () => {
	const footer = fakeFooter({ "gentle-pi": "🧠 gentle-pi · ready" });
	installPluginStatus(footer.ui);
	api("acme-tools").rows.register(provider("acme.rows"));
	refreshPluginLines();

	const own = getPluginLineReport().plugins[0]?.key;
	clearPluginStatus();

	assert.deepEqual([...footer.statuses.keys()], ["gentle-pi"], "a stranger's row is never cleared");
	assert.deepEqual(footer.calls.at(-1), { key: own, text: undefined });
	assert.equal(getPluginLineReport().plugins[0]?.line, "cleared");

	clearPluginStatus();
	assert.equal(footer.calls.at(-1)?.text, undefined, "a second clear finds nothing left to clear");
	assert.equal(footer.calls.length, 2, "and asks the host for nothing");
});

test("a setStatus that throws is contained and reported, not thrown at the plugin", () => {
	api("acme-tools").rows.register(provider("acme.rows"));

	assert.doesNotThrow(() =>
		installPluginStatus({
			setStatus() {
				throw new Error("footer is gone");
			},
		}),
	);

	const report = getPluginLineReport();
	assert.equal(report.availability, "installed", "the surface exists; painting it failed");
	const record = report.plugins[0];
	assert.equal(record?.line, "not-set");
	assert.match(record?.reason ?? "", /footer is gone/u);
});

test("a ui without setStatus is a reported no-op, never a throw", () => {
	api("acme-tools").rows.register(provider("acme.rows"));

	assert.equal(installPluginStatus({ notify() {} }), false);
	assert.equal(getPluginLineReport().availability, "unavailable");
	assert.match(getPluginLineReport().reason ?? "", /setStatus/u);

	assert.equal(installPluginStatus(undefined), false);
	assert.match(getPluginLineReport().reason ?? "", /ctx\.ui is missing/u);
});

// ---------------------------------------------------------------------------------------------
// The state is process-global, like every other piece of bridge state
// ---------------------------------------------------------------------------------------------

test("the line state lives on a process-global slot, never module scope", () => {
	const footer = fakeFooter();
	installPluginStatus(footer.ui);
	api("acme-tools").rows.register(provider("acme.rows"));
	refreshPluginLines();

	assert.ok(holder()[PLUGIN_LINES] !== undefined, "a second evaluated copy must read the same state");
});

test("two evaluated copies paint one line, not two", async () => {
	const specifier = "../../src/bridge/plugin-lines.ts?second-copy";
	const copy: typeof import("../../src/bridge/plugin-lines.ts") = await import(specifier);

	const shell = api("acme-tools");
	shell.rows.register(provider("acme.rows"));
	const footer = fakeFooter();
	installPluginStatus(footer.ui);

	copy.refreshPluginLines();

	assert.deepEqual(texts(footer), ["Acme tools · ready"]);
	assert.equal(footer.calls.length, 1, "the copy sees the text already painted, so it adds no call");
	assert.deepEqual(
		copy.getPluginLineReport().plugins.map((record) => record.owner),
		["acme-tools"],
		"and the copy reports the same plugin",
	);
});

test("a reader cannot rewrite the report it was handed", () => {
	api("acme-tools").rows.register(provider(""));
	installPluginStatus(fakeFooter().ui);

	const first = getPluginLineReport();
	const mutable = first as unknown as { plugins: Array<{ status: string; refused: unknown[] }> };
	const record = mutable.plugins[0];
	assert.ok(record !== undefined);
	record.status = "ready";
	record.refused.length = 0;

	const second = getPluginLineReport();
	assert.equal(second.plugins[0]?.status, "degraded");
	assert.equal(second.plugins[0]?.refused.length, 1);
});
