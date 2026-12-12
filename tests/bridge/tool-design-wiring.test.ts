// T22 / S2, S5, S8: the bridge half of tool designs — the resolver, the post-construction adoption
// pass, and the `Cards` rows that let a user pick a value.
//
// Ported from `odd-worktree/tests/shell-api/tool-designs.test.ts`, `tool-design-chain.test.ts` and
// `tool-design-rows.test.ts` (12e9b9a), adapted to the v2 contract. What the contract forces is the
// driver, not the behaviour:
// - a design is `(owner, id)` on a LINE, so the rows read `toolDesignLines()` and the switch is the
//   contract's `(scope, line)` pair — never a second index of the bridge's own;
// - the label a human reads on the switch is guarded by the contract (`duplicate-value`), and a
//   tool's unscoped claim by `duplicate-claim`, so the rows tests assert what the SELECTOR projects
//   after a refused registration instead of re-deriving the rules here;
// - the persisted selection is read through the contract's one seam (`setSelectionStore`), which the
//   bridge fills with its own store file, so the menu, the resolver and the adoption pass cannot
//   disagree about what the user picked.
//
// The collision case the original did not handle is asserted here: two owners reusing one
// `(line, id)` are two VALUES of one switch, and only the same owner's re-registration replaces.
//
// Host coupling re-verified against the Gentle Shell checkout (the oracle's citations had drifted):
// - `pi.registerToolRenderer(resolver)` — `dist/core/extensions/types.d.ts:1324`, resolver type
//   `:566`, composed in extension load order (`dist/core/extensions/runner.js:558`) and appended
//   only (`dist/core/extensions/loader.js:304-305`);
// - Gentle Shell's quiet bash resolver answers `bash` WITHOUT calling `next()` while `Card content`
//   is `minimal` (`extensions/quiet-tools.ts:901-903`) — the reason the adoption path exists;
// - a constructed card carries `toolName` and `toolDefinition`, and `invalidate()` rebuilds the
//   stored renderers through `updateDisplay()`
//   (`dist/modes/interactive/components/tool-execution.js:37-45,164-166,212-247`);
// - the renderers Pi hands a resolver are `renderCall(args, theme, context)` /
//   `renderResult(result, options, theme, context)`, and the context carries `args`
//   (`tool-execution.js:232-243,251-258`, context built at `:76-90`);
// - the `Cards` category and its one-line setting shape — `extensions/gentle-shell.ts:3632,3648-3649`;
//   consecutive rows sharing a setting render as one line — `lib/visual-customize-view.ts:400-401,583`.
//
// Set aside verbatim, with the owning unit:
// - `PRESERVE: arming without a UI registers nothing` and `armShellApi still reports its own
//   outcome` (T24a `extension`/`arm`: the session entry);
// - `the conversation render pass adopts BEFORE the host renders its children` (T21
//   `card-style-wiring`: the conversation wrapper that calls this pass);
// - the `cardStyle` half of `the design context carries the ACTIVE card style` (S22: the contract's
//   `ToolDesignContext` in v2 does not declare a `cardStyle`, so the bridge must not invent a field).

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { registerShellApiRows, snapshotProviders } from "../../src/bridge/bus.ts";
import { resetNoticesForTests, snapshotNotices } from "../../src/bridge/notices.ts";
import { resetRepaintForTests, setRepaintHost } from "../../src/bridge/repaint.ts";
import { rowNameProblem } from "../../src/bridge/row-names.ts";
import {
	adoptToolCards,
	getToolDesignAdoptionDiagnostics,
	resetToolDesignAdoptionForTests,
} from "../../src/bridge/tool-design-adoption.ts";
import {
	TOOL_DESIGN_DEFAULT_LABEL,
	TOOL_DESIGN_ROWS_PROVIDER_ID,
	installToolDesignRows,
	resetToolDesignRowStateForTests,
} from "../../src/bridge/tool-design-rows.ts";
import {
	TOOL_DESIGN_NATIVE,
	getToolDesignFailures,
	getToolDesignSelection,
	getToolDesignWiringDiagnostics,
	installToolDesignResolver,
	resetToolDesignWiringForTests,
	setToolDesignSelection,
	toolDesignResolver,
} from "../../src/bridge/tool-design-wiring.ts";
import {
	CONTRACT_VERSION,
	buildRows,
	createShellApi,
	resolveToolDesignSelection,
} from "../../src/contract/index.ts";
import type {
	Disposer,
	RowBuild,
	RowContext,
	ToolDesignContext,
	ToolDesignInput,
	ToolDesignScope,
} from "../../src/contract/index.ts";

const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const SELECTIONS = Symbol.for("gentle-pi.shell-api/v2/selections");

const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

let configHome: string;
let previousConfigHome: string | undefined;
let frames = 0;

test.before(() => {
	configHome = mkdtempSync(join(tmpdir(), "gsb-tool-design-"));
	previousConfigHome = process.env.GENTLE_PI_CONFIG_HOME;
	process.env.GENTLE_PI_CONFIG_HOME = configHome;
});

test.after(() => {
	if (previousConfigHome === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
	else process.env.GENTLE_PI_CONFIG_HOME = previousConfigHome;
	rmSync(configHome, { recursive: true, force: true });
});

test.beforeEach(() => {
	rmSync(join(configHome, "gentle-shell"), { recursive: true, force: true });
	delete holder()[REGISTRY];
	delete holder()[SELECTIONS];
	resetToolDesignWiringForTests();
	resetToolDesignAdoptionForTests();
	resetToolDesignRowStateForTests();
	resetRepaintForTests();
	resetNoticesForTests();
	frames = 0;
});

// ---------------------------------------------------------------------------------------------
// Fixtures: one handle per owner, the way a plugin declares itself
// ---------------------------------------------------------------------------------------------

const shellFor = (owner: string) => createShellApi({ owner, contract: CONTRACT_VERSION });

const passThrough = (lines: readonly string[]): readonly string[] => [...lines];

/** The bridge's own store file: one file for the package's state, keyed per surface. */
const storeFile = (): { values?: Record<string, unknown> } => {
	const path = join(configHome, "gentle-shell", "gentle-shell-bridge.json");
	assert.ok(existsSync(path), "the bridge persisted its state");
	return JSON.parse(readFileSync(path, "utf8")) as { values?: Record<string, unknown> };
};

const selectionMap = (): Record<string, string> => {
	const selections = storeFile().values?.["selections"];
	assert.ok(typeof selections === "object" && selections !== null, "a selections document was written");
	const tool = (selections as Record<string, unknown>)["tool"];
	assert.ok(typeof tool === "object" && tool !== null, "the tool switch space was written");
	return tool as Record<string, string>;
};

/** An ungrouped design: the tool gets its own `Card <tool>` line. */
function ungrouped(over: Partial<ToolDesignInput> = {}): ToolDesignInput {
	return {
		tool: "bash",
		id: "loon.bash-heading",
		label: "bash heading",
		description: "heads the card with bash instead of the host's $ prompt",
		preview: () => ({ title: "Cards · bash heading", sample: "bash ls -la" }),
		apply: passThrough,
		...over,
	};
}

/** A grouped design: one switch over several tools, joinable by another owner. */
function grouped(over: Partial<ToolDesignInput> = {}): ToolDesignInput {
	return {
		line: "tools",
		tools: ["bash", "write"],
		id: "loon.tools-activity",
		label: "activity",
		preview: () => ({ title: "Cards · tools", sample: "activity  ● ○ ○  bash · write" }),
		apply: passThrough,
		...over,
	};
}

// ---------------------------------------------------------------------------------------------
// The rows: one `Cards` line per line that has designs
// ---------------------------------------------------------------------------------------------

const rowCtx = (): RowContext => ({ theme: "dark", configHome });

/**
 * The page the host builds for the shell API's rows. `buildRows` is the contract's public build: it
 * validates every row, orders the providers and carries a value's `action` up to the host.
 */
const buildCards = (): RowBuild => {
	installToolDesignRows();
	return buildRows({ host: "Cards" }, rowCtx());
};

/** The `●`/`○` lines the host's renderer draws: consecutive rows sharing one setting become one line. */
const toggleLines = (build: RowBuild): string[] =>
	build.rows
		.filter((row) => row.kind === "choice")
		.map((row) =>
			row.kind === "choice"
				? `${row.setting} ${row.values.map((value) => `${value.current() ? "●" : "○"} ${value.value}`).join(" ")}`
				: "",
		);

/** One value of one setting, as the host finds it when the user presses Enter. */
const valueOn = (build: RowBuild, setting: string, value: string) => {
	for (const row of build.rows) {
		if (row.kind !== "choice" || row.setting !== setting) continue;
		const found = row.values.find((candidate) => candidate.value === value);
		if (found !== undefined) return found;
	}
	assert.fail(`no value ${JSON.stringify(value)} on the setting ${JSON.stringify(setting)}`);
};

const press = async (build: RowBuild, setting: string, value: string): Promise<void> => {
	await valueOn(build, setting, value).action?.();
};

test("T22/S8: the shell API owns one rows provider, and it is internal plumbing", () => {
	installToolDesignRows();
	assert.deepEqual(
		snapshotProviders().map((provider) => provider.id),
		[TOOL_DESIGN_ROWS_PROVIDER_ID],
	);
	installToolDesignRows();
	assert.equal(snapshotProviders().length, 1, "installing twice replaces the provider in place");
});

test("T22/S8: a provider another copy registered first keeps the id; this install adds none", () => {
	// Another evaluated copy of this package got there first: replacing it would take a provider the
	// user already has off the menu, and hiding it from the report would make the report lie.
	const foreign = registerShellApiRows({
		id: TOOL_DESIGN_ROWS_PROVIDER_ID,
		page: { host: "Cards" },
		rows: () => [],
	});

	const dispose = installToolDesignRows();
	assert.equal(snapshotProviders().length, 1, "no second provider under one id");
	assert.equal(
		snapshotNotices().entries[0]?.message,
		`the rows provider id ${JSON.stringify(TOOL_DESIGN_ROWS_PROVIDER_ID)} is already registered, so the ` +
			"tool-design line cannot be added; the other provider keeps it.",
	);
	// This call installed nothing, so withdrawing it must not remove the other copy's provider.
	dispose();
	assert.equal(snapshotProviders().length, 1);
	foreign();
	assert.equal(snapshotProviders().length, 0);
});

test("T22/S8: no design means NO line: a session that never registers one is unchanged", () => {
	const build = buildCards();
	assert.deepEqual(build.rows, []);
	assert.deepEqual(build.failures, [], "and the provider answered, it did not fail");
});

test("T22/S8: one Cards line per line that has designs, default first, then the line's values", () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(ungrouped());
	loon.toolDesigns.register(ungrouped({ tool: "write", id: "loon.write-badge", label: "write badge" }));
	// One line, several values: the same owner joins his own line twice, and both are values of it.
	loon.toolDesigns.register(grouped({ tools: ["grep", "find"], id: "loon.search", label: "search" }));
	loon.toolDesigns.register(grouped({ tools: ["grep"], id: "loon.search-plain", label: "plain" }));

	const build = buildCards();
	assert.deepEqual(build.failures, []);
	assert.deepEqual(build.refused, []);
	// Lines come in the contract's `(order, owner, id)` order, never in load order.
	assert.deepEqual(toggleLines(build), [
		`Card bash ● ${TOOL_DESIGN_DEFAULT_LABEL} ○ bash heading`,
		`Card tools ● ${TOOL_DESIGN_DEFAULT_LABEL} ○ search ○ plain`,
		`Card write ● ${TOOL_DESIGN_DEFAULT_LABEL} ○ write badge`,
	]);
});

test("T22/S8: the selection persists per LINE and moves the bullet on the next build", async () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(ungrouped());
	loon.toolDesigns.register(ungrouped({ tool: "write", id: "loon.write-badge", label: "write badge" }));

	await press(buildCards(), "Card bash", "bash heading");

	assert.equal(getToolDesignSelection("bash"), "loon.bash-heading");
	assert.equal(getToolDesignSelection("write"), undefined, "the other line did not move");
	assert.deepEqual(selectionMap(), { bash: "loon.bash-heading" }, "the store holds the design id, never its label");

	assert.deepEqual(toggleLines(buildCards()), [
		`Card bash ○ ${TOOL_DESIGN_DEFAULT_LABEL} ● bash heading`,
		`Card write ● ${TOOL_DESIGN_DEFAULT_LABEL} ○ write badge`,
	]);

	// And the way back to the host's own card.
	await press(buildCards(), "Card bash", TOOL_DESIGN_DEFAULT_LABEL);
	assert.equal(getToolDesignSelection("bash"), TOOL_DESIGN_NATIVE, "`default` is stored as the reserved identity");
});

test("T22/S2: a press repaints the drawn cards, and a press that changes nothing costs no frame", async () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(ungrouped());
	setRepaintHost({
		terminal: {},
		requestRender: () => {
			frames += 1;
		},
	});

	await press(buildCards(), "Card bash", "bash heading");
	assert.equal(frames, 1, "one differential frame; no cache is dropped and no forced redraw is asked for");

	await press(buildCards(), "Card bash", "bash heading");
	assert.equal(frames, 1, "pressing the value already selected costs nothing");
});

test("T22/S8: a design's own preview is the preview its value shows", () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(ungrouped());
	loon.toolDesigns.register(
		ungrouped({
			tool: "write",
			id: "loon.write-badge",
			label: "write badge",
			preview: undefined,
		}),
	);

	const build = buildCards();
	assert.deepEqual(valueOn(build, "Card bash", "bash heading").preview(), {
		title: "Cards · bash heading",
		sample: "bash ls -la",
	});
	// A design that declared no preview gets the literal depiction of its description, so every value
	// the shell API offers is previewable (the host refuses a row without one).
	const badge = valueOn(build, "Card write", "write badge").preview();
	assert.equal(badge.title, "Cards · write badge");
	assert.match(badge.sample, /heads the card/u);

	const native = valueOn(build, "Card bash", TOOL_DESIGN_DEFAULT_LABEL).preview();
	assert.equal(native.title, "Cards · Card bash");
	assert.equal(native.sample, "Card bash: the host's own card for bash, untouched");
});

test("D5: a preview that throws or returns nonsense falls back, and a Cards value is ONE row", () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(
		ungrouped({
			id: "loon.multiline",
			label: "multiline",
			preview: () => ({ title: "Cards · multiline", sample: "first row\nsecond row" }),
		}),
	);
	loon.toolDesigns.register(
		ungrouped({
			tool: "write",
			id: "loon.throws",
			label: "throws",
			preview: () => {
				throw new Error("preview exploded");
			},
		}),
	);

	const build = buildCards();
	assert.deepEqual(valueOn(build, "Card bash", "multiline").preview(), {
		title: "Cards · multiline",
		sample: "first row",
	});
	const thrown = valueOn(build, "Card write", "throws").preview();
	assert.equal(typeof thrown.sample, "string");
	assert.doesNotMatch(thrown.sample, /\n/u, "a throw is not a second row and not a broken menu");
});

test("T22/S8: the line name is `Card <words>`, keeps the tail and passes the row-name shape", () => {
	const loon = shellFor("loon");
	for (const tool of ["bash", "lsp_navigation", "mcp__engram__mem_save", "···"]) {
		loon.toolDesigns.register(ungrouped({ tool, id: `loon.${tool}`, label: `card of ${tool}` }));
	}

	const settings = [...new Set(buildCards().rows.filter((row) => row.kind === "choice").map((row) => (row.kind === "choice" ? row.setting : "")))];

	assert.deepEqual(settings, [
		"Card bash",
		"Card lsp navigation",
		// The TAIL of a long name is the specific part: `Card mcp engram` would say nothing.
		"Card mem save",
		// A tool name that derives to no words keeps the fallback word.
		"Card tool",
	]);
	for (const setting of settings) {
		assert.equal(rowNameProblem(setting), undefined, `${setting} must pass the bridge's row-name shape`);
	}
});

test("T22/S5: a tool and a line that derive the same name are told apart by the ordinal rule", () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(ungrouped({ tool: "tools", id: "loon.tool-tools", label: "tools card" }));
	loon.toolDesigns.register(grouped({ tools: ["bash"], id: "loon.line-tools", label: "line tools" }));

	const settings = [
		...new Set(buildCards().rows.filter((row) => row.kind === "choice").map((row) => (row.kind === "choice" ? row.setting : ""))),
	];
	assert.deepEqual(
		settings,
		["Card tools", "Card tools 2"],
		"the same name from a tool and a line gets the lowest free ordinal, deterministically",
	);
	for (const setting of settings) assert.equal(rowNameProblem(setting), undefined);
});

test("T22/S13: a scoped line explains its scope inside the SAME preview row", () => {
	const description = "paths under skills/ or odd/";
	const scope: ToolDesignScope = {
		description,
		matches: (call) => typeof (call.args as { path?: unknown } | undefined)?.path === "string",
	};
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(grouped({ line: "diff", tools: ["write"], id: "loon.diff", label: "diff card", scope }));
	loon.toolDesigns.register(grouped({ tools: ["read"], id: "loon.tools-activity", label: "activity" }));

	const build = buildCards();
	assert.deepEqual(toggleLines(build), [
		`Card diff ● ${TOOL_DESIGN_DEFAULT_LABEL} ○ diff card`,
		`Card tools ● ${TOOL_DESIGN_DEFAULT_LABEL} ○ activity`,
	]);

	for (const value of [TOOL_DESIGN_DEFAULT_LABEL, "diff card"]) {
		const preview = valueOn(build, "Card diff", value).preview();
		assert.ok(preview.sample.endsWith(`— scope: ${description}`), `${value}: the scope is explained`);
		assert.doesNotMatch(preview.sample, /\n/u, `${value}: still ONE row, never a second line`);
	}
	// A line whose claims are all unscoped says nothing about a scope it does not have.
	for (const value of [TOOL_DESIGN_DEFAULT_LABEL, "activity"]) {
		assert.doesNotMatch(valueOn(build, "Card tools", value).preview().sample, /scope/u);
	}
});

test("T22/S19: several distinct scopes on one line name the tools each covers, on one row", () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(
		grouped({
			line: "per-tool",
			tools: ["bash", "write"],
			id: "loon.per-tool",
			label: "per tool",
			description: "per tool  ✎ write odd/x.md",
			preview: () => ({ title: "Cards · per tool", sample: "per tool  ✎ write odd/x.md" }),
			scopes: {
				bash: { description: "bash commands", matches: () => true },
				write: { description: "paths under odd/", matches: () => true },
			},
		}),
	);

	const build = buildCards();
	const expected = " — scope: bash: bash commands; — scope: write: paths under odd/";
	assert.equal(
		valueOn(build, "Card per tool", TOOL_DESIGN_DEFAULT_LABEL).preview().sample,
		`Card per tool: the host's own card for bash, write, untouched${expected}`,
	);
	const design = valueOn(build, "Card per tool", "per tool").preview();
	assert.equal(design.sample, `per tool  ✎ write odd/x.md${expected}`, "each scope names the tools it covers");
	assert.doesNotMatch(design.sample, /\n/u, "never a second row");
});

test("PRESERVE: the provider's rows are empty again after the last design is disposed", () => {
	const loon = shellFor("loon");
	arm();
	const dispose: Disposer = loon.toolDesigns.register(ungrouped());
	assert.deepEqual(toggleLines(buildCards()), [`Card bash ● ${TOOL_DESIGN_DEFAULT_LABEL} ○ bash heading`]);
	dispose();
	assert.deepEqual(buildCards().rows, []);
});

test("T22/S5: renaming the line moves the text, never the stored value", async () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(ungrouped());
	await press(buildCards(), "Card bash", "bash heading");

	// The STORE is keyed by the LINE, so the visible name of the row is not part of any identity.
	assert.deepEqual(selectionMap(), { bash: "loon.bash-heading" });
	assert.deepEqual(
		buildCards().rows.filter((row) => row.kind === "choice").map((row) => (row.kind === "choice" ? row.setting : "")),
		["Card bash"],
	);
});

// ---------------------------------------------------------------------------------------------
// The resolver: the host's renderers, wrapped only when the tool has a design
// ---------------------------------------------------------------------------------------------

const THEME = { name: "fake-theme", fg: (role: string, text: string) => `${role}:${text}` };

/** The four rows the host's quiet bash card draws, ANSI and padding included. */
const BASH_CARD = [
	"╭─ ✿ bash card ───────────── ctrl+o ╮",
	"│ \u001b[36m$ ls -la\u001b[0m                ",
	"│ total 4                           ",
	"╰───────────────────────────────────╯",
];

/** `BASH_CARD` with only the prompt rewritten, i.e. what the design draws. */
const DESIGNED_BASH_CARD = [BASH_CARD[0], (BASH_CARD[1] ?? "").replace("$ ", "bash "), BASH_CARD[2], BASH_CARD[3]];

interface Renderers {
	renderShell?: unknown;
	renderCall?: unknown;
	renderResult?: unknown;
	[member: string]: unknown;
}

function bashRenderers(): Renderers {
	return {
		renderShell: "default",
		renderCall: () => ({ render: (_width: number) => [...BASH_CARD] }),
		renderResult: () => ({ render: (_width: number) => ["╭─ ✿ bash ─╮", "│ done", "╰──────────╯"] }),
	};
}

/** Call one renderer the way Pi does, and render the component it answers. */
function renderThrough(
	renderers: Renderers,
	member: "renderCall" | "renderResult",
	width: number,
	context: Record<string, unknown> = { args: { command: "ls -la" } },
): string[] {
	const renderer = renderers[member];
	assert.equal(typeof renderer, "function", `${member} is carried over`);
	if (member === "renderCall") {
		const component = (renderer as (args: unknown, theme: unknown, ctx: unknown) => { render(width: number): string[] })(
			{ command: "ls -la" },
			THEME,
			context,
		);
		return component.render(width);
	}
	const component = (
		renderer as (result: unknown, options: unknown, theme: unknown, ctx: unknown) => { render(width: number): string[] }
	)({ content: [] }, { expanded: false, isPartial: false }, THEME, context);
	return component.render(width);
}

/** A host that records the resolvers it was handed: `pi.registerToolRenderer`. */
function fakeHost(): { pi: { registerToolRenderer(resolver: unknown): void }; resolvers: unknown[] } {
	const resolvers: unknown[] = [];
	return { pi: { registerToolRenderer: (resolver: unknown) => void resolvers.push(resolver) }, resolvers };
}

/**
 * What the session entry does before any card exists: install the resolver on the host. The selection
 * seam is installed with it, because a resolver that cannot read the user's switch would answer the
 * host's card forever.
 */
const arm = (): void => {
	installToolDesignResolver({ registerToolRenderer: () => {} });
};

const bashHeadingDesign = (over: Partial<ToolDesignInput> = {}): ToolDesignInput =>
	ungrouped({
		apply: (lines: readonly string[]) => lines.map((line) => (line.includes("$ ") ? line.replace("$ ", "bash ") : line)),
		...over,
	});

test("S2: with no design for the tool the host's renderers come back as the SAME object", () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(ungrouped());
	const renderers = bashRenderers();

	assert.equal(toolDesignResolver("todo", () => renderers), renderers, "identity: returning next() composes");
	assert.equal(toolDesignResolver("bash", () => undefined), undefined, "no host renderers, nothing to wrap");
});

test("S2: a registered design that is NOT selected draws the host's bytes through a live wrapper", () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(bashHeadingDesign());
	arm();
	const renderers = bashRenderers();

	const resolved = toolDesignResolver("bash", () => renderers);
	assert.ok(resolved !== undefined);
	assert.notEqual(resolved, renderers, "a tool with a design is always wrapped, selected or not");
	assert.equal(resolved.renderShell, "default", "every untouched member is the host's own value");
	assert.equal(typeof resolved.renderResult, "function", "both renderers are carried over");
	assert.deepEqual(
		renderThrough(resolved, "renderCall", 80),
		BASH_CARD,
		"no selection: the host's rows, byte for byte, ANSI and padding included",
	);
});

test("S2: a design selected AFTER the card was drawn repaints THAT card, and deselecting restores it", async () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(bashHeadingDesign());
	arm();
	const renderers = bashRenderers();
	// Pi resolves ONCE per card and re-renders that same object on every frame.
	const resolved = toolDesignResolver("bash", () => renderers);
	assert.ok(resolved !== undefined);

	assert.deepEqual(renderThrough(resolved, "renderCall", 80), BASH_CARD, "built with nothing selected");

	await press(buildCards(), "Card bash", "bash heading");
	assert.deepEqual(
		renderThrough(resolved, "renderCall", 80),
		DESIGNED_BASH_CARD,
		"the same, already-constructed card now shows the selected design",
	);

	await press(buildCards(), "Card bash", TOOL_DESIGN_DEFAULT_LABEL);
	assert.deepEqual(renderThrough(resolved, "renderCall", 80), BASH_CARD, "deselecting brings the host's rows back");
});

test("S2: the live selection reaches the RESULT renderer too", async () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(
		bashHeadingDesign({
			id: "loon.bash-result",
			label: "bash result",
			apply: (lines: readonly string[]) => lines.map((line) => line.replace("done", "bash done")),
		}),
	);
	const resolved = toolDesignResolver("bash", () => bashRenderers());
	assert.ok(resolved !== undefined);

	assert.deepEqual(renderThrough(resolved, "renderResult", 60), ["╭─ ✿ bash ─╮", "│ done", "╰──────────╯"]);
	await press(buildCards(), "Card bash", "bash result");
	assert.deepEqual(renderThrough(resolved, "renderResult", 60), ["╭─ ✿ bash ─╮", "│ bash done", "╰──────────╯"]);
});

test("S12: the design receives the width, its tool, the host's theme and the part it draws", async () => {
	const seen: ToolDesignContext[] = [];
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(bashHeadingDesign({ apply: (lines, ctx) => (seen.push(ctx), [...lines]) }));
	await press(buildCards(), "Card bash", "bash heading");

	const resolved = toolDesignResolver("bash", () => bashRenderers());
	assert.ok(resolved !== undefined);
	renderThrough(resolved, "renderCall", 72);
	renderThrough(resolved, "renderResult", 41);

	assert.deepEqual(seen[0], { width: 72, tool: "bash", theme: THEME, part: "call" });
	assert.deepEqual(seen[1], { width: 41, tool: "bash", theme: THEME, part: "result" });
});

test("S19/S12: a scope decides per CALL, so two designs of one tool paint different calls", async () => {
	const skills: ToolDesignScope = {
		description: "paths under skills/",
		matches: (call) => String((call.args as { path?: unknown } | undefined)?.path ?? "").startsWith("skills/"),
	};
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(grouped({ line: "tools", tools: ["bash"], id: "loon.plain", label: "plain" }));
	loon.toolDesigns.register(
		grouped({
			line: "skills",
			tools: ["bash"],
			id: "loon.skills",
			label: "skills",
			scope: skills,
			apply: (lines) => lines.map((line) => (line.includes("$ ") ? line.replace("$ ", "skills ") : line)),
		}),
	);
	await press(buildCards(), "Card tools", "plain");
	await press(buildCards(), "Card skills", "skills");

	const resolved = toolDesignResolver("bash", () => bashRenderers());
	assert.ok(resolved !== undefined);

	assert.deepEqual(
		renderThrough(resolved, "renderCall", 80, { args: { path: "skills/one" } }),
		[BASH_CARD[0], (BASH_CARD[1] ?? "").replace("$ ", "skills "), BASH_CARD[2], BASH_CARD[3]],
		"the scoped claim owns this call",
	);
	assert.deepEqual(
		renderThrough(resolved, "renderCall", 80, { args: { path: "src/index.ts" } }),
		BASH_CARD,
		"a call the scope does not match falls through to the next claim, which is the host's own card here",
	);
});

test("T22/S8: an apply that throws leaves the host's card intact, recorded ONCE per cause", async () => {
	let calls = 0;
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(
		bashHeadingDesign({
			apply: () => {
				calls += 1;
				throw new Error("apply exploded");
			},
		}),
	);
	await press(buildCards(), "Card bash", "bash heading");

	const resolved = toolDesignResolver("bash", () => bashRenderers());
	assert.ok(resolved !== undefined);
	assert.deepEqual(renderThrough(resolved, "renderCall", 80), BASH_CARD, "the host's own rows");
	renderThrough(resolved, "renderCall", 80);

	assert.equal(calls, 2, "the design is asked on every pass");
	assert.deepEqual(
		getToolDesignFailures().map((failure) => [failure.tool, failure.designId, failure.message]),
		[["bash", "loon.bash-heading", "apply exploded"]],
		"one fact about one design, not one fact per frame",
	);
});

test("T22/S8: an apply that returns something other than strings is a failure, never a broken card", async () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(bashHeadingDesign({ apply: () => 42 as unknown as readonly string[] }));
	await press(buildCards(), "Card bash", "bash heading");

	const resolved = toolDesignResolver("bash", () => bashRenderers());
	assert.ok(resolved !== undefined);
	assert.deepEqual(renderThrough(resolved, "renderCall", 80), BASH_CARD);
	assert.match(getToolDesignFailures()[0]?.message ?? "", /array of strings/u);
});

test("T22/S8: the design receives a COPY, so a mutation cannot corrupt the host's own array", async () => {
	let seen: readonly string[] = [];
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(
		bashHeadingDesign({
			apply: (lines) => {
				(lines as string[]).push("│ plugin-added");
				seen = lines;
				return [...lines];
			},
		}),
	);
	await press(buildCards(), "Card bash", "bash heading");

	const source = [...BASH_CARD];
	const component = { render: (_width: number): string[] => source };
	const renderers: Renderers = { renderShell: "default", renderCall: () => component };
	const resolved = toolDesignResolver("bash", () => renderers);
	assert.ok(resolved !== undefined);

	renderThrough(resolved, "renderCall", 80);
	assert.equal(seen.length, BASH_CARD.length + 1, "the design was handed its own copy");
	assert.deepEqual(
		(renderers.renderCall as () => { render(width: number): string[] })().render(80),
		BASH_CARD,
		"the host's array is untouched",
	);
});

test("T22/S8: installing registers exactly one resolver, and re-arming registers none", () => {
	const host = fakeHost();
	assert.deepEqual(installToolDesignResolver(host.pi), { installed: true, outcome: "registered" });
	assert.deepEqual(installToolDesignResolver(host.pi), { installed: true, outcome: "already-registered" });
	assert.equal(host.resolvers.length, 1, "one resolver, never a second");
	assert.equal(getToolDesignWiringDiagnostics().registered, 1);
});

test("T22/S8: a host without registerToolRenderer is a reported outcome, never a throw", () => {
	const bare = installToolDesignResolver({});
	assert.deepEqual(bare, { installed: false, outcome: "no-register-function" });
	// A getter that throws is the host's own failure, reported the same way.
	const hostile = installToolDesignResolver({
		get registerToolRenderer(): never {
			throw new Error("host exploded");
		},
	});
	assert.equal(hostile.outcome, "threw");
	assert.equal(hostile.reason, "host exploded");

	const refusing = installToolDesignResolver({
		registerToolRenderer: () => {
			throw new Error("refused");
		},
	});
	assert.deepEqual(refusing, { installed: false, outcome: "threw", reason: "refused" });
	assert.equal(getToolDesignWiringDiagnostics().registered, 0);
});

test("T22/S8: the diagnostics record says what the last install did and which tools were wrapped", async () => {
	const host = fakeHost();
	installToolDesignResolver(host.pi);
	const loon = shellFor("loon");
	loon.toolDesigns.register(bashHeadingDesign());
	await press(buildCards(), "Card bash", "bash heading");

	const resolved = toolDesignResolver("bash", () => bashRenderers());
	assert.ok(resolved !== undefined);
	renderThrough(resolved, "renderCall", 80);
	renderThrough(resolved, "renderCall", 80);

	assert.deepEqual(getToolDesignWiringDiagnostics(), {
		registered: 1,
		lastOutcome: "registered",
		wrappedCards: [{ tool: "bash", cards: 2 }],
	});
});

test("T22/S5: the wiring installs the selection store, so the contract resolves what the menu wrote", async () => {
	const host = fakeHost();
	installToolDesignResolver(host.pi);
	const loon = shellFor("loon");
	loon.toolDesigns.register(bashHeadingDesign());

	assert.deepEqual(resolveToolDesignSelection("bash"), { kind: "native" }, "nothing picked yet");
	await press(buildCards(), "Card bash", "bash heading");
	assert.equal(resolveToolDesignSelection("bash").kind, "design", "the same store the menu wrote is the one read");
});

test("T22/S5: a foreign switch space is never lost when the bridge writes a tool selection", async () => {
	// Another design surface writes into the same store document; a tool-design press must keep it.
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(bashHeadingDesign());
	await press(buildCards(), "Card bash", "bash heading");

	const store = storeFile();
	const values = { ...(store.values ?? {}), selections: { ...(store.values?.["selections"] as object), message: { t: "x" } } };
	const path = join(configHome, "gentle-shell", "gentle-shell-bridge.json");
	rmSync(path);
	const { writeFileSync } = await import("node:fs");
	writeFileSync(path, `${JSON.stringify({ schemaVersion: 1, values }, null, 2)}\n`);

	await press(buildCards(), "Card bash", TOOL_DESIGN_DEFAULT_LABEL);
	const after = storeFile().values?.["selections"] as { message?: Record<string, string> };
	assert.deepEqual(after.message, { t: "x" }, "the other switch space survived the write");
});

// ---------------------------------------------------------------------------------------------
// S5: every collision two owners can cause on one card line
// ---------------------------------------------------------------------------------------------

test("T22/S5: two owners on one line contribute two VALUES of one switch, in one line", () => {
	const loon = shellFor("loon");
	const acme = shellFor("acme");
	loon.toolDesigns.register(grouped());
	acme.toolDesigns.register(grouped({ id: "acme.complete", label: "complete", tools: ["bash"] }));

	const build = buildCards();
	assert.deepEqual(build.refused, [], "joining a line is a feature, not a collision");
	assert.deepEqual(
		toggleLines(build),
		[`Card tools ● ${TOOL_DESIGN_DEFAULT_LABEL} ○ complete ○ activity`],
		"the switch is the union of both owners' values, in the contract's (order, owner, id) order",
	);
});

test("T22/S5: two owners claiming ONE tool unscoped: the second is refused, the keeper stays", () => {
	const loon = shellFor("loon");
	const acme = shellFor("acme");
	loon.toolDesigns.register(ungrouped({ label: "loon card" }));
	acme.toolDesigns.register(ungrouped({ id: "acme.heading", label: "acme card" }));

	const refusal = acme.report().refused.find((entry) => entry.surface === "tool-designs");
	assert.equal(refusal?.code, "duplicate-claim", "the contract refuses the claim, never replaces the design");
	assert.match(refusal?.detail ?? "", /loon/u, "and the refusal names the owner that holds the tool");
	assert.deepEqual(loon.report().refused, [], "a refused registration never happened for the keeper");

	assert.deepEqual(toggleLines(buildCards()), [`Card bash ● ${TOOL_DESIGN_DEFAULT_LABEL} ○ loon card`]);
});

test("T22/S5: two owners disagreeing about one tool's SCOPE on one line: the second is refused", () => {
	const loon = shellFor("loon");
	const acme = shellFor("acme");
	loon.toolDesigns.register(grouped({ tools: ["bash"], label: "every call" }));
	acme.toolDesigns.register(
		grouped({
			tools: ["bash"],
			id: "acme.skills",
			label: "skills only",
			scope: { description: "paths under skills/", matches: () => true },
		}),
	);

	// One line is one switch per call of a tool: two values disagreeing about that call's scope would
	// answer it two ways depending on which value the user picked, so the contract refuses the second.
	assert.equal(acme.report().refused[0]?.code, "invalid-scope");
	assert.deepEqual(
		toggleLines(buildCards()),
		[`Card tools ● ${TOOL_DESIGN_DEFAULT_LABEL} ○ every call`],
		"the keeper's single claim stands",
	);
});

test("T22/S5: two owners reading the same label on one line: the second is refused WHOLE", () => {
	const loon = shellFor("loon");
	const acme = shellFor("acme");
	loon.toolDesigns.register(grouped({ label: "same words" }));
	acme.toolDesigns.register(grouped({ id: "acme.same", label: "same words", tools: ["bash"] }));

	assert.equal(acme.report().refused[0]?.code, "duplicate-value");
	assert.deepEqual(toggleLines(buildCards()), [`Card tools ● ${TOOL_DESIGN_DEFAULT_LABEL} ○ same words`], "one value, not two indistinguishable ones");
});

test("T22/S5: two owners reusing one (line, id) are two values; only the SAME owner replaces", () => {
	const loon = shellFor("loon");
	const acme = shellFor("acme");
	loon.toolDesigns.register(grouped({ id: "shared", label: "from loon" }));
	acme.toolDesigns.register(grouped({ id: "shared", label: "from acme" }));

	assert.deepEqual(acme.report().replaced, [], "another owner's id is never a slot to take over");
	assert.deepEqual(
		toggleLines(buildCards()),
		[`Card tools ● ${TOOL_DESIGN_DEFAULT_LABEL} ○ from acme ○ from loon`],
		"both owners' values are on the switch, in the contract's (order, owner, id) order",
	);

	// The same owner re-registering the same `(line, id)` is the replacement, and it is REPORTED.
	loon.toolDesigns.register(grouped({ id: "shared", label: "from loon, again" }));
	assert.deepEqual(
		loon.report().replaced.map((entry) => entry.surface),
		["tool-designs"],
		"a silent takeover is exactly what two plugins must never experience",
	);
	assert.deepEqual(toggleLines(buildCards()), [
		`Card tools ● ${TOOL_DESIGN_DEFAULT_LABEL} ○ from acme ○ from loon, again`,
	], "the replaced value keeps its own owner's slot and takes the new label");
});

// ---------------------------------------------------------------------------------------------
// Adoption: the path that survives a resolver ahead of this package
// ---------------------------------------------------------------------------------------------

/** Pi's resolver chain, exactly as `runner.js:558` builds it. */
type Resolver = (toolName: string, next: () => unknown) => unknown;

function resolveChain(resolvers: readonly Resolver[], toolName: string, base: () => unknown): unknown {
	const resolve = (index: number): unknown => {
		const resolver = resolvers[index];
		return resolver === undefined ? base() : resolver(toolName, () => resolve(index + 1));
	};
	return resolve(0);
}

/** The host's quiet bash resolver: it answers bash itself and never calls `next()`. */
const hostQuietResolver: Resolver = (toolName, next) => (toolName === "bash" ? bashRenderers() : next());

/** The part of Pi's `ToolExecutionComponent` this test models. */
interface FakeCard {
	toolName?: unknown;
	toolDefinition?: unknown;
	component?: { render(width: number): string[] };
	updateDisplay(): void;
	invalidate(): void;
	render(width: number): string[];
}

function mountCard(options: { toolName?: unknown; toolDefinition?: unknown; invalidateThrows?: boolean }): FakeCard {
	const card: FakeCard = {
		toolName: options.toolName,
		toolDefinition: options.toolDefinition,
		updateDisplay(): void {
			const definition = card.toolDefinition;
			const renderCall = typeof definition === "object" && definition !== null
				? (definition as Record<string, unknown>)["renderCall"]
				: undefined;
			card.component =
				typeof renderCall === "function"
					? (renderCall as (args: unknown, theme: unknown, ctx: unknown) => { render(width: number): string[] })(
							{ command: "ls -la" },
							THEME,
							{ args: { command: "ls -la" } },
						)
					: undefined;
		},
		invalidate(): void {
			if (options.invalidateThrows === true) throw new Error("invalidate exploded");
			card.updateDisplay();
		},
		render(width: number): string[] {
			return card.component === undefined ? [] : card.component.render(width);
		},
	};
	card.updateDisplay();
	return card;
}

test("S10/T14: a design reaches a card when a resolver ahead of the shell API answers the tool", async () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(bashHeadingDesign());
	await press(buildCards(), "Card bash", "bash heading");

	const asked: string[] = [];
	const shellApiResolver: Resolver = (toolName, next) => {
		asked.push(toolName);
		return toolDesignResolver(toolName, next as () => Renderers | undefined);
	};

	const toolDefinition = resolveChain([hostQuietResolver, shellApiResolver], "bash", () => undefined);
	const card = mountCard({ toolName: "bash", toolDefinition });

	assert.deepEqual(asked, [], "the shell API's resolver is never consulted — the defect");
	assert.deepEqual(card.render(80), BASH_CARD, "the host's own rows, before adoption");

	assert.deepEqual(
		adoptToolCards({ children: [card] }),
		{ scanned: 1, adopted: 1, already: 0, ignored: 0, failed: 0 },
		"the card after construction is the one adopted",
	);
	// The SAME already-constructed component, not a fresh one: that is what "already drawn" means.
	assert.deepEqual(card.render(80), DESIGNED_BASH_CARD, "the selected design now reaches the card");

	await press(buildCards(), "Card bash", TOOL_DESIGN_DEFAULT_LABEL);
	assert.deepEqual(card.render(80), BASH_CARD, "native restores the host's exact rows");
});

test("S10/T15: the two paths cooperate — the resolver wraps once, adoption adds nothing", async () => {
	const loon = shellFor("loon");
	arm();
	let applied = 0;
	loon.toolDesigns.register(
		bashHeadingDesign({
			apply: (lines) => {
				applied += 1;
				return lines.map((line) => (line.includes("$ ") ? line.replace("$ ", "bash ") : line));
			},
		}),
	);
	await press(buildCards(), "Card bash", "bash heading");

	// The shell API is FIRST in the chain here, so its resolver wraps the host's renderers.
	const shellApiResolver: Resolver = (toolName, next) => toolDesignResolver(toolName, next as () => Renderers | undefined);
	const toolDefinition = resolveChain([shellApiResolver, hostQuietResolver], "bash", () => undefined);
	const card = mountCard({ toolName: "bash", toolDefinition });

	assert.deepEqual(
		adoptToolCards({ children: [card] }),
		{ scanned: 1, adopted: 0, already: 1, ignored: 0, failed: 0 },
		"an already-wrapped card is recognised, not wrapped again",
	);
	assert.deepEqual(card.render(80), DESIGNED_BASH_CARD, "the design reaches the card exactly once");
	assert.equal(applied, 1, "two wrappers would have applied the design twice");
});

test("S10/T15: a card built after a pass is adopted on the next pass", async () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(bashHeadingDesign());
	await press(buildCards(), "Card bash", "bash heading");

	const container: { children: FakeCard[] } = { children: [] };
	assert.deepEqual(adoptToolCards(container), { scanned: 0, adopted: 0, already: 0, ignored: 0, failed: 0 });

	const card = mountCard({ toolName: "bash", toolDefinition: bashRenderers() });
	container.children.push(card);
	assert.equal(adoptToolCards(container).adopted, 1);
	assert.deepEqual(card.render(80), DESIGNED_BASH_CARD, "the new child is adopted on its first pass");
});

test("S10/T15: adoption ignores what is not a card of a tool with designs", async () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(bashHeadingDesign());
	await press(buildCards(), "Card bash", "bash heading");

	assert.deepEqual(adoptToolCards({ children: "nope" }), { scanned: 0, adopted: 0, already: 0, ignored: 0, failed: 0 });
	assert.equal(adoptToolCards(undefined).ignored, 0, "no container is not a failure");

	const result = adoptToolCards({
		children: [
			null,
			"row",
			{ toolName: 42, toolDefinition: bashRenderers() },
			{ toolName: "", toolDefinition: bashRenderers() },
			// A real tool with no registered design: never ours to touch.
			{ toolName: "write", toolDefinition: bashRenderers() },
		],
	});
	assert.deepEqual(result, { scanned: 5, adopted: 0, already: 0, ignored: 5, failed: 0 });
	assert.deepEqual(getToolDesignFailures(), [], "ignoring something is not a failure");
});

test("S10/T15: a missing or non-writable toolDefinition is reported, never thrown", async () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(bashHeadingDesign());
	await press(buildCards(), "Card bash", "bash heading");

	const missing = mountCard({ toolName: "bash" });
	assert.equal(adoptToolCards({ children: [missing] }).failed, 1);
	assert.deepEqual(missing.render(80), [], "the host's own (empty) card is what the user sees");

	const locked = mountCard({ toolName: "bash", toolDefinition: bashRenderers() });
	Object.defineProperty(locked, "toolDefinition", {
		value: locked.toolDefinition,
		writable: false,
		configurable: true,
		enumerable: true,
	});
	assert.equal(adoptToolCards({ children: [locked] }).failed, 1, "a refused assignment is reported, not thrown");

	const failures = getToolDesignFailures();
	assert.equal(failures.length, 2, "one fact per distinct failure message");
	assert.ok(failures.every((failure) => failure.tool === "bash" && failure.designId === "(adoption)"));
	assert.match(failures[0]?.message ?? "", /no toolDefinition/u);
	assert.match(failures[1]?.message ?? "", /toolDefinition/u);
});

test("S10/T15: a throwing invalidate is reported, and the wrapped card still draws the design", async () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(bashHeadingDesign());
	await press(buildCards(), "Card bash", "bash heading");

	const card = mountCard({ toolName: "bash", toolDefinition: bashRenderers(), invalidateThrows: true });
	const result = adoptToolCards({ children: [card] });
	assert.equal(result.adopted, 1, "the definition was wrapped before the host's invalidate threw");
	assert.equal(result.failed, 0);
	assert.match(getToolDesignFailures()[0]?.message ?? "", /invalidate exploded/u);

	card.component = undefined;
	card.updateDisplay();
	assert.deepEqual(card.render(80), DESIGNED_BASH_CARD, "the next frame still draws through the design");
});

test("S12/T20: the adopted card says which part it is drawing, on both renderers", async () => {
	const parts: string[] = [];
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(
		bashHeadingDesign({
			id: "loon.part-probe",
			label: "part probe",
			apply: (lines, ctx) => (parts.push(ctx.part), [...lines]),
		}),
	);
	await press(buildCards(), "Card bash", "part probe");

	const card = mountCard({ toolName: "bash", toolDefinition: bashRenderers() });
	assert.equal(adoptToolCards({ children: [card] }).adopted, 1);
	card.render(80);
	assert.deepEqual(parts, ["call"], "the adopted card's call renderer says `call`");

	const renderResult = (card.toolDefinition as Record<string, unknown>)["renderResult"];
	assert.equal(typeof renderResult, "function", "the result renderer is carried over");
	(
		renderResult as (result: unknown, options: unknown, theme: unknown, ctx: unknown) => { render(width: number): string[] }
	)({ content: [] }, { expanded: false, isPartial: false }, THEME, { args: {} }).render(60);
	assert.equal(parts.at(-1), "result", "the result renderer says `result`, never `call`");
});

test("S10: a grouped design is adopted onto a card of any tool its line covers", async () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(
		grouped({
			tools: ["bash"],
			apply: (lines) => lines.map((line) => (line.includes("$ ") ? line.replace("$ ", "bash ") : line)),
		}),
	);
	await press(buildCards(), "Card tools", "activity");

	const card = mountCard({ toolName: "bash", toolDefinition: bashRenderers() });
	assert.equal(adoptToolCards({ children: [card] }).adopted, 1, "adoption reaches a tool through its line");
	assert.deepEqual(card.render(80), DESIGNED_BASH_CARD);
});

test("S10/T16: the diagnostics record counts adopted cards per tool", async () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(bashHeadingDesign());
	await press(buildCards(), "Card bash", "bash heading");

	const first = mountCard({ toolName: "bash", toolDefinition: bashRenderers() });
	const second = mountCard({ toolName: "bash", toolDefinition: bashRenderers() });
	adoptToolCards({ children: [first, second] });

	assert.deepEqual(getToolDesignAdoptionDiagnostics(), { adoptedCards: [{ tool: "bash", cards: 2 }] });
});

test("T22/S8: a shell with no selection installed still draws the host's card, never a throw", () => {
	const loon = shellFor("loon");
	arm();
	loon.toolDesigns.register(bashHeadingDesign());
	const resolved = toolDesignResolver("bash", () => bashRenderers());
	assert.ok(resolved !== undefined);
	assert.deepEqual(renderThrough(resolved, "renderCall", 80), BASH_CARD);
	assert.deepEqual(snapshotNotices().entries, [], "a missing seam is the contract's report, not a bridge notice");
});
