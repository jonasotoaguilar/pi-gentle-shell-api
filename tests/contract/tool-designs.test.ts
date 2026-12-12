// T8 / S2, S5: a tool design is one VALUE on a shared `Card <line>` switch.
//
// Two plugins may contribute to one line on purpose (a join point), so the library keys every
// registration by `(owner, scope, line, id)` and guards the two things that are not a join: the
// label a human reads on the switch, and the one unscoped claim a tool has. A refused registration
// is refused WHOLE — including every other design of the same batch — and the reason lands in the
// refusing owner's report with the code of the rule it broke.

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
	CONTRACT_VERSION,
	SELECTION_STORE,
	SHELL_API,
	createShellApi,
	messageDesignLines,
	registerToolDesigns,
	reportOf,
	resolveToolDesignSelection,
	setSelectionStore,
	toolDesignLines,
} from "../../src/contract/index.ts";
import type { SelectionKind, ToolDesignCall, ToolDesignInput } from "../../src/contract/index.ts";

type SymbolHolder = { [key: symbol]: unknown };

function reset(): void {
	const holder = globalThis as unknown as SymbolHolder;
	delete holder[SHELL_API];
	// The selection store is the USER's state on its own slot, so it outlives the registry: a reader
	// one case installed must not answer for the next one.
	delete holder[SELECTION_STORE];
}

beforeEach(() => {
	reset();
});

const shellFor = (owner: string) => createShellApi({ owner, contract: CONTRACT_VERSION });

/** The rows in, the rows out: what a design applies. */
const apply = (lines: readonly string[]): readonly string[] => [...lines];

/** An ungrouped design: the tool gets its own implicit `Card <tool>` line. */
function ungrouped(id: string, tool: string, label: string, extra: Partial<ToolDesignInput> = {}): ToolDesignInput {
	return { tool, id, label, apply, ...extra };
}

/** A grouped design: the line is a switch several registrations (and owners) may join. */
function grouped(
	id: string,
	line: string,
	tools: readonly string[],
	label: string,
	extra: Partial<ToolDesignInput> = {},
): ToolDesignInput {
	return { line, tools, id, label, apply, ...extra };
}

/** A path argument, the way a scope reads the host's own call arguments. */
function pathOf(call: ToolDesignCall): string {
	const args = call.args;
	if (typeof args !== "object" || args === null) return "";
	const path = (args as { path?: unknown }).path;
	return typeof path === "string" ? path : "";
}

const skillsScope = { description: "paths under skills/", matches: (call: ToolDesignCall) => pathOf(call).startsWith("skills/") };

/** The switch values of every line, as a person reads them on screen. */
function valuesByLine(): Array<[string, string[]]> {
	return toolDesignLines().map((line) => [line.line, line.values.map((value) => value.label)]);
}

// ---------------------------------------------------------------------------------------------
// Both shapes, and the line each one declares
// ---------------------------------------------------------------------------------------------

test("both shapes are accepted: the tool's own line, and a line over several tools", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(ungrouped("acme.heading", "bash", "heading", { order: 1 }));
	shell.toolDesigns.register(grouped("acme.quiet", "cards", ["read", "grep"], "quiet", { order: 2 }));

	assert.deepEqual(
		toolDesignLines().map((line) => [line.scope, line.line, line.tools, line.values.map((value) => value.label)]),
		[
			["tool", "bash", ["bash"], ["heading"]],
			["line", "cards", ["read", "grep"], ["quiet"]],
		],
		"an ungrouped design contributes `Card <tool>`, a grouped one `Card <line>`",
	);
	assert.equal(reportOf("acme").accepted["tool-designs"], 2);
});

test("a batch is all or nothing: one mixed shape leaves every other design unregistered", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(ungrouped("acme.heading", "bash", "heading"));

	// `tool` cannot be combined with `tools`: the whole batch is refused, including its valid member.
	const dispose = shell.toolDesigns.register([
		grouped("acme.quiet", "cards", ["read"], "quiet"),
		{ tool: "read", tools: ["read"], id: "acme.mixed", label: "mixed", apply },
	]);

	assert.deepEqual(valuesByLine(), [["bash", ["heading"]]], "nothing of the refused batch was stored");
	const report = reportOf("acme");
	assert.equal(report.refused.length, 1);
	assert.equal(report.refused[0]?.code, "invalid-design");
	assert.match(report.refused[0]?.detail ?? "", /mixed/i);
	assert.deepEqual(report.replaced, [], "a refused batch replaced nothing");
	assert.equal(report.accepted["tool-designs"], 1, "only the registration before the batch counts");

	assert.equal(typeof dispose, "function", "a refused registration still returns a disposer");
	dispose();
	assert.deepEqual(valuesByLine(), [["bash", ["heading"]]], "the disposer of a refusal removes nothing");
});

test("an empty or duplicated tool list refuses the whole registration", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(grouped("acme.empty", "cards", [], "empty"));
	shell.toolDesigns.register(grouped("acme.twice", "cards", ["read", "read"], "twice"));

	assert.deepEqual(toolDesignLines(), [], "a line with no tools and a repeated tool store nothing");
	assert.deepEqual(
		reportOf("acme").refused.map((entry) => entry.code),
		["invalid-tools", "invalid-tools"],
		"each refusal names the tools rule",
	);
});

// ---------------------------------------------------------------------------------------------
// The host's own values: reserved as ids and as labels
// ---------------------------------------------------------------------------------------------

test("the reserved ids `native` and `default` are refused with the label's own code and sentence shape", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(ungrouped("native", "bash", "heading"));
	shell.toolDesigns.register(grouped("default", "cards", ["read"], "quiet"));

	// A card switch stores `native` / `default` to mean the host's own card, so a design carrying that
	// id could never be selected: the user would see its value as current and nothing would change.
	assert.deepEqual(toolDesignLines(), [], "a design no switch can select never reaches the menu");
	const report = reportOf("acme");
	assert.deepEqual(
		report.refused.map((entry) => entry.code),
		["reserved-label", "reserved-label"],
	);
	assert.deepEqual(report.refused.map((entry) => entry.detail), [
		'design "native": id "native" is reserved: it already means the host\'s own card, so a switch storing it would name no design',
		'design "default": id "default" is reserved: it already means the host\'s own card, so a switch storing it would name no design',
	]);

	// The refusal is about the reserved word and not about ids in general.
	shell.toolDesigns.register(ungrouped("acme.heading", "bash", "heading"));
	assert.deepEqual(valuesByLine(), [["bash", ["heading"]]]);
	assert.equal(reportOf("acme").accepted["tool-designs"], 1, "only the design that was accepted counts");
});

test("the reserved labels `native` and `default` are still refused, in the sentence they had", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(ungrouped("acme.native", "bash", "native"));
	shell.toolDesigns.register(grouped("acme.default", "cards", ["read"], "default"));

	assert.deepEqual(toolDesignLines(), []);
	assert.deepEqual(reportOf("acme").refused.map((entry) => entry.detail), [
		'design "acme.native": label "native" is reserved: it already means the host\'s own card, so the line would show it twice',
		'design "acme.default": label "default" is reserved: it already means the host\'s own card, so the line would show it twice',
	]);
	assert.deepEqual(
		reportOf("acme").refused.map((entry) => entry.code),
		["reserved-label", "reserved-label"],
	);
});

// ---------------------------------------------------------------------------------------------
// One line, several owners
// ---------------------------------------------------------------------------------------------

test("two owners join one line with different labels, and both values appear", () => {
	shellFor("acme").toolDesigns.register(grouped("acme.quiet", "cards", ["read"], "quiet"));
	shellFor("beta").toolDesigns.register(grouped("beta.loud", "cards", ["grep"], "loud"));

	const lines = toolDesignLines();
	assert.equal(lines.length, 1, "one line is one switch, whoever contributes to it");
	assert.deepEqual(
		lines[0]?.values.map((value) => [value.owner, value.label]),
		[
			["acme", "quiet"],
			["beta", "loud"],
		],
		"both owners' values are on the line",
	);
	assert.deepEqual(reportOf("beta").replaced, [], "joining a line is not a replacement");
});

test("two owners, one line, one label: the second is refused and the report names the other owner", () => {
	shellFor("acme").toolDesigns.register(grouped("acme.quiet", "cards", ["read"], "quiet"));
	shellFor("beta").toolDesigns.register(grouped("beta.quiet", "cards", ["grep"], "quiet"));

	const beta = reportOf("beta");
	assert.equal(beta.refused.length, 1);
	assert.equal(beta.refused[0]?.code, "duplicate-value", "the label is a value on one line");
	assert.match(beta.refused[0]?.detail ?? "", /"acme"/, "the refusal names the other owner");
	assert.match(beta.refused[0]?.detail ?? "", /"acme.quiet"/, "and the design that already holds the label");
	assert.deepEqual(
		toolDesignLines()[0]?.values.map((value) => value.owner),
		["acme"],
		"the refused registration published no value",
	);
	assert.deepEqual(reportOf("acme").refused, [], "a refused registration never happened, so the keeper sees nothing");
});

test("two owners using one design id on one line keep two designs", () => {
	shellFor("acme").toolDesigns.register(grouped("same", "cards", ["read"], "quiet"));
	shellFor("beta").toolDesigns.register(grouped("same", "cards", ["grep"], "loud"));

	assert.deepEqual(
		toolDesignLines()[0]?.values.map((value) => [value.owner, value.owner === "acme" ? "quiet" : "loud"]),
		[
			["acme", "quiet"],
			["beta", "loud"],
		],
	);
	assert.deepEqual(reportOf("beta").replaced, [], "another owner's id is not this owner's replacement");
});

// ---------------------------------------------------------------------------------------------
// Claims: one unscoped per tool, any number of scoped ones
// ---------------------------------------------------------------------------------------------

test("a tool has at most one unscoped claim, and scoped claims coexist with it", () => {
	shellFor("acme").toolDesigns.register(ungrouped("acme.heading", "bash", "heading"));
	shellFor("beta").toolDesigns.register(ungrouped("beta.other", "bash", "other"));
	assert.equal(reportOf("beta").refused[0]?.code, "duplicate-claim");
	assert.match(reportOf("beta").refused[0]?.detail ?? "", /"acme"/, "the refusal names the owner that holds the tool");

	shellFor("beta").toolDesigns.register(grouped("beta.skills", "cards", ["bash"], "skills", { scope: skillsScope }));
	assert.deepEqual(
		reportOf("beta").refused.length,
		1,
		"a scoped claim narrows the calls it owns, so it never competes for the one unscoped claim",
	);
	assert.deepEqual(valuesByLine(), [
		["bash", ["heading"]],
		["cards", ["skills"]],
	]);
});

test("a second unscoped claim inside one batch refuses the whole batch", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register([
		ungrouped("acme.one", "bash", "one"),
		grouped("acme.two", "cards", ["bash"], "two"),
	]);
	assert.deepEqual(toolDesignLines(), [], "no member of the batch was stored");
	assert.equal(reportOf("acme").refused[0]?.code, "duplicate-claim");
});

test("two unscoped values on ONE line may both cover the same tool: one line is one switch with two values", () => {
	const shell = shellFor("acme");
	const quiet = grouped("acme.quiet", "cards", ["bash"], "quiet");
	const loud = grouped("acme.loud", "cards", ["bash"], "loud");
	shell.toolDesigns.register([quiet, loud]);

	assert.deepEqual(valuesByLine(), [["cards", ["loud", "quiet"]]], "one line, two values over one tool: the grouped switch");
	assert.deepEqual(
		reportOf("acme").refused,
		[],
		"the unscoped claim is per (line, tool): the same line claiming the tool twice is a switch, not a collision",
	);

	setSelectionStore((_kind: SelectionKind, line: string) => (line === "cards" ? "acme.loud" : undefined));
	assert.deepEqual(resolveToolDesignSelection("bash"), { kind: "design", design: loud }, "the selected value paints the call");
});

test("two values on one line that disagree on one tool's scope are refused, naming the other owner", () => {
	shellFor("acme").toolDesigns.register(grouped("acme.quiet", "cards", ["bash"], "quiet"));
	shellFor("beta").toolDesigns.register(grouped("beta.skills", "cards", ["bash"], "skills", { scope: skillsScope }));

	const beta = reportOf("beta");
	assert.equal(beta.refused.length, 1, "the disagreement refuses the whole registration");
	assert.equal(beta.refused[0]?.code, "invalid-scope");
	assert.match(beta.refused[0]?.detail ?? "", /"acme.quiet"/, "the refusal names the design that holds the other scope");
	assert.match(beta.refused[0]?.detail ?? "", /"acme"/, "and the owner a maintainer has to find");
	assert.deepEqual(valuesByLine(), [["cards", ["quiet"]]], "the refused value published nothing");
	assert.deepEqual(reportOf("acme").refused, [], "the keeper did not register anything wrong");
});

test("two values on one line that share one scope object coexist", () => {
	const shell = shellFor("acme");
	// The scope of a (line, tool) claim is ONE object: a plugin that means the same scope for two values
	// passes the same declaration, and the line then reads the same scope whichever value is selected.
	shell.toolDesigns.register([
		grouped("acme.quiet", "cards", ["bash"], "quiet", { scope: skillsScope }),
		grouped("acme.loud", "cards", ["bash"], "loud", { scope: skillsScope }),
	]);

	assert.deepEqual(valuesByLine(), [["cards", ["loud", "quiet"]]]);
	assert.deepEqual(reportOf("acme").refused, [], "one shared scope object is one scope, not two");
});

// ---------------------------------------------------------------------------------------------
// Scope rules
// ---------------------------------------------------------------------------------------------

test("a scope on the ungrouped shape is refused, because that line means every call of the tool", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(ungrouped("acme.heading", "bash", "heading", { scope: skillsScope }));

	assert.deepEqual(toolDesignLines(), []);
	assert.equal(reportOf("acme").refused[0]?.code, "invalid-scope");
});

test("a malformed scope or a scopes map naming a tool the design does not paint is refused", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(grouped("acme.empty-description", "cards", ["read"], "a", { scope: { description: "", matches: () => true } }));
	shell.toolDesigns.register(
		grouped("acme.not-callable", "cards", ["read"], "b", {
			scope: { description: "no matches function" } as unknown as ToolDesignInput["scope"],
		}),
	);
	shell.toolDesigns.register(grouped("acme.foreign-tool", "cards", ["read"], "c", { scopes: { grep: skillsScope } }));
	shell.toolDesigns.register(grouped("acme.both", "cards", ["read"], "d", { scope: skillsScope, scopes: { read: skillsScope } }));

	assert.deepEqual(toolDesignLines(), []);
	assert.deepEqual(
		reportOf("acme").refused.map((entry) => entry.code),
		["invalid-scope", "invalid-scope", "invalid-scope", "invalid-scope"],
	);
});

test("a scope that throws counts as no match, is reported, and resolve never throws", () => {
	const shell = shellFor("acme");
	const base = ungrouped("acme.heading", "bash", "heading");
	shell.toolDesigns.register(base);
	shell.toolDesigns.register(
		grouped("acme.boom", "cards", ["bash"], "boom", {
			scope: {
				description: "always throws",
				matches: () => {
					throw new Error("scope exploded");
				},
			},
		}),
	);
	// The user's value on the tool's own line is what answers once the scoped claim has declined.
	setSelectionStore((_kind: SelectionKind, line: string) => (line === "bash" ? "acme.heading" : undefined));

	assert.deepEqual(
		resolveToolDesignSelection("bash", { command: "ls" }),
		{ kind: "design", design: base },
		"the throwing claim did not answer",
	);
	// The same failure is one fact, not one fact per pass.
	assert.deepEqual(resolveToolDesignSelection("bash", { command: "ls" }), { kind: "design", design: base });
	const reported = reportOf("acme").refused.filter((entry) => entry.code === "invalid-scope");
	assert.equal(reported.length, 1, "the throw is reported once");
	assert.match(reported[0]?.detail ?? "", /threw/);
});

test("a scope that answers something other than a boolean counts as no match and is reported", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(
		grouped("acme.promise", "cards", ["bash"], "promised", {
			scope: { description: "answers late", matches: (() => Promise.resolve(true)) as unknown as () => boolean },
		}),
	);

	assert.deepEqual(resolveToolDesignSelection("bash", { command: "ls" }), { kind: "native" }, "a paint cannot await an answer");
	assert.match(reportOf("acme").refused[0]?.detail ?? "", /boolean/);
});

test("a scope answering with a rejected promise is drained, so no rejection reaches the host", async () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(
		grouped("acme.rejects", "cards", ["bash"], "rejects", {
			scope: {
				description: "answers with a rejection",
				matches: (() => Promise.reject(new Error("scope rejected"))) as unknown as () => boolean,
			},
		}),
	);
	// A rejection the library ignores takes the whole process down on a host that treats an unhandled
	// rejection as fatal, and this paint declines the call anyway: the answer is drained, not awaited.
	const rejections: unknown[] = [];
	const collect = (reason: unknown): void => {
		rejections.push(reason);
	};
	process.on("unhandledRejection", collect);
	try {
		assert.deepEqual(resolveToolDesignSelection("bash", { command: "ls" }), { kind: "native" }, "a paint cannot await an answer");
		// A rejection becomes unhandled only once the microtask queue drained and a turn has passed.
		await new Promise<void>((resolve) => {
			setTimeout(resolve, 0);
		});
		assert.deepEqual(rejections, [], "the rejected answer was drained, so the process never saw it");
	} finally {
		process.off("unhandledRejection", collect);
	}
	assert.match(reportOf("acme").refused[0]?.detail ?? "", /boolean/);
});

// ---------------------------------------------------------------------------------------------
// follows contributes no value of its own
// ---------------------------------------------------------------------------------------------

test("a following design consumes no label and no unscoped claim", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(
		grouped("acme.follow", "cards", ["bash"], "quiet", { follows: { line: "cards", id: "acme.follow" } }),
	);
	assert.deepEqual(toolDesignLines(), [], "a following design contributes no value, so it defines no line");

	shell.toolDesigns.register(ungrouped("acme.heading", "bash", "heading"));
	assert.deepEqual(
		reportOf("acme").refused,
		[],
		"the following design consumed no unscoped claim, so the tool's own line is free",
	);

	shell.toolDesigns.register(grouped("acme.quiet", "cards", ["grep"], "quiet"));
	assert.deepEqual(
		reportOf("acme").refused,
		[],
		"the following design consumed no label, so another value may read `quiet` on that line",
	);
});

test("a malformed follows is refused before anything is stored", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(grouped("acme.follow", "cards", ["bash"], "quiet", { follows: { line: "cards", id: "" } }));

	assert.deepEqual(toolDesignLines(), []);
	assert.equal(reportOf("acme").refused[0]?.code, "invalid-follows");
});

// ---------------------------------------------------------------------------------------------
// Identity: (owner, scope, line, id), replaced in place and reported
// ---------------------------------------------------------------------------------------------

test("the same identity registered again replaces in place and is reported", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(grouped("acme.cards", "cards", ["read"], "one"));
	shell.toolDesigns.register(grouped("acme.other", "cards", ["grep"], "two"));
	shell.toolDesigns.register(grouped("acme.cards", "cards", ["read"], "one again"));

	assert.deepEqual(valuesByLine(), [["cards", ["one again", "two"]]], "the replacement keeps its position");
	const report = reportOf("acme");
	assert.deepEqual(report.replaced, [{ surface: "tool-designs", key: JSON.stringify(["line", "cards", "acme.cards"]) }]);
	assert.equal(report.accepted["tool-designs"], 3, "a replacement counts as accepted too");
});

test("a refused replacement leaves the previous design live and disposable", () => {
	const shell = shellFor("acme");
	const dispose = shell.toolDesigns.register(grouped("acme.cards", "cards", ["read"], "one"));
	shell.toolDesigns.register(
		grouped("acme.cards", "cards", ["read"], "one", { scope: { description: "", matches: () => true } }),
	);

	assert.deepEqual(valuesByLine(), [["cards", ["one"]]], "the refused replacement did not replace anything");
	assert.equal(reportOf("acme").refused[0]?.code, "invalid-scope");
	dispose();
	assert.deepEqual(toolDesignLines(), [], "the live design is still the one the first call registered");
});

test("a disposer removes exactly its own registration and a double dispose is a no-op", () => {
	const shell = shellFor("acme");
	const dispose = shell.toolDesigns.register([
		grouped("acme.one", "cards", ["read"], "one"),
		grouped("acme.two", "cards", ["grep"], "two"),
	]);
	assert.deepEqual(valuesByLine(), [["cards", ["one", "two"]]]);

	dispose();
	assert.deepEqual(toolDesignLines(), []);
	dispose();
	assert.deepEqual(toolDesignLines(), [], "a double dispose changes nothing");
});

test("the disposer of a replaced registration removes nothing", () => {
	const shell = shellFor("acme");
	const dispose = shell.toolDesigns.register(grouped("acme.cards", "cards", ["read"], "one"));
	shell.toolDesigns.register(grouped("acme.cards", "cards", ["read"], "one again"));

	dispose();
	assert.deepEqual(valuesByLine(), [["cards", ["one again"]]], "the live replacement survives the stale disposer");
});

test("a design is keyed by its owner, so one owner's registration never replaces another's", () => {
	shellFor("acme").toolDesigns.register(grouped("same", "cards", ["read"], "quiet"));
	shellFor("beta").toolDesigns.register(grouped("same", "cards", ["grep"], "loud"));

	assert.deepEqual(
		toolDesignLines()[0]?.values.map((value) => value.owner),
		["acme", "beta"],
	);
});

test("an invalid owner is refused with its reason and stores nothing under another owner's name", () => {
	assert.equal(typeof registerToolDesigns, "function");
	registerToolDesigns("Bad/Owner", grouped("acme.cards", "cards", ["read"], "one"));

	assert.deepEqual(toolDesignLines(), []);
	const refused = reportOf("Bad/Owner");
	assert.equal(refused.refused[0]?.code, "invalid-owner");
	assert.deepEqual(refused.accepted, {});
});

test("a second module evaluation writes and reads the one state on the symbol slot", async () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(grouped("acme.quiet", "cards", ["read"], "quiet"));
	shell.messageDesigns.register({ customType: "gentle-pi.budget", id: "acme.budget", label: "budget", apply });

	// A plugin bundle is inlined, so the same source can be evaluated twice: nothing may live on module scope.
	const toolsSpecifier = "../../src/contract/tool-designs.ts?second-copy";
	const freshTools = (await import(toolsSpecifier)) as typeof import("../../src/contract/tool-designs.ts");
	assert.notEqual(freshTools.toolDesignLines, toolDesignLines, "the second evaluation is a fresh module instance");
	assert.deepEqual(freshTools.toolDesignLines(), toolDesignLines(), "and it sees the same lines");

	const messagesSpecifier = "../../src/contract/message-designs.ts?second-copy";
	const freshMessages = (await import(messagesSpecifier)) as typeof import("../../src/contract/message-designs.ts");
	assert.deepEqual(freshMessages.messageDesignLines(), messageDesignLines(), "the message surface shares the state too");
});

// ---------------------------------------------------------------------------------------------
// Resolution: what the card is drawing right now
// ---------------------------------------------------------------------------------------------

test("resolve answers the design of the line the user selected, scoped line before the unscoped one", () => {
	const shell = shellFor("acme");
	const base = ungrouped("acme.heading", "bash", "heading");
	const scoped = grouped("acme.skills", "cards", ["bash"], "skills", { scope: skillsScope });
	shell.toolDesigns.register([base, scoped]);
	// One value picked on each line: the switches of this shell, and nothing else.
	setSelectionStore((_kind: SelectionKind, line: string) =>
		line === "cards" ? "acme.skills" : line === "bash" ? "acme.heading" : undefined,
	);

	assert.deepEqual(resolveToolDesignSelection("bash", { path: "skills/one/SKILL.md" }), { kind: "design", design: scoped });
	assert.deepEqual(resolveToolDesignSelection("bash", { path: "src/index.ts" }), { kind: "design", design: base });
	assert.deepEqual(
		resolveToolDesignSelection("grep", { path: "/" }),
		{ kind: "native" },
		"no live design claims grep, so the host's own card draws and the tool's own switch holds nothing",
	);
});

test("resolve without arguments answers from the unscoped claim only, because no scope can match an unknown call", () => {
	shellFor("acme").toolDesigns.register(grouped("acme.skills", "cards", ["bash"], "skills", { scope: skillsScope }));
	assert.deepEqual(resolveToolDesignSelection("bash"), { kind: "native" }, "a scoped claim declines a call nobody described");
});

test("resolve answers the candidate line in the contract's own order, never the load order", () => {
	const later = grouped("acme.later", "later", ["bash"], "later", { scope: skillsScope, order: 2 });
	const earlier = grouped("acme.earlier", "earlier", ["bash"], "earlier", { scope: skillsScope, order: 1 });
	shellFor("acme").toolDesigns.register([later, earlier]);
	// Both switches hold a value and both claim the call, so the order the contract sorts the lines by
	// decides, never the order the batch was registered in.
	//
	// DELIBERATE DEVIATION from the parity oracle (`tool-designs.ts:1337-1345`, odd-worktree 12e9b9a):
	// the oracle tries the scoped claims in REGISTRATION order, so two plugins loading in another order
	// could move the card under the user. This contract sorts the candidate lines with the shared
	// `(order, owner, id)` comparator instead (S2/S5: load order never decides), and this test pins it.
	setSelectionStore((_kind: SelectionKind, line: string) =>
		line === "later" ? "acme.later" : line === "earlier" ? "acme.earlier" : undefined,
	);

	assert.deepEqual(resolveToolDesignSelection("bash", { path: "skills/x" }), { kind: "design", design: earlier });
});

test("resolve never throws for a tool nobody claimed, an empty tool name or a hostile argument", () => {
	// No live design claims the empty tool name, and the tool's own switch holds nothing for it: the
	// host's own card draws, and no switch anybody can see is invented.
	assert.deepEqual(resolveToolDesignSelection(""), { kind: "native" });
	// A live scoped claim reads the host's arguments, so the hostile object really does reach a scope.
	shellFor("acme").toolDesigns.register(grouped("acme.skills", "cards", ["bash"], "skills", { scope: skillsScope }));
	assert.deepEqual(
		resolveToolDesignSelection("bash", { toString: () => { throw new Error("hostile"); } }),
		{ kind: "native" },
	);
});

test("values are ordered by (order, owner, id), so a reload cannot move a switch", () => {
	shellFor("beta").toolDesigns.register(grouped("beta.b", "cards", ["grep"], "beta", { order: 1 }));
	shellFor("acme").toolDesigns.register(grouped("acme.z", "cards", ["read"], "zulu", { order: 2 }));
	shellFor("acme").toolDesigns.register(grouped("acme.a", "cards", ["ls"], "alpha", { order: 2 }));

	assert.deepEqual(valuesByLine(), [
		["cards", ["beta", "alpha", "zulu"]],
	]);
});
