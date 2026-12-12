// T8 / S2, S5: a card style is one VALUE on the host's single `Card style` line.
//
// The style draws chrome around a card the HOST already measured and drew: it never measures, never
// parses and never decides where the card is. What it declares is three optional callbacks — `top`,
// `line`, `bottom` — and what this module guards is everything a human reads around them:
//
// - `id` is keyed `(owner, id)`, so the same owner re-registering replaces in place and that
//   replacement is REPORTED, because a silent takeover is exactly what two plugins must never hit;
// - `label` is the value on the ONE `Card style` line, so the host's own values (`native`, `neon`,
//   `float`) are reserved and every other label is unique across owners: a duplicate is refused with
//   the owner that holds it named, never silently printed twice;
// - `rowLabel` is a visible name like every other one, so it goes through the name policy and a
//   cross-owner conflict is disambiguated instead of refused.
//
// The selection is USER state: `resolve()` reads it through the one seam in `./selections.ts`. A
// style the user picked that the plugin withdrew is `missing`, and a reader that throws answers
// `native` — the host's own card — instead of taking a render down.
//
// A `frame` callback that throws drops exactly that card's frame (the host's own lines are drawn
// unstyled) and is reported once: chrome is a nicety, the transcript is not.
//
// `preview` is the style's own depiction of its value, exactly as the oracle's
// `CardStyleRegistration.preview()` was: OPTIONAL (absent falls back to the literal the consumer
// derives), refused when it is not a function, asked lazily rather than at registration, and its
// failures (a throw, or an answer that is not `{ title, sample }`) cost only the picture.

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
	CONTRACT_VERSION,
	RESERVED_CARD_STYLES,
	SELECTION_STORE,
	SHELL_API,
	createShellApi,
	frameCard,
	registerCardStyle,
	reportOf,
	resolveCardStyleSelection,
	selectionProblems,
	setSelectionStore,
} from "../../src/contract/index.ts";
import type {
	CardPaint,
	CardStyle,
	CardStyleFrame,
	CardStyleInput,
	CardStyleSelection,
	RowPreview,
	SelectionKind,
} from "../../src/contract/index.ts";
// The contract edits the v2 API surface; this symbol is exported from its module because the entry
// re-export is the transaction controller's one line to add. Importing the module directly resolves to
// the same evaluation, so the state a test writes here is the state `./index.ts` reads.
import { cardStylePreview } from "../../src/contract/card-styles.ts";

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

/** A card the host has already measured and drawn: the style supplies the chrome around it. */
const card: CardPaint = Object.freeze({ width: 40, title: "bash", hint: "ctrl+o", lines: ["one", "two"] });

/** Every callback declared at once: the smallest style that paints something everywhere. */
const fullFrame: CardStyleFrame = {
	top: (ctx) => `top ${ctx.width} ${ctx.title ?? ""} ${ctx.hint ?? ""}`.trimEnd(),
	line: (ctx) => `${ctx.first ? "•" : " "} ${ctx.text}`,
	bottom: (ctx) => `bottom ${ctx.width}`,
};

/** One style declaration, with whatever a case wants to say about it. */
function style(id: string, label: string, extra: Partial<CardStyleInput> = {}): CardStyleInput {
	return { id, label, frame: fullFrame, ...extra };
}

/** The style the selection names right now, or a failure that names what came back instead. */
function selectedStyle(shell: ReturnType<typeof shellFor>): CardStyle {
	const answer: CardStyleSelection = shell.cardStyles.resolve();
	if (answer.kind !== "design") throw new Error(`expected a live design, got ${answer.kind}`);
	return answer.style;
}

/**
 * Install a selection store and hand back the reads it performed, so a case can assert both the
 * answer and that the switch was asked in the `card-style` space.
 */
function install(answer: (kind: SelectionKind, key: string) => string | undefined): Array<[SelectionKind, string]> {
	const reads: Array<[SelectionKind, string]> = [];
	setSelectionStore((kind: SelectionKind, key: string) => {
		reads.push([kind, key]);
		return answer(kind, key);
	});
	return reads;
}

/** One owner's answer for one switch, without depending on the line's own key. */
const selecting = (id: string) => (_kind: SelectionKind, _key: string) => id;

/** The values the host paints on its `Card style` line, as `[owner, label]`. */
function lineValues(shell: ReturnType<typeof shellFor>): Array<[string, string]> {
	return shell.cardStyles.lines().map((value) => [value.owner, value.label]);
}

// ---------------------------------------------------------------------------------------------
// The frame: chrome around the host's own card, drawn per card
// ---------------------------------------------------------------------------------------------

test("each callback is optional on its own, and the one a style declares is the one that paints", () => {
	const shell = shellFor("acme");
	shell.cardStyles.register({ id: "acme.top", label: "top only", frame: { top: () => "───" } });
	shell.cardStyles.register({ id: "acme.line", label: "line only", frame: { line: (ctx) => `| ${ctx.text} |` } });
	shell.cardStyles.register({ id: "acme.bottom", label: "bottom only", frame: { bottom: () => "───" } });

	assert.deepEqual(reportOf("acme").refused, [], "a style with one callback draws something, so it is accepted");
	assert.deepEqual(lineValues(shell), [
		["acme", "bottom only"],
		["acme", "line only"],
		["acme", "top only"],
	]);

	assert.deepEqual(frameCard(selectedStyleOf(shell, "acme.top"), card), ["───", "one", "two"]);
	assert.deepEqual(frameCard(selectedStyleOf(shell, "acme.line"), card), ["| one |", "| two |"]);
	assert.deepEqual(frameCard(selectedStyleOf(shell, "acme.bottom"), card), ["one", "two", "───"]);
});

test("a style that declares no callback at all is refused, because it would draw nothing", () => {
	const shell = shellFor("acme");
	shell.cardStyles.register({ id: "acme.nothing", label: "nothing", frame: {} });

	assert.deepEqual(shell.cardStyles.lines(), [], "a style that paints nothing is not offered");
	const refused = reportOf("acme").refused;
	assert.equal(refused.length, 1);
	assert.equal(refused[0]?.code, "invalid-provider");
	assert.match(refused[0]?.detail ?? "", /top/);
	assert.match(refused[0]?.detail ?? "", /bottom/, "the refusal names what a frame could declare");
});

test("a frame whose callbacks are not functions is refused before anything is stored", () => {
	const shell = shellFor("acme");
	shell.cardStyles.register({
		id: "acme.bad",
		label: "bad",
		frame: { top: "not a function" } as unknown as CardStyleFrame,
	});

	assert.deepEqual(shell.cardStyles.lines(), []);
	assert.equal(reportOf("acme").refused[0]?.code, "invalid-provider");
});

test("frame callbacks are not called at registration, only per card", () => {
	let calls = 0;
	const frame: CardStyleFrame = {
		top: () => {
			calls += 1;
			return "top";
		},
		line: () => {
			calls += 1;
			return "line";
		},
		bottom: () => {
			calls += 1;
			return "bottom";
		},
	};
	const shell = shellFor("acme");
	shell.cardStyles.register({ id: "acme.counted", label: "counted", frame });
	assert.equal(calls, 0, "registration validates the frame, it never paints it");

	frameCard(selectedStyleOf(shell, "acme.counted"), card);
	assert.equal(calls, 4, "one top, one per body row, one bottom");
});

test("the frame receives the host's measured width and its extracted title and hint", () => {
	const shell = shellFor("acme");
	const seen: string[] = [];
	const frame: CardStyleFrame = {
		top: (ctx) => {
			seen.push(`top:${ctx.width}:${ctx.title ?? "-"}:${ctx.hint ?? "-"}`);
			return "";
		},
		line: (ctx) => {
			seen.push(`line:${ctx.width}:${ctx.text}:${String(ctx.first)}`);
			return ctx.text;
		},
		bottom: () => "",
	};
	shell.cardStyles.register({ id: "acme.seen", label: "seen", frame });
	frameCard(selectedStyleOf(shell, "acme.seen"), card);

	assert.deepEqual(seen, ["top:40:bash:ctrl+o", "line:40:one:true", "line:40:two:false"]);
});

// ---------------------------------------------------------------------------------------------
// A throwing frame drops that frame only
// ---------------------------------------------------------------------------------------------

test("a throwing frame callback drops that card's frame, is reported, and leaves other cards alone", () => {
	const shell = shellFor("acme");
	shell.cardStyles.register({
		id: "acme.boom",
		label: "boom",
		frame: {
			top: () => "top",
			line: () => {
				throw new Error("frame exploded");
			},
			bottom: () => "bottom",
		},
	});
	shell.cardStyles.register(style("acme.fine", "fine"));

	const boom = selectedStyleOf(shell, "acme.boom");
	assert.deepEqual(frameCard(boom, card), ["one", "two"], "the host's own card is drawn, exactly as it drew it");
	assert.doesNotThrow(() => frameCard(boom, card), "a frame never reaches the transcript");
	// A frame is drawn on every pass, so an unchanged failure is one fact and not one fact per card.
	assert.deepEqual(frameCard(boom, card), ["one", "two"]);

	const refused = reportOf("acme").refused.filter((entry) => entry.code === "provider-threw");
	assert.equal(refused.length, 1, "the throw is reported once");
	assert.match(refused[0]?.detail ?? "", /frame exploded/, "and the report carries the cause");
	assert.match(refused[0]?.detail ?? "", /line/, "and the phase that threw");

	assert.deepEqual(
		frameCard(selectedStyleOf(shell, "acme.fine"), card),
		["top 40 bash ctrl+o", "• one", "  two", "bottom 40"],
		"the sibling style still paints its own frames",
	);
});

test("a callback answering something other than a string drops that frame instead of drawing garbage", () => {
	const shell = shellFor("acme");
	shell.cardStyles.register({
		id: "acme.object",
		label: "object",
		frame: { line: (() => ({ text: "one" })) as unknown as CardStyleFrame["line"] },
	});

	assert.deepEqual(frameCard(selectedStyleOf(shell, "acme.object"), card), ["one", "two"]);
	assert.equal(reportOf("acme").refused[0]?.code, "provider-threw");
});

// ---------------------------------------------------------------------------------------------
// Identity: (owner, id), replaced in place and reported
// ---------------------------------------------------------------------------------------------

test("the same owner registering the same id replaces in place and is reported", () => {
	const shell = shellFor("acme");
	shell.cardStyles.register(style("acme.chrome", "chrome"));
	shell.cardStyles.register(style("acme.other", "other"));
	shell.cardStyles.register(style("acme.chrome", "chrome again"));

	assert.deepEqual(lineValues(shell), [
		["acme", "chrome again"],
		["acme", "other"],
	], "the replacement keeps its position");
	const report = reportOf("acme");
	assert.deepEqual(report.replaced, [{ surface: "card-styles", key: "acme.chrome" }]);
	assert.equal(report.accepted["card-styles"], 3, "a replacement counts as accepted too");
});

test("a disposer removes exactly its own registration, and a double dispose is a no-op", () => {
	const shell = shellFor("acme");
	const dispose = shell.cardStyles.register(style("acme.chrome", "chrome"));
	assert.deepEqual(lineValues(shell), [["acme", "chrome"]]);

	dispose();
	dispose();
	assert.deepEqual(shell.cardStyles.lines(), [], "a double dispose changes nothing");
});

test("the disposer of a replaced registration removes nothing", () => {
	const shell = shellFor("acme");
	const dispose = shell.cardStyles.register(style("acme.chrome", "chrome"));
	shell.cardStyles.register(style("acme.chrome", "chrome again"));

	dispose();
	assert.deepEqual(lineValues(shell), [["acme", "chrome again"]], "the live replacement survives the stale disposer");
});

test("an invalid owner is refused with its reason and stores nothing under another owner's name", () => {
	registerCardStyle("Bad/Owner", style("acme.chrome", "chrome"));

	assert.deepEqual(shellFor("acme").cardStyles.lines(), []);
	const refused = reportOf("Bad/Owner");
	assert.equal(refused.refused[0]?.code, "invalid-owner");
	assert.deepEqual(refused.accepted, {});
});

// ---------------------------------------------------------------------------------------------
// The label is the ONE value on the host's line: unique, and never the host's own
// ---------------------------------------------------------------------------------------------

test("two owners with distinct labels both appear on the line", () => {
	shellFor("acme").cardStyles.register(style("acme.chrome", "chrome"));
	shellFor("beta").cardStyles.register(style("beta.glass", "glass"));

	const shell = shellFor("acme");
	assert.deepEqual(lineValues(shell), [
		["acme", "chrome"],
		["beta", "glass"],
	], "one line is one switch, whoever contributes to it");
	assert.deepEqual(reportOf("beta").replaced, [], "joining the line is not a replacement");
});

test("a duplicate label across owners is refused, and the report names both owners", () => {
	shellFor("acme").cardStyles.register(style("acme.chrome", "chrome"));
	shellFor("beta").cardStyles.register(style("beta.chrome", "chrome"));

	const beta = reportOf("beta");
	assert.equal(beta.refused.length, 1);
	assert.equal(beta.refused[0]?.code, "duplicate-value", "the label is the value on one line");
	assert.equal(beta.refused[0]?.key, "beta.chrome", "the refusal names the style that was refused");
	assert.match(beta.refused[0]?.detail ?? "", /"acme"/, "the refusal names the owner that holds it");
	assert.match(beta.refused[0]?.detail ?? "", /"beta"/, "and the owner it was refused for");
	assert.match(beta.refused[0]?.detail ?? "", /"acme.chrome"/, "and the style that already reads it");
	assert.deepEqual(lineValues(shellFor("acme")), [["acme", "chrome"]], "the refused style published no value");
	assert.deepEqual(reportOf("acme").refused, [], "a refused registration never happened, so the keeper sees nothing");
});

test("one owner may not print one label twice on the line either", () => {
	const shell = shellFor("acme");
	shell.cardStyles.register(style("acme.one", "chrome"));
	shell.cardStyles.register(style("acme.two", "chrome"));

	assert.deepEqual(lineValues(shell), [["acme", "chrome"]]);
	assert.equal(reportOf("acme").refused[0]?.code, "duplicate-value", "two values reading the same cannot be told apart");
});

test("the host's own values are reserved, as ids and as labels, and the set is exported", () => {
	const shell = shellFor("acme");
	assert.deepEqual([...RESERVED_CARD_STYLES], ["native", "neon", "float"], "the host's own Card style values");

	for (const reserved of RESERVED_CARD_STYLES) {
		shell.cardStyles.register(style(reserved, `id ${reserved}`));
		shell.cardStyles.register(style(`acme.${reserved}`, reserved));
	}
	assert.deepEqual(shell.cardStyles.lines(), [], "a plugin style may never impersonate the host's own value");

	const refused = reportOf("acme").refused;
	assert.equal(refused.length, RESERVED_CARD_STYLES.length * 2);
	for (const entry of refused) {
		assert.equal(entry.code, "reserved-label");
		assert.match(entry.detail ?? "", /"native", "neon", "float"/, "the refusal names the reserved set once");
	}
});

test("a style is ordered by (order, owner, id), so a reload cannot move the line", () => {
	shellFor("beta").cardStyles.register(style("beta.b", "beta", { order: 1 }));
	shellFor("acme").cardStyles.register(style("acme.z", "zulu", { order: 2 }));
	shellFor("acme").cardStyles.register(style("acme.a", "alpha", { order: 2 }));
	shellFor("acme").cardStyles.register(style("acme.none", "none"));

	assert.deepEqual(
		shellFor("acme").cardStyles.lines().map((value) => value.label),
		["beta", "alpha", "zulu", "none"],
		"a finite order first and ascending, then the tie by owner and id, then the unordered ones",
	);
});

// ---------------------------------------------------------------------------------------------
// The toggle text: a visible name like every other one
// ---------------------------------------------------------------------------------------------

test("a rowLabel goes through the name policy: a cross-owner conflict is disambiguated, not refused", () => {
	shellFor("acme").cardStyles.register(style("acme.chrome", "chrome", { rowLabel: "plain" }));
	shellFor("beta").cardStyles.register(style("beta.glass", "glass", { rowLabel: "plain" }));

	const values = shellFor("acme").cardStyles.lines();
	assert.deepEqual(values.map((value) => value.owner), ["acme", "beta"], "both styles stay registered");
	assert.deepEqual(values.map((value) => value.rowLabel), ["plain", "plain · beta"], "the later owner carries his owner");
	assert.deepEqual(reportOf("beta").refused, [], "a visible name is disambiguated, never a refusal");
});

test("a rowLabel that is not a name refuses the registration, and an absent one reads as the label", () => {
	const shell = shellFor("acme");
	shell.cardStyles.register(style("acme.no-label", "no label", { rowLabel: "" }));
	assert.deepEqual(shell.cardStyles.lines(), []);
	assert.equal(reportOf("acme").refused[0]?.code, "invalid-name");

	shell.cardStyles.register(style("acme.derived", "derived"));
	const derived = shell.cardStyles.lines()[0];
	assert.equal(derived?.rowLabel, "derived", "the label is already unique on the line, so it is the toggle text");
});

// ---------------------------------------------------------------------------------------------
// The value's own depiction: optional, lazy, and refused when it cannot draw one
// ---------------------------------------------------------------------------------------------

test("a style that declares a preview exposes it on the live style, and registration never runs it", () => {
	const shell = shellFor("acme");
	let calls = 0;
	const declared = (): RowPreview => {
		calls += 1;
		return { title: "Cards · cute", sample: "cute: a flower on every card" };
	};
	shell.cardStyles.register(style("acme.cute", "cute", { preview: declared }));

	assert.equal(calls, 0, "registration validates the preview, it never paints it");
	assert.deepEqual(reportOf("acme").refused, [], "a preview is a depiction, not a rule");
	const live = selectedStyleOf(shell, "acme.cute");
	assert.equal(live.preview, declared, "the style supplies its own depiction, by reference");
	assert.deepEqual(cardStylePreview(live), { title: "Cards · cute", sample: "cute: a flower on every card" });
	assert.equal(calls, 1, "asked once per ask, so the style stays free to answer per render");
	assert.deepEqual(lineValues(shell), [["acme", "cute"]], "declaring one does not add a second value");
});

test("a style without a preview resolves exactly as before and exposes no such field", () => {
	const shell = shellFor("acme");
	shell.cardStyles.register(style("acme.chrome", "chrome"));

	const live = selectedStyleOf(shell, "acme.chrome");
	assert.equal("preview" in live, false, "no preview declared means no field, not an undefined one");
	assert.equal(cardStylePreview(live), undefined, "there is no depiction to ask for");
	assert.deepEqual(reportOf("acme").refused, [], "declaring none is not a failure");
	install(selecting("acme.chrome"));
	assert.deepEqual(shell.cardStyles.resolve(), { kind: "design", style: live }, "the design answer is unchanged");
});

test("a preview that is not a function refuses the registration with the surface's own provider code", () => {
	const shell = shellFor("acme");
	shell.cardStyles.register(style("acme.bad", "bad", { preview: "not a function" as unknown as () => never }));

	assert.deepEqual(shell.cardStyles.lines(), [], "nothing is stored when the preview cannot be called");
	const refused = reportOf("acme").refused;
	assert.equal(refused.length, 1);
	assert.equal(refused[0]?.code, "invalid-provider", "the same code every uncallable callback is refused with");
	assert.equal(refused[0]?.key, "acme.bad");
	assert.match(refused[0]?.detail ?? "", /preview/);
	assert.match(refused[0]?.detail ?? "", /title, sample/, "the refusal names the shape it asks for");
});

test("a preview that throws loses only its picture: reported once, never thrown, value keeps its place", () => {
	const shell = shellFor("acme");
	shell.cardStyles.register(
		style("acme.boom", "boom", {
			preview: () => {
				throw new Error("preview exploded");
			},
		}),
	);
	shell.cardStyles.register(style("acme.fine", "fine"));
	const live = selectedStyleOf(shell, "acme.boom");

	assert.doesNotThrow(() => cardStylePreview(live), "a menu render is not a place for a plugin's exception");
	assert.equal(cardStylePreview(live), undefined, "no picture, so the caller draws its own literal");
	assert.equal(cardStylePreview(live), undefined, "and asking again changes nothing");

	const refused = reportOf("acme").refused.filter((entry) => entry.code === "provider-threw");
	assert.equal(refused.length, 1, "one failure asked twice is one fact about one style");
	assert.equal(refused[0]?.key, "acme.boom");
	assert.match(refused[0]?.detail ?? "", /preview exploded/, "the report carries the cause");
	assert.match(refused[0]?.detail ?? "", /preview/, "and the callback that failed");
	assert.match(refused[0]?.detail ?? "", /literal/, "and what the menu draws instead");
	assert.deepEqual(lineValues(shell), [
		["acme", "boom"],
		["acme", "fine"],
	], "the value keeps its place, and its sibling is untouched");
	assert.deepEqual(reportOf("acme").refused.filter((entry) => entry.code !== "provider-threw"), [], "nothing else was refused");
});

test("a preview answering anything but { title, sample } loses only its picture and is reported", () => {
	const shell = shellFor("acme");
	const answers: unknown[] = [
		"just a string",
		{ title: "no sample" },
		{ sample: "no title" },
		{ title: 1, sample: "wrong types" },
		// A payload from a schema this contract does not know: no `title`/`sample`, so it is malformed
		// by the one rule and there is no second vocabulary to name it with.
		{ schemaVersion: 2, blocks: ["future shape"] },
	];
	for (const [index, answer] of answers.entries()) {
		shell.cardStyles.register(
			style(`acme.bad-preview-${index}`, `bad preview ${index}`, {
				preview: (() => answer) as unknown as () => RowPreview,
			}),
		);
	}

	for (const [index] of answers.entries()) {
		const live = selectedStyleOf(shell, `acme.bad-preview-${index}`);
		assert.doesNotThrow(() => cardStylePreview(live));
		assert.equal(cardStylePreview(live), undefined, "a malformed answer is no picture");
	}

	const refused = reportOf("acme").refused.filter((entry) => entry.code === "provider-threw");
	assert.equal(refused.length, answers.length, "one report per style, naming each answer");
	for (const entry of refused) {
		assert.match(entry.detail ?? "", /title, sample/, "the report says the shape that was asked for");
	}
	assert.match(refused[4]?.detail ?? "", /an object/, "an unknown payload is printed, not inspected further");
	assert.equal(lineValues(shell).length, answers.length, "every value keeps its place on the line");
});

// ---------------------------------------------------------------------------------------------
// The selection: what the user picked, read once through the seam
// ---------------------------------------------------------------------------------------------

test("resolve answers native while nothing is selected", () => {
	const shell = shellFor("acme");
	shell.cardStyles.register(style("acme.chrome", "chrome"));
	install(() => undefined);

	assert.deepEqual(shell.cardStyles.resolve(), { kind: "native" }, "no selection leaves the host's own card");
});

test("resolve answers the live style the user selected, and the host's own values are native", () => {
	const shell = shellFor("acme");
	const chrome = style("acme.chrome", "chrome");
	shell.cardStyles.register(chrome);
	const reads = install(selecting("acme.chrome"));

	const answer = shell.cardStyles.resolve();
	assert.equal(answer.kind, "design");
	assert.equal(answer.kind === "design" ? answer.style.id : undefined, "acme.chrome");
	assert.deepEqual(reads.map((read) => read[0]), ["card-style"], "the switch belongs to the card-style space");

	// `neon` / `float` are the HOST's own values: the user picking one picked no plugin style, so the
	// answer is the host's own card and never `missing`.
	install(selecting("neon"));
	assert.deepEqual(shell.cardStyles.resolve(), { kind: "native" });
	install(selecting("float"));
	assert.deepEqual(shell.cardStyles.resolve(), { kind: "native" });
	install(selecting("native"));
	assert.deepEqual(shell.cardStyles.resolve(), { kind: "native" });
});

test("a selected style that was withdrawn answers missing with the id it named", () => {
	const shell = shellFor("acme");
	const dispose = shell.cardStyles.register(style("acme.chrome", "chrome"));
	shell.cardStyles.register(style("acme.glass", "glass"));
	install(selecting("acme.chrome"));
	assert.equal(shell.cardStyles.resolve().kind, "design");

	dispose();
	assert.deepEqual(
		shell.cardStyles.resolve(),
		{ kind: "missing", id: "acme.chrome" },
		"the switch is still there, the value the user picked is not",
	);
	assert.deepEqual(selectionProblems(), [], "the answer IS the report a caller acts on");
});

test("resolve never throws on a reader that throws or on a hostile answer", () => {
	const shell = shellFor("acme");
	shell.cardStyles.register(style("acme.chrome", "chrome"));
	setSelectionStore(() => {
		throw new Error("store exploded");
	});

	assert.doesNotThrow(() => shell.cardStyles.resolve(), "a host's failure never lands in plugin code");
	assert.deepEqual(shell.cardStyles.resolve(), { kind: "native" });
	const problems = selectionProblems();
	assert.equal(problems.length, 1, "one failure, one record");
	assert.equal(problems[0]?.selection, "card-style");
	assert.equal(problems[0]?.kind, "reader-threw");
	assert.match(problems[0]?.detail ?? "", /store exploded/);

	setSelectionStore(() => 42 as unknown as string);
	assert.deepEqual(shell.cardStyles.resolve(), { kind: "native" }, "a non-string answer names no style");
});

test("the standalone resolver reads the same seam the handle does", () => {
	const shell = shellFor("acme");
	shell.cardStyles.register(style("acme.chrome", "chrome"));
	install(selecting("acme.chrome"));

	assert.deepEqual(resolveCardStyleSelection(), shell.cardStyles.resolve(), "one seam, one answer");
});

test("a second module evaluation writes and reads the one state on the symbol slot", async () => {
	const shell = shellFor("acme");
	shell.cardStyles.register(style("acme.chrome", "chrome"));
	install(selecting("acme.chrome"));

	const specifier = "../../src/contract/card-styles.ts?second-copy";
	const fresh = (await import(specifier)) as typeof import("../../src/contract/card-styles.ts");
	assert.notEqual(fresh.registerCardStyle, registerCardStyle, "the second evaluation is a fresh module instance");
	assert.deepEqual(fresh.cardStyleValues(), shell.cardStyles.lines(), "and it sees the same line");
	assert.equal(fresh.selectCardStyle(() => "acme.chrome").kind, "design", "and the same selection");
});

/** The style one live id answers right now, without going through the user's selection twice. */
function selectedStyleOf(shell: ReturnType<typeof shellFor>, id: string): CardStyle {
	install(selecting(id));
	const style = selectedStyle(shell);
	install(() => undefined);
	return style;
}
