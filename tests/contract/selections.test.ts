// T8 / S2: what a switch draws is the value the USER picked, so resolution reads the selection store.
//
// `resolve` answered only `native` / `design` while nothing in the contract read the user's choice:
// `missing`, `not-covered` and a follow's `active` were declared and unreachable. The selection is
// USER state, not plugin state — one person picks one value on one line and every owner's plugin
// reads that same answer — so it does not live in the per-owner store and it is reached through one
// seam, `setSelectionStore(reader)`, installed on a `Symbol.for` slot (a bundle may evaluate this
// module twice). Reading it never throws: a host that cannot answer leaves the host's own output.
//
// The four answers, in the order they are asked:
//
// - `native`: the switch holds no selection (or the host's own reserved label), so the host's own
//   output stands;
// - `design`: the selected id is live on that line and covers this call;
// - `missing`: the selection names an id the line no longer holds, because the plugin withdrew it —
//   including when NO live design claims the tool/type at all, because a value the user really set
//   is a fact the caller reports instead of quietly reading as the host's own output;
// - `not-covered`: the selected id IS live on the line but never claimed this tool/type.

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
	CONTRACT_VERSION,
	SELECTION_STORE,
	SHELL_API,
	createShellApi,
	reportOf,
	resolveMessageDesignFollow,
	resolveMessageDesignSelection,
	resolveToolDesignSelection,
	selectionProblems,
	setSelectionStore,
} from "../../src/contract/index.ts";
import type {
	SelectionKind,
	SelectionReader,
	ToolDesignCall,
	ToolDesignInput,
	MessageDesignFollow,
	MessageDesignInput,
} from "../../src/contract/index.ts";

type SymbolHolder = { [key: symbol]: unknown };

function reset(): void {
	const holder = globalThis as unknown as SymbolHolder;
	delete holder[SHELL_API];
	delete holder[SELECTION_STORE];
}

beforeEach(() => {
	reset();
});

const shellFor = (owner: string) => createShellApi({ owner, contract: CONTRACT_VERSION });

/** The rows in, the rows out: what a design applies. */
const apply = (lines: readonly string[]): readonly string[] => [...lines];

/** An ungrouped tool design: the tool gets its own implicit `Card <tool>` line. */
function ungrouped(id: string, tool: string, label: string, extra: Partial<ToolDesignInput> = {}): ToolDesignInput {
	return { tool, id, label, apply, ...extra };
}

/** A grouped tool design: the line is a switch several registrations (and owners) may join. */
function grouped(
	id: string,
	line: string,
	tools: readonly string[],
	label: string,
	extra: Partial<ToolDesignInput> = {},
): ToolDesignInput {
	return { line, tools, id, label, apply, ...extra };
}

/** A grouped message design: one switch over several custom types. */
function messageLine(
	id: string,
	line: string,
	types: readonly string[],
	label: string,
	extra: Partial<MessageDesignInput> = {},
): MessageDesignInput {
	return { line, types, id, label, apply, ...extra };
}

/** The path argument a scope reads the way the host's own call arguments carry it. */
function pathOf(call: ToolDesignCall): string {
	const args = call.args;
	if (typeof args !== "object" || args === null) return "";
	const path = (args as { path?: unknown }).path;
	return typeof path === "string" ? path : "";
}

const skillsScope = { description: "paths under skills/", matches: (call: ToolDesignCall) => pathOf(call).startsWith("skills/") };
const everyScope = { description: "every call", matches: () => true };

/**
 * Install a selection store holding `values`, keyed `<kind>:<key>`, and hand back the reads it
 * performed, so a test can assert that a switch nobody registered is never read at all.
 */
function install(values: Readonly<Record<string, string>> = {}): string[] {
	const reads: string[] = [];
	setSelectionStore((kind: SelectionKind, key: string) => {
		reads.push(`${kind}:${key}`);
		return values[`${kind}:${key}`];
	});
	return reads;
}

/** The report as `[space, key, problem]` triples, the way a host reads it. */
function reportedProblems(): Array<[string, string, string]> {
	return selectionProblems().map((problem) => [problem.selection, problem.key, problem.kind]);
}

// ---------------------------------------------------------------------------------------------
// The seam: one reader, installed once, read defensively
// ---------------------------------------------------------------------------------------------

test("a shell with no selection store installed answers native and reports the missing seam", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(ungrouped("acme.heading", "bash", "heading"));

	assert.deepEqual(resolveToolDesignSelection("bash"), { kind: "native" }, "no selection leaves the host's own card");
	// A resolve runs on every pass, so an unchanged failure is one fact and not one fact per frame.
	assert.deepEqual(resolveToolDesignSelection("bash"), { kind: "native" });
	assert.deepEqual(reportedProblems(), [["tool", "bash", "no-reader"]], "the missing seam is reported");
	assert.match(selectionProblems()[0]?.detail ?? "", /setSelectionStore/, "and the report names what to install");
});

test("a tool no live design claims answers the value still stored for it: missing, or native", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(ungrouped("acme.heading", "bash", "heading"));
	const reads = install({ "tool:grep": "acme.gone" });

	assert.deepEqual(
		resolveToolDesignSelection("grep"),
		{ kind: "missing", id: "acme.gone" },
		"the tool's own switch still holds a value whose design is gone, and saying so is what lets a caller report it",
	);
	assert.deepEqual(reads, ["tool:grep"], "the selection is read first: one read of the tool's own switch");
	assert.deepEqual(selectionProblems(), [], "a stored id is a value the user set, not a fault of the store");

	install({});
	assert.deepEqual(
		resolveToolDesignSelection("grep"),
		{ kind: "native" },
		"with nothing stored the host's own card draws, instead of a switch nobody can see",
	);
});

test("an empty string and a non-string answer are no selection, and both are reported", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register([
		ungrouped("acme.heading", "bash", "heading"),
		grouped("acme.quiet", "cards", ["bash"], "quiet", { scope: everyScope }),
	]);
	// A store written by another process, another language or an older version can answer with
	// anything, so the shape of the answer is checked like every other value a host hands over.
	setSelectionStore((_kind: SelectionKind, key: string) => (key === "bash" ? "" : (42 as unknown as string)));

	assert.deepEqual(resolveToolDesignSelection("bash", { path: "skills/one" }), { kind: "native" });
	assert.deepEqual(reportedProblems(), [
		["tool", "cards", "invalid-answer"],
		["tool", "bash", "invalid-answer"],
	]);
});

test("a store that throws answers native, is reported once, and never throws out of resolve", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(ungrouped("acme.heading", "bash", "heading"));
	let attempts = 0;
	setSelectionStore(() => {
		attempts += 1;
		throw new Error("store exploded");
	});

	assert.doesNotThrow(() => resolveToolDesignSelection("bash"), "a host's failure never lands in plugin code");
	assert.deepEqual(resolveToolDesignSelection("bash"), { kind: "native" }, "the host's own card still draws");
	assert.equal(attempts, 2, "the store is asked once per line and pass");
	assert.deepEqual(reportedProblems(), [["tool", "bash", "reader-threw"]], "one failure, one record");
	assert.match(selectionProblems()[0]?.detail ?? "", /store exploded/, "and the report carries the cause");
});

// ---------------------------------------------------------------------------------------------
// The answers: design, missing, not-covered
// ---------------------------------------------------------------------------------------------

test("the design the user selected on a live line is the one that answers", () => {
	const shell = shellFor("acme");
	const heading = ungrouped("acme.heading", "bash", "heading");
	shell.toolDesigns.register(heading);
	install({ "tool:bash": "acme.heading" });

	assert.deepEqual(resolveToolDesignSelection("bash"), { kind: "design", design: heading });
	assert.deepEqual(selectionProblems(), [], "a live selection is not a problem to report");
});

test("a selected design that left its line answers missing with the id it named", () => {
	const shell = shellFor("acme");
	const skills = grouped("acme.skills", "cards", ["bash"], "skills", { scope: skillsScope });
	// A second value keeps the line itself alive, which is what makes the withdrawal of the FIRST
	// one visible as `missing` instead of as a line that never existed. Both values share ONE scope
	// object, because two values sharing a (line, tool) must agree on that tool's scope.
	shell.toolDesigns.register(grouped("acme.other", "cards", ["bash"], "other", { scope: skillsScope }));
	const disposeSkills = shell.toolDesigns.register(skills);
	install({ "tool:cards": "acme.skills" });
	assert.deepEqual(resolveToolDesignSelection("bash", { path: "skills/one" }), { kind: "design", design: skills });

	disposeSkills();
	assert.deepEqual(
		resolveToolDesignSelection("bash", { path: "skills/one" }),
		{ kind: "missing", id: "acme.skills" },
		"the switch is still there, the value the user picked is not",
	);
	assert.deepEqual(selectionProblems(), [], "the answer IS the report a caller acts on");
});

test("scoped precedence holds through the seam: a scoped line is asked before the tool's own line", () => {
	const shell = shellFor("acme");
	const heading = ungrouped("acme.heading", "bash", "heading");
	const skills = grouped("acme.skills", "cards", ["bash"], "skills", { scope: skillsScope });
	shell.toolDesigns.register([heading, skills]);
	install({ "tool:bash": "acme.heading" });

	assert.deepEqual(
		resolveToolDesignSelection("bash", { path: "src/index.ts" }),
		{ kind: "design", design: heading },
		"the scoped line neither matched the call nor holds a selection, so the tool's own line answers",
	);
	assert.deepEqual(
		resolveToolDesignSelection("bash"),
		{ kind: "design", design: heading },
		"with no arguments only the tool's own line is a candidate",
	);

	install({ "tool:bash": "acme.heading", "tool:cards": "acme.skills" });
	assert.deepEqual(
		resolveToolDesignSelection("bash", { path: "skills/one" }),
		{ kind: "design", design: skills },
		"the scoped line answers once the user picked its value",
	);
});

test("one store read per switch per resolve, however many candidate lines claim the call", () => {
	const shell = shellFor("acme");
	const heading = ungrouped("acme.heading", "bash", "heading");
	// Three lines claim one call, and two of them are the SAME switch: a grouped line named after the
	// tool shares the tool's own switch key, so the store is asked once for it and once for `cards`.
	const skills = grouped("acme.skills", "bash", ["bash"], "skills", { scope: skillsScope });
	const cards = grouped("acme.cards", "cards", ["bash"], "cards", { scope: everyScope });
	shell.toolDesigns.register([heading, skills, cards]);
	const reads = install({ "tool:bash": "acme.heading" });

	assert.deepEqual(resolveToolDesignSelection("bash", { path: "skills/one" }), { kind: "design", design: heading });
	assert.deepEqual(
		reads,
		["tool:bash", "tool:cards"],
		"the store is asked once per switch and never once per candidate line",
	);
});

test("a live design that never claimed this call is not-covered, never the design", () => {
	const shell = shellFor("acme");
	// One line, two values: the switch exists, and the value the user picked paints another tool.
	shell.toolDesigns.register(grouped("acme.read", "cards", ["read"], "reads", { scope: everyScope }));
	shell.toolDesigns.register(grouped("acme.grep", "cards", ["grep"], "greps", { scope: everyScope }));
	install({ "tool:cards": "acme.read" });

	assert.deepEqual(
		resolveToolDesignSelection("grep", { path: "src/index.ts" }),
		{ kind: "not-covered" },
		"the selected value never claimed a grep call, so the host's own card draws",
	);
});

test("the reserved labels native and default answer native, never a design", () => {
	const shell = shellFor("acme");
	const heading = ungrouped("acme.heading", "bash", "heading");
	const budget: MessageDesignInput = { customType: "gentle-pi.budget", id: "acme.budget", label: "budget", apply };
	shell.toolDesigns.register(heading);
	shell.messageDesigns.register(budget);
	// The host stores its own label for "no design chosen": it means the host's card, and it is not a
	// broken value, so it is answered as `native` and never reported.
	install({ "tool:bash": "native", "message:gentle-pi.budget": "default" });

	assert.deepEqual(resolveToolDesignSelection("bash"), { kind: "native" });
	assert.deepEqual(resolveMessageDesignSelection("gentle-pi.budget"), { kind: "native" });
	assert.deepEqual(selectionProblems(), [], "a reserved label is a documented value, not a fault");
});

// ---------------------------------------------------------------------------------------------
// Two owners, one switch, one answer
// ---------------------------------------------------------------------------------------------

test("owner B's design is selected on owner A's line, and both handles read the same answer", () => {
	const acme = shellFor("acme");
	const beta = shellFor("beta");
	const acmeValue = grouped("acme.value", "cards", ["read"], "acme-value", { scope: skillsScope });
	// One line is one switch per call of a tool, so the second value of that (line, tool) shares the
	// scope object rather than declaring a second, different one.
	const betaValue = grouped("beta.value", "cards", ["read"], "beta-value", { scope: skillsScope });
	acme.toolDesigns.register(acmeValue);
	beta.toolDesigns.register(betaValue);
	install({ "tool:cards": "beta.value" });

	assert.deepEqual(
		acme.toolDesigns.resolve("read", { path: "skills/one" }),
		{ kind: "design", design: betaValue },
		"owner A registered the line, and its handle answers the value the user picked on it",
	);
	assert.deepEqual(
		beta.toolDesigns.resolve("read", { path: "skills/one" }),
		{ kind: "design", design: betaValue },
		"owner B reads the same user state, on the same line",
	);
	assert.deepEqual(reportOf(acme.owner).refused, [], "a selected value is not a collision");
	assert.deepEqual(reportOf(beta.owner).refused, [], "not even for the owner that joined the line");
});

test("a follow is active only while its target is the value actually selected on the line", () => {
	const shell = shellFor("acme");
	const follow: MessageDesignFollow = { line: "cards", id: "acme.cards" };
	const alert: MessageDesignInput = {
		customType: "gentle-pi.settle",
		id: "acme.alert",
		label: "quiet",
		apply,
		follows: follow,
	};
	shell.messageDesigns.register(alert);
	shell.toolDesigns.register([
		grouped("acme.cards", "cards", ["bash"], "heading"),
		grouped("acme.other", "cards", ["grep"], "other"),
	]);
	install({});

	assert.deepEqual(
		resolveMessageDesignFollow(follow),
		{ line: "cards", found: true, active: false },
		"a live target nobody selected does not turn its follower on",
	);
	assert.deepEqual(
		resolveMessageDesignSelection("gentle-pi.settle"),
		{ kind: "native" },
		"and the following design paints nothing",
	);

	install({ "tool:cards": "acme.other" });
	assert.deepEqual(
		resolveMessageDesignFollow(follow),
		{ line: "cards", found: true, active: false },
		"the switch is on another value of the same line",
	);

	install({ "tool:cards": "acme.cards" });
	assert.deepEqual(resolveMessageDesignFollow(follow), { line: "cards", found: true, active: true });
	assert.deepEqual(resolveMessageDesignSelection("gentle-pi.settle"), { kind: "design", design: alert });
});

// ---------------------------------------------------------------------------------------------
// Messages: the same four answers over a message line
// ---------------------------------------------------------------------------------------------

test("a message type answers the design selected on its line, and native without a selection", () => {
	const shell = shellFor("acme");
	const quiet = messageLine("acme.quiet", "alerts", ["gentle-pi.settle", "gentle-pi.presence"], "quiet");
	const loud = messageLine("acme.loud", "alerts", ["gentle-pi.settle", "gentle-pi.presence"], "loud");
	shell.messageDesigns.register([quiet, loud]);
	install({});
	assert.deepEqual(resolveMessageDesignSelection("gentle-pi.settle"), { kind: "native" }, "nobody picked a value");

	install({ "message:alerts": "acme.loud" });
	assert.deepEqual(resolveMessageDesignSelection("gentle-pi.settle"), { kind: "design", design: loud });

	install({ "message:alerts": "acme.quiet" });
	assert.deepEqual(resolveMessageDesignSelection("gentle-pi.presence"), { kind: "design", design: quiet });
});

test("a message type no live design claims answers the value still stored for it: missing, or native", () => {
	const reads = install({ "message:gentle-pi.gone": "acme.gone" });

	assert.deepEqual(
		resolveMessageDesignSelection("gentle-pi.gone"),
		{ kind: "missing", id: "acme.gone" },
		"the type's own switch still holds a value whose design is gone",
	);
	assert.deepEqual(reads, ["message:gentle-pi.gone"], "the selection is read first, once");

	install({});
	assert.deepEqual(resolveMessageDesignSelection("gentle-pi.gone"), { kind: "native" }, "nothing stored, nothing to report");
});

test("a message line that is not live answers missing for a withdrawn value, and native without one", () => {
	const shell = shellFor("acme");
	const quiet = messageLine("acme.quiet", "alerts", ["gentle-pi.settle"], "quiet");
	shell.messageDesigns.register(messageLine("acme.loud", "alerts", ["gentle-pi.settle"], "loud"));
	const disposeQuiet = shell.messageDesigns.register(quiet);
	install({ "message:alerts": "acme.quiet" });
	assert.deepEqual(resolveMessageDesignSelection("gentle-pi.settle"), { kind: "design", design: quiet });

	disposeQuiet();
	assert.deepEqual(
		resolveMessageDesignSelection("gentle-pi.settle"),
		{ kind: "missing", id: "acme.quiet" },
		"the switch is still there, the value the user picked is not",
	);
	assert.deepEqual(
		resolveMessageDesignSelection("gentle-pi.nobody"),
		{ kind: "native" },
		"no live design claims that type and nothing is stored for it, so the host's own output draws",
	);
});

test("a message switch that covers the type with another value is not-covered for the selected one", () => {
	const shell = shellFor("acme");
	const presence = messageLine("acme.presence", "alerts", ["gentle-pi.presence"], "presence");
	shell.messageDesigns.register([messageLine("acme.settle", "alerts", ["gentle-pi.settle"], "settle"), presence]);
	install({ "message:alerts": "acme.presence" });

	assert.deepEqual(
		resolveMessageDesignSelection("gentle-pi.settle"),
		{ kind: "not-covered" },
		"the selected value never claimed this type",
	);
});

// ---------------------------------------------------------------------------------------------
// One value on the slot, whoever evaluates this module
// ---------------------------------------------------------------------------------------------

test("a second evaluation of this module shares the one reader and the one report", async () => {
	const shell = shellFor("acme");
	const heading = ungrouped("acme.heading", "bash", "heading");
	const quiet = grouped("acme.quiet", "cards", ["bash"], "quiet", { scope: everyScope });
	shell.toolDesigns.register([heading, quiet]);
	install({ "tool:bash": "acme.heading" });

	const specifier = "../../src/contract/selections.ts?second-copy";
	const fresh = (await import(specifier)) as typeof import("../../src/contract/selections.ts");
	assert.notEqual(
		fresh.resolveToolDesignSelection,
		resolveToolDesignSelection,
		"the second evaluation is a fresh module instance, so nothing may live on module scope",
	);
	assert.deepEqual(
		fresh.resolveToolDesignSelection("bash"),
		{ kind: "design", design: heading },
		"the copy reads the reader the first evaluation installed",
	);

	// The other direction: what the copy installs is what the first evaluation reads.
	fresh.setSelectionStore((kind: SelectionKind, key: string) =>
		kind === "tool" && key === "cards" ? "acme.quiet" : undefined,
	);
	assert.deepEqual(
		resolveToolDesignSelection("bash", { path: "skills/one" }),
		{ kind: "design", design: quiet },
		"the first evaluation reads the reader the copy installed",
	);

	fresh.setSelectionStore(() => {
		throw new Error("copy exploded");
	});
	assert.deepEqual(resolveToolDesignSelection("bash"), { kind: "native" });
	assert.deepEqual(reportedProblems(), [["tool", "bash", "reader-threw"]], "one report, whichever copy read it");
	assert.deepEqual(fresh.selectionProblems(), selectionProblems(), "and both copies read the same records");
});

test("a reader installed as something other than a function is never called and is reported", () => {
	const shell = shellFor("acme");
	shell.toolDesigns.register(ungrouped("acme.heading", "bash", "heading"));
	(globalThis as unknown as SymbolHolder)[SELECTION_STORE] = { problems: [], reader: "not-a-function" };

	assert.deepEqual(resolveToolDesignSelection("bash"), { kind: "native" }, "the slot is read defensively, like the registry");
	assert.deepEqual(reportedProblems(), [["tool", "bash", "no-reader"]]);
	const unusedReader: SelectionReader | undefined = undefined;
	setSelectionStore(unusedReader);
	assert.deepEqual(resolveToolDesignSelection("bash"), { kind: "native" }, "installing nothing keeps the host's own card");
});
