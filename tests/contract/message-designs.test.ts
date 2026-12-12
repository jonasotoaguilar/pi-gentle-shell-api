// T8 / S2, S5: a message design paints one custom message type, and one design line owns that type.
//
// The line is a join point: two owners may contribute values to one `Message <line>` switch, so the
// label a human reads there must be unique across owners. The type itself is not a join point — a
// second LINE owning a type already owned by another line is refused whole, because two switches
// that could both paint one message leave the user with a choice that cannot be honoured.

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
	CONTRACT_VERSION,
	SELECTION_STORE,
	SHELL_API,
	createShellApi,
	messageDesignLines,
	registerMessageDesigns,
	registerToolDesigns,
	reportOf,
	resolveMessageDesignFollow,
	resolveMessageDesignSelection,
	setSelectionStore,
} from "../../src/contract/index.ts";
import type { MessageDesignFollow, MessageDesignInput, SelectionKind } from "../../src/contract/index.ts";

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

/** An ungrouped design: the custom type gets its own `Message <type>` line. */
function ungrouped(
	id: string,
	customType: string,
	label: string,
	extra: Partial<MessageDesignInput> = {},
): MessageDesignInput {
	return { customType, id, label, apply, ...extra };
}

/** A grouped design: the line is a switch several registrations (and owners) may join. */
function grouped(
	id: string,
	line: string,
	types: readonly string[],
	label: string,
	extra: Partial<MessageDesignInput> = {},
): MessageDesignInput {
	return { line, types, id, label, apply, ...extra };
}

/** The switch values of every line, as a person reads them on screen. */
function valuesByLine(): Array<[string, string[]]> {
	return messageDesignLines().map((line) => [line.line, line.values.map((value) => value.label)]);
}

// ---------------------------------------------------------------------------------------------
// Both shapes, and the line each one declares
// ---------------------------------------------------------------------------------------------

test("both shapes are accepted: the type's own line, and a line over several types", () => {
	const shell = shellFor("acme");
	shell.messageDesigns.register(ungrouped("acme.budget", "gentle-pi.budget", "budget", { order: 1 }));
	shell.messageDesigns.register(
		grouped("acme.alerts", "alerts", ["gentle-pi.settle", "gentle-pi.presence"], "quiet", { order: 2 }),
	);

	assert.deepEqual(
		messageDesignLines().map((line) => [line.scope, line.line, line.types, line.values.map((value) => value.label)]),
		[
			["type", "gentle-pi.budget", ["gentle-pi.budget"], ["budget"]],
			["line", "alerts", ["gentle-pi.settle", "gentle-pi.presence"], ["quiet"]],
		],
	);
	assert.equal(reportOf("acme").accepted["message-designs"], 2);
});

test("a batch is all or nothing: one mixed shape leaves every other design unregistered", () => {
	const shell = shellFor("acme");
	shell.messageDesigns.register(ungrouped("acme.budget", "gentle-pi.budget", "budget"));

	const dispose = shell.messageDesigns.register([
		grouped("acme.alerts", "alerts", ["gentle-pi.settle"], "quiet"),
		{ customType: "gentle-pi.mixed", types: ["gentle-pi.mixed"], id: "acme.mixed", label: "mixed", apply },
	]);

	assert.deepEqual(valuesByLine(), [["gentle-pi.budget", ["budget"]]]);
	const report = reportOf("acme");
	assert.equal(report.refused.length, 1);
	assert.equal(report.refused[0]?.code, "invalid-design");
	assert.deepEqual(report.replaced, []);
	dispose();
	assert.deepEqual(valuesByLine(), [["gentle-pi.budget", ["budget"]]]);
});

test("an empty or duplicated type list refuses the whole registration", () => {
	const shell = shellFor("acme");
	shell.messageDesigns.register(grouped("acme.empty", "alerts", [], "empty"));
	shell.messageDesigns.register(grouped("acme.twice", "alerts", ["gentle-pi.settle", "gentle-pi.settle"], "twice"));

	assert.deepEqual(messageDesignLines(), []);
	assert.deepEqual(
		reportOf("acme").refused.map((entry) => entry.code),
		["invalid-types", "invalid-types"],
	);
});

// ---------------------------------------------------------------------------------------------
// One line, several owners; one type, one line
// ---------------------------------------------------------------------------------------------

test("two owners join one line with different labels, and both values appear", () => {
	shellFor("acme").messageDesigns.register(grouped("acme.quiet", "alerts", ["gentle-pi.settle"], "quiet"));
	shellFor("beta").messageDesigns.register(grouped("beta.loud", "alerts", ["gentle-pi.presence"], "loud"));

	const lines = messageDesignLines();
	assert.equal(lines.length, 1);
	assert.deepEqual(
		lines[0]?.values.map((value) => [value.owner, value.label]),
		[
			["acme", "quiet"],
			["beta", "loud"],
		],
	);
	assert.deepEqual(lines[0]?.types, ["gentle-pi.settle", "gentle-pi.presence"], "the line covers the union of its types");
});

test("two owners, one line, one label: the second is refused and the report names the other owner", () => {
	shellFor("acme").messageDesigns.register(grouped("acme.quiet", "alerts", ["gentle-pi.settle"], "quiet"));
	shellFor("beta").messageDesigns.register(grouped("beta.quiet", "alerts", ["gentle-pi.presence"], "quiet"));

	const beta = reportOf("beta");
	assert.equal(beta.refused[0]?.code, "duplicate-value");
	assert.match(beta.refused[0]?.detail ?? "", /"acme"/, "the refusal names the other owner");
	assert.deepEqual(
		messageDesignLines()[0]?.values.map((value) => value.owner),
		["acme"],
	);
	assert.deepEqual(reportOf("acme").refused, [], "the keeper never sees a registration that did not happen");
	// `gentle-pi.presence` is still free: the refused registration claimed nothing.
	shellFor("gamma").messageDesigns.register(grouped("gamma.own", "other", ["gentle-pi.presence"], "own"));
	assert.deepEqual(reportOf("gamma").refused, []);
});

test("a custom type belongs to one line: a second line claiming it is refused and reported", () => {
	shellFor("acme").messageDesigns.register(ungrouped("acme.budget", "gentle-pi.budget", "budget"));
	shellFor("beta").messageDesigns.register(grouped("beta.loud", "alerts", ["gentle-pi.budget"], "loud"));

	const beta = reportOf("beta");
	assert.equal(beta.refused[0]?.code, "duplicate-type");
	assert.match(beta.refused[0]?.detail ?? "", /"acme"/, "the refusal names the other owner");
	assert.match(beta.refused[0]?.detail ?? "", /gentle-pi\.budget/);
	assert.deepEqual(messageDesignLines().map((line) => line.line), ["gentle-pi.budget"]);
});

test("two values of one line may claim one type: they are the values of that switch", () => {
	shellFor("acme").messageDesigns.register(grouped("acme.quiet", "alerts", ["gentle-pi.settle"], "quiet"));
	shellFor("beta").messageDesigns.register(grouped("beta.loud", "alerts", ["gentle-pi.settle"], "loud"));

	assert.deepEqual(reportOf("beta").refused, []);
	assert.deepEqual(valuesByLine(), [["alerts", ["quiet", "loud"]]]);
});

// ---------------------------------------------------------------------------------------------
// Reserved labels and follows
// ---------------------------------------------------------------------------------------------

test("the reserved labels `native` and `default` are refused", () => {
	const shell = shellFor("acme");
	shell.messageDesigns.register(ungrouped("acme.native", "gentle-pi.budget", "native"));
	shell.messageDesigns.register(ungrouped("acme.default", "gentle-pi.budget", "default"));

	assert.deepEqual(messageDesignLines(), []);
	const refused = reportOf("acme").refused;
	assert.deepEqual(
		refused.map((entry) => entry.code),
		["reserved-label", "reserved-label"],
	);
	assert.deepEqual(
		refused.map((entry) => entry.detail),
		[
			'design "acme.native": label "native" is reserved: "native" is the host\'s own identity and "default" is what the menu already shows for it',
			'design "acme.default": label "default" is reserved: "native" is the host\'s own identity and "default" is what the menu already shows for it',
		],
		"the label sentence is the one this surface already refused with",
	);
});

test("the reserved ids `native` and `default` are refused with the same code and sentence shape", () => {
	const shell = shellFor("acme");
	shell.messageDesigns.register(ungrouped("native", "gentle-pi.budget", "budget"));
	shell.messageDesigns.register(grouped("default", "alerts", ["gentle-pi.settle"], "quiet"));

	// A switch stores `native` / `default` to mean its own output, so a design carrying that id could
	// never be selected: the user would see its value as current and nothing would change.
	assert.deepEqual(messageDesignLines(), [], "a design no switch can select never reaches the menu");
	const report = reportOf("acme");
	assert.deepEqual(
		report.refused.map((entry) => entry.code),
		["reserved-label", "reserved-label"],
	);
	assert.deepEqual(report.refused.map((entry) => entry.detail), [
		'design "native": id "native" is reserved: "native" is the host\'s own identity and "default" is what the menu already shows for it',
		'design "default": id "default" is reserved: "native" is the host\'s own identity and "default" is what the menu already shows for it',
	]);

	// The refusal is about the reserved word and not about ids in general.
	shell.messageDesigns.register(ungrouped("acme.budget", "gentle-pi.budget", "budget"));
	assert.deepEqual(valuesByLine(), [["gentle-pi.budget", ["budget"]]]);
	assert.equal(reportOf("acme").accepted["message-designs"], 1, "only the design that was accepted counts");
});

test("a following design consumes no label and no type claim", () => {
	const shell = shellFor("acme");
	const follow: MessageDesignFollow = { line: "cards", id: "acme.cards" };
	shell.messageDesigns.register(ungrouped("acme.alert", "gentle-pi.settle", "quiet", { follows: follow }));
	assert.deepEqual(messageDesignLines(), [], "a following design contributes no value");

	// Its label is free on its (future) line, and its type is free for a real line to own.
	shell.messageDesigns.register(grouped("acme.quiet", "alerts", ["gentle-pi.settle"], "quiet"));
	assert.deepEqual(reportOf("acme").refused, []);
});

test("a malformed follows is refused before anything is stored", () => {
	const shell = shellFor("acme");
	shell.messageDesigns.register(
		ungrouped("acme.alert", "gentle-pi.settle", "quiet", { follows: { line: "", id: "x" } }),
	);
	assert.deepEqual(messageDesignLines(), []);
	assert.equal(reportOf("acme").refused[0]?.code, "invalid-follows");
});

// ---------------------------------------------------------------------------------------------
// Identity: (owner, scope, line, id), replaced in place and reported
// ---------------------------------------------------------------------------------------------

test("the same identity registered again replaces in place and is reported", () => {
	const shell = shellFor("acme");
	shell.messageDesigns.register(grouped("acme.quiet", "alerts", ["gentle-pi.settle"], "one", { order: 1 }));
	shell.messageDesigns.register(grouped("acme.other", "alerts", ["gentle-pi.presence"], "two", { order: 2 }));
	shell.messageDesigns.register(grouped("acme.quiet", "alerts", ["gentle-pi.settle"], "one again", { order: 1 }));

	assert.deepEqual(valuesByLine(), [["alerts", ["one again", "two"]]], "the replacement keeps its position");
	const report = reportOf("acme");
	assert.deepEqual(report.replaced, [{ surface: "message-designs", key: JSON.stringify(["line", "alerts", "acme.quiet"]) }]);
	assert.equal(report.accepted["message-designs"], 3);
});

test("a design is keyed by its owner, and a disposer removes exactly its own registration", () => {
	const acme = shellFor("acme");
	const beta = shellFor("beta");
	acme.messageDesigns.register(grouped("same", "alerts", ["gentle-pi.settle"], "quiet"));
	const disposeBeta = beta.messageDesigns.register(grouped("same", "alerts", ["gentle-pi.presence"], "loud"));
	assert.deepEqual(reportOf("beta").replaced, [], "another owner's id is not this owner's replacement");

	disposeBeta();
	assert.deepEqual(
		messageDesignLines()[0]?.values.map((value) => value.owner),
		["acme"],
	);
});

test("an invalid owner is refused with its reason and stores nothing", () => {
	registerMessageDesigns("Bad/Owner", ungrouped("acme.budget", "gentle-pi.budget", "budget"));
	assert.deepEqual(messageDesignLines(), []);
	assert.equal(reportOf("Bad/Owner").refused[0]?.code, "invalid-owner");
});

test("values are ordered by (order, owner, id), so a reload cannot move a switch", () => {
	shellFor("beta").messageDesigns.register(grouped("beta.b", "alerts", ["gentle-pi.settle"], "beta", { order: 1 }));
	shellFor("acme").messageDesigns.register(grouped("acme.z", "alerts", ["gentle-pi.presence"], "zulu", { order: 2 }));
	shellFor("acme").messageDesigns.register(grouped("acme.a", "alerts", ["gentle-pi.other"], "alpha", { order: 2 }));

	assert.deepEqual(valuesByLine(), [["alerts", ["beta", "alpha", "zulu"]]]);
});

// ---------------------------------------------------------------------------------------------
// Selection resolution: which design paints a type, and whether a follow is on
// ---------------------------------------------------------------------------------------------

test("resolve answers the design the user selected on the type's line, and native for a type nobody claims", () => {
	const shell = shellFor("acme");
	const budget = ungrouped("acme.budget", "gentle-pi.budget", "budget");
	shell.messageDesigns.register(budget);
	setSelectionStore((_kind: SelectionKind, line: string) => (line === "gentle-pi.budget" ? "acme.budget" : undefined));

	assert.deepEqual(resolveMessageDesignSelection("gentle-pi.budget"), { kind: "design", design: budget });
	assert.deepEqual(
		resolveMessageDesignSelection("gentle-pi.nobody"),
		{ kind: "native" },
		"no live design claims that type and its own switch holds nothing, so the host's own output draws",
	);
});

test("resolve answers the value the user selected on the line, never the load order", () => {
	const later = grouped("acme.later", "alerts", ["gentle-pi.settle"], "later", { order: 2 });
	const earlier = grouped("acme.earlier", "alerts", ["gentle-pi.settle"], "earlier", { order: 1 });
	shellFor("acme").messageDesigns.register([later, earlier]);

	// One line is one switch, so the stored value decides which design paints the type. An order or a
	// load order that could move the bullet under the user is exactly what the switch exists to stop.
	setSelectionStore((_kind: SelectionKind, line: string) => (line === "alerts" ? "acme.later" : undefined));
	assert.deepEqual(resolveMessageDesignSelection("gentle-pi.settle"), { kind: "design", design: later });

	setSelectionStore((_kind: SelectionKind, line: string) => (line === "alerts" ? "acme.earlier" : undefined));
	assert.deepEqual(resolveMessageDesignSelection("gentle-pi.settle"), { kind: "design", design: earlier });
});

test("a follow is on while its target is live AND the value selected on that line, and answers never throw", () => {
	const alerts = shellFor("acme");
	const follow: MessageDesignFollow = { line: "cards", id: "acme.cards" };
	const alert = ungrouped("acme.alert", "gentle-pi.settle", "alert", { follows: follow });
	alerts.messageDesigns.register(alert);

	assert.deepEqual(resolveMessageDesignFollow(follow), { line: "cards", found: false, active: false });
	assert.deepEqual(resolveMessageDesignSelection("gentle-pi.settle"), { kind: "native" }, "an off follow paints nothing");

	const dispose = alerts.toolDesigns.register({
		line: "cards",
		tools: ["bash"],
		id: "acme.cards",
		label: "heading",
		apply,
	});
	assert.deepEqual(
		resolveMessageDesignFollow(follow),
		{ line: "cards", found: true, active: false },
		"a live target is found, but nobody has selected it",
	);
	assert.deepEqual(
		resolveMessageDesignSelection("gentle-pi.settle"),
		{ kind: "native" },
		"a following design nobody switched on paints nothing",
	);

	// The user picks the value on the card switch, and that is what turns the follower on.
	setSelectionStore((_kind: SelectionKind, line: string) => (line === "cards" ? "acme.cards" : undefined));
	assert.deepEqual(resolveMessageDesignFollow(follow), { line: "cards", found: true, active: true });
	assert.deepEqual(resolveMessageDesignSelection("gentle-pi.settle"), { kind: "design", design: alert });

	dispose();
	assert.deepEqual(resolveMessageDesignSelection("gentle-pi.settle"), { kind: "native" }, "the follow is answered live");
});

test("resolve never throws, whatever it is asked about", () => {
	// An empty type name is claimed by nobody and its own switch holds nothing: the host's own output.
	assert.deepEqual(resolveMessageDesignSelection(""), { kind: "native" });
	const hostile = {
		toString: () => {
			throw new Error("hostile");
		},
	};
	assert.deepEqual(resolveMessageDesignSelection(hostile as unknown as string), { kind: "native" });
	assert.deepEqual(resolveMessageDesignFollow({ line: "", id: "" }), { line: "", found: false, active: false });
});

test("the two design surfaces are independent: a tool design is no message design", () => {
	const shell = shellFor("acme");
	registerToolDesigns("acme", { tool: "bash", id: "acme.cards", label: "heading", apply });
	shell.messageDesigns.register(ungrouped("acme.budget", "gentle-pi.budget", "budget"));

	assert.deepEqual(messageDesignLines().map((line) => line.line), ["gentle-pi.budget"]);
	assert.equal(reportOf("acme").accepted["message-designs"], 1);
	assert.equal(reportOf("acme").accepted["tool-designs"], 1);
});
