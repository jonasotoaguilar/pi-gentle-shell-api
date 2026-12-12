// T23 / S2, S5, S8: the message-design bridge — the renderer policy, the adoption pass and the
// `Cards` line — asserted without a host.
//
// Ported from `odd-worktree/tests/shell-api/message-design-wiring.test.ts`,
// `message-design-adoption.test.ts`, `message-design-rows.test.ts` and
// `message-design-claims.test.ts` (12e9b9a), adapted to the v2 contract:
//
// - the registry is the contract's (`registerMessageDesigns`, `(owner, id)` keys, one line owns a
//   type, a label is the value on the switch), so this file registers through a handle and reads the
//   contract's own projection (`messageDesignLines`) instead of a private registry;
// - the user's selection is the bridge's own state (the host half writes it) and the contract reads it
//   through `setSelectionStore`, so every case installs the bridge reader as the host would;
// - a design's `preview` is OPTIONAL in v2, so the line must answer a picture for a design that never
//   declared one (the oracle refused such a registration outright).
//
// Set aside verbatim, with the owning unit: `message-design-follows.test.ts` and
// `message-design-regressions.test.mjs` drive the oracle's registry, whose behaviour the contract owns
// (`tests/contract/message-designs.test.ts` and `selections.test.ts` pin it), and
// `message-design-pi-release.test.mjs` is a Pi-version coupling check for T24.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
	CONTRACT_VERSION,
	SELECTION_STORE,
	SHELL_API,
	createShellApi,
	messageDesignLines,
	reportOf,
	resolveCardStyleSelection,
	resolveMessageDesignSelection,
	setSelectionStore,
} from "../../src/contract/index.ts";
import type {
	CardStyleInput,
	MessageDesignContext,
	MessageDesignInput,
	Row,
	RowContext,
	SelectionKind,
} from "../../src/contract/index.ts";
import { snapshotProviders } from "../../src/bridge/bus.ts";
import {
	adoptCustomMessages,
	getMessageDesignAdoptionDiagnostics,
	resetMessageDesignAdoptionForTests,
} from "../../src/bridge/message-design-adoption.ts";
import {
	MESSAGE_DESIGN_DEFAULT_LABEL,
	MESSAGE_DESIGN_NATIVE,
	MESSAGE_DESIGN_ROWS_CATEGORY,
	MESSAGE_DESIGN_ROWS_PROVIDER_ID,
	getMessageDesignLineSelection,
	installMessageDesignRows,
	messageDesignLineNames,
	messageDesignRows,
	resetMessageDesignRowStateForTests,
	setMessageDesignLineSelection,
} from "../../src/bridge/message-design-rows.ts";
import {
	getMessageDesignFailures,
	messageDesignRenderer,
	resetMessageDesignFailuresForTests,
} from "../../src/bridge/message-design-wiring.ts";
import { resetRepaintForTests, setRepaintHost } from "../../src/bridge/repaint.ts";
import { rowNameProblem } from "../../src/bridge/row-names.ts";
import { readStoredSelection, getToolDesignSelection, setToolDesignSelection } from "../../src/bridge/tool-design-wiring.ts";

let configHome: string;
let previousConfigHome: string | undefined;
let frames = 0;
let storeReads = 0;

test.before(() => {
	configHome = mkdtempSync(join(tmpdir(), "gsb-message-designs-"));
	previousConfigHome = process.env.GENTLE_PI_CONFIG_HOME;
	process.env.GENTLE_PI_CONFIG_HOME = configHome;
});

test.after(() => {
	if (previousConfigHome === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
	else process.env.GENTLE_PI_CONFIG_HOME = previousConfigHome;
	rmSync(configHome, { recursive: true, force: true });
});

type SymbolHolder = { [key: symbol]: unknown };

const holder = (): SymbolHolder => globalThis as unknown as SymbolHolder;

/** The host's half of the selection seam: the bridge's ONE reader, counted so a cost bound is
 * observable. Production installs the same reader (`installToolDesignSelectionStore`). */
function installReader(): void {
	setSelectionStore((kind: SelectionKind, key: string) => {
		if (kind === "message") storeReads += 1;
		return readStoredSelection(kind, key);
	});
}

test.beforeEach(() => {
	rmSync(join(configHome, "gentle-shell"), { recursive: true, force: true });
	delete holder()[SHELL_API];
	// The selection store is the USER's state on its own slot, so it outlives the registry.
	delete holder()[SELECTION_STORE];
	resetMessageDesignAdoptionForTests();
	resetMessageDesignFailuresForTests();
	resetMessageDesignRowStateForTests();
	resetRepaintForTests();
	frames = 0;
	storeReads = 0;
	installReader();
});

const TYPE = "gentle-pi.exploration-budget";
const REMINDER = "gentle-pi.verifier-settle-reminder";

const shellFor = (owner: string) => createShellApi({ owner, contract: CONTRACT_VERSION });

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

/** A grouped design: one line, several types, and every owner's label is a value on it. */
function grouped(
	id: string,
	line: string,
	types: readonly string[],
	label: string,
	extra: Partial<MessageDesignInput> = {},
): MessageDesignInput {
	return { line, types, id, label, apply, ...extra };
}

const design = (extra: Partial<MessageDesignInput> = {}): MessageDesignInput =>
	ungrouped("acme.budget", TYPE, "budget", extra);

const options = { expanded: false, outputPad: 1 };

// ---------------------------------------------------------------------------------------------
// The renderer policy: a type nobody claimed
// ---------------------------------------------------------------------------------------------

const hostComponent = (rows: readonly string[]) => ({
	render: (width: number): readonly string[] => rows.map((row) => `${row}@${width}`),
});

const hostRendererFor = (rows: readonly string[]) => {
	const component = hostComponent(rows);
	return {
		component,
		renderer: (message: unknown, renderOptions: unknown, theme?: unknown): unknown => {
			void message;
			void renderOptions;
			void theme;
			return component;
		},
	};
};

test("S2: a type with no design hands the host's own component back by identity", () => {
	const host = hostRendererFor(["host frame"]);
	const renderer = messageDesignRenderer(TYPE, host.renderer);

	const built = renderer({ customType: TYPE }, options, {});

	assert.equal(built, host.component, "the host's component, not a copy and not a wrapper");
	assert.deepEqual(
		(built as { render(width: number): readonly string[] }).render(40),
		["host frame@40"],
		"and it draws exactly what it drew before the shell API existed",
	);
});

test("S2: a type with no design AND no host renderer answers `undefined` — Pi's own box", () => {
	const renderer = messageDesignRenderer(TYPE, undefined);
	assert.equal(renderer({ customType: TYPE }, options, {}), undefined, "the host's default box");
});

// ---------------------------------------------------------------------------------------------
// A type WITH a host renderer: rows in, rows out, the frame stays the host's
// ---------------------------------------------------------------------------------------------

test("S2: the design receives the host's rows AT the host's width, and returns the rows to draw", () => {
	shellFor("acme").messageDesigns.register(
		design({ apply: (lines, ctx: MessageDesignContext) => [...lines, `design ${ctx.customType} ${ctx.width}`] }),
	);
	setMessageDesignLineSelection(TYPE, "acme.budget");

	const host = hostRendererFor(["host frame"]);
	const component = messageDesignRenderer(TYPE, host.renderer)({ customType: TYPE }, options, {}) as {
		render(width: number): readonly string[];
	};

	assert.deepEqual(component.render(40), ["host frame@40", "design gentle-pi.exploration-budget 40"]);
});

test("S2: the design gets a COPY of the host's rows, so a mutation cannot corrupt the frame", () => {
	shellFor("acme").messageDesigns.register(
		design({
			apply: (lines: readonly string[]) => {
				(lines as string[]).push("mutated");
				return lines;
			},
		}),
	);
	setMessageDesignLineSelection(TYPE, "acme.budget");

	const host = hostRendererFor(["host frame"]);
	const component = messageDesignRenderer(TYPE, host.renderer)({ customType: TYPE }, options, {}) as {
		render(width: number): readonly string[];
	};

	assert.deepEqual(component.render(10), ["host frame@10", "mutated"]);
	assert.deepEqual(
		hostComponent(["host frame"]).render(10),
		["host frame@10"],
		"the host's own component still answers its own rows",
	);
});

test("S5: a design that throws leaves the host's rows on screen and is reported", () => {
	shellFor("acme").messageDesigns.register(
		design({
			apply: () => {
				throw new Error("kaboom");
			},
		}),
	);
	setMessageDesignLineSelection(TYPE, "acme.budget");

	const host = hostRendererFor(["host frame"]);
	const component = messageDesignRenderer(TYPE, host.renderer)({ customType: TYPE }, options, {}) as {
		render(width: number): readonly string[];
	};

	assert.deepEqual(component.render(20), ["host frame@20"], "the host's frame, untouched");
	assert.deepEqual(
		getMessageDesignFailures().map((failure) => failure.message),
		["kaboom"],
		"and one failure recorded",
	);
});

test("S5: a design that answers something other than rows loses its own output only", () => {
	shellFor("acme").messageDesigns.register(
		design({ apply: (() => "not rows") as unknown as MessageDesignInput["apply"] }),
	);
	setMessageDesignLineSelection(TYPE, "acme.budget");

	const host = hostRendererFor(["host frame"]);
	const component = messageDesignRenderer(TYPE, host.renderer)({ customType: TYPE }, options, {}) as {
		render(width: number): readonly string[];
	};

	assert.deepEqual(component.render(20), ["host frame@20"]);
	assert.equal(getMessageDesignFailures().length, 1, "reported, not swallowed");
});

// ---------------------------------------------------------------------------------------------
// The live selection and the context
// ---------------------------------------------------------------------------------------------

test("S2: the selection is read on EVERY pass, so a switch reaches a component already mounted", () => {
	shellFor("acme").messageDesigns.register(design());
	setMessageDesignLineSelection(TYPE, "acme.budget");

	const host = hostRendererFor(["host frame"]);
	const component = messageDesignRenderer(TYPE, host.renderer)({ customType: TYPE }, options, {}) as {
		render(width: number): readonly string[];
	};
	assert.deepEqual(component.render(30), ["host frame@30"]);

	// The user picks `default` AFTER the component was built: the next pass is the host's own rows.
	setMessageDesignLineSelection(TYPE, MESSAGE_DESIGN_NATIVE);
	assert.deepEqual(component.render(30), ["host frame@30"]);

	// And a different design of the same line takes over on the very next pass.
	shellFor("acme").messageDesigns.register(ungrouped("acme.other", TYPE, "other", { apply: () => ["other"] }));
	setMessageDesignLineSelection(TYPE, "acme.other");
	assert.deepEqual(component.render(30), ["other"]);
});

test("S2: the context carries the width, the type, Pi's options and the message by reference", () => {
	let seen: MessageDesignContext | undefined;
	shellFor("acme").messageDesigns.register(
		design({
			apply: (lines, ctx) => {
				seen = ctx;
				return [...lines];
			},
		}),
	);
	setMessageDesignLineSelection(TYPE, "acme.budget");

	const message = { customType: TYPE, content: "hello" };
	const theme = { name: "theme" };
	const component = messageDesignRenderer(TYPE, hostRendererFor(["frame"]).renderer)(
		message,
		{ expanded: true, outputPad: 2 },
		theme,
	) as { render(width: number): readonly string[] };
	component.render(72);

	assert.equal(seen?.width, 72);
	assert.equal(seen?.customType, TYPE);
	assert.equal(seen?.theme, theme, "the host's object, forwarded");
	assert.equal(seen?.render.message, message, "the message by reference, never a clone");
	assert.equal(seen?.render.expanded, true);
	assert.equal(seen?.render.outputPad, 2);
});

test("S2: `cardStyle` is resolved on access, at most once per pass", () => {
	shellFor("acme").cardStyles.register({
		id: "acme.lunar",
		label: "lunar",
		frame: { top: () => "top", line: (line) => line.text, bottom: () => "bottom" },
	} satisfies CardStyleInput);
	let styleReads = 0;
	setSelectionStore((kind: SelectionKind, key: string) => {
		if (kind === "card-style" && key === "style") {
			styleReads += 1;
			return "acme.lunar";
		}
		return kind === "message" ? ((storeReads += 1), readStoredSelection(kind, key)) : undefined;
	});

	let first: unknown;	let second: unknown;
	shellFor("acme").messageDesigns.register(
		design({
			apply: (lines, ctx) => {
				// The consumer's painter needs the frame the user chose; the contract's own context does
				// not carry it, so the bridge answers it as an addition to that context.
				const extended = ctx as MessageDesignContext & { cardStyle?: unknown };
				first = extended.cardStyle;
				second = extended.cardStyle;
				return [...lines];
			},
		}),
	);
	setMessageDesignLineSelection(TYPE, "acme.budget");

	const component = messageDesignRenderer(TYPE, hostRendererFor(["frame"]).renderer)(
		{ customType: TYPE },
		options,
		{},
	) as { render(width: number): readonly string[] };
	component.render(10);

	assert.equal(first, second, "one answer per pass");
	assert.equal(styleReads, 1, "and one store read behind it");
	assert.deepEqual(first, resolveCardStyleSelection(), "the same selection a card line reads");
});

// ---------------------------------------------------------------------------------------------
// A claimed type with NO host renderer: the design owns the box
// ---------------------------------------------------------------------------------------------

test("S2: a claimed type with no host renderer is drawn by the design, not by default", () => {
	shellFor("acme").messageDesigns.register(
		ungrouped("acme.reminder", REMINDER, "reminder", {
			apply: () => ["╭─ reminder ─╮", "│ settle    │", "╰───────────╯"],
		}),
	);
	setMessageDesignLineSelection(REMINDER, "acme.reminder");

	const component = messageDesignRenderer(REMINDER, undefined)({ customType: REMINDER }, options, {}) as {
		render(width: number): readonly string[];
	};

	assert.deepEqual(component.render(40), ["╭─ reminder ─╮", "│ settle    │", "╰───────────╯"]);
});

test("S2: a host-less type hands the design the message's own body rows, plainly", () => {
	const seen: Array<readonly string[]> = [];
	shellFor("acme").messageDesigns.register(
		ungrouped("acme.reminder", REMINDER, "reminder", {
			apply: (lines) => {
				seen.push(lines);
				return ["own box"];
			},
		}),
	);
	setMessageDesignLineSelection(REMINDER, "acme.reminder");

	const component = messageDesignRenderer(REMINDER, undefined)(
		{ customType: REMINDER, content: "settle\nthe reminder" },
		options,
		{},
	) as { render(width: number): readonly string[] };
	component.render(40);

	assert.deepEqual(
		seen,
		[[`[${REMINDER}]`, "", "settle", "the reminder"]],
		"the body and its label, plainly: the design owns the frame around them",
	);
});

test("S2: a message body written as parts still reaches the design as text", () => {
	const seen: Array<readonly string[]> = [];
	shellFor("acme").messageDesigns.register(
		ungrouped("acme.reminder", REMINDER, "reminder", {
			apply: (lines) => {
				seen.push(lines);
				return ["own box"];
			},
		}),
	);
	setMessageDesignLineSelection(REMINDER, "acme.reminder");

	const component = messageDesignRenderer(REMINDER, undefined)(
		{
			customType: REMINDER,
			content: [
				{ type: "text", text: "first" },
				{ type: "image", data: "…" },
				{ type: "text", text: "second\nthird" },
			],
		},
		options,
		{},
	) as { render(width: number): readonly string[] };
	component.render(40);

	assert.deepEqual(seen, [[`[${REMINDER}]`, "", "first", "second", "third"]]);
});

test("S5: a failing own-the-box design leaves the message body on screen", () => {
	// The whole point of these messages is that the agent READS them: a design that throws must not
	// take the body with it. The rows it was handed are the fallback.
	shellFor("acme").messageDesigns.register(
		ungrouped("acme.reminder", REMINDER, "reminder", {
			apply: () => {
				throw new Error("boom");
			},
		}),
	);
	setMessageDesignLineSelection(REMINDER, "acme.reminder");

	const component = messageDesignRenderer(REMINDER, undefined)(
		{ customType: REMINDER, content: "the body the agent must read" },
		options,
		{},
	) as { render(width: number): readonly string[] };

	const rows = component.render(40);
	assert.ok(rows.some((row) => row.includes(REMINDER)), "the type is still on screen");
	assert.ok(rows.some((row) => row.includes("the body the agent must read")), "and the body");
	assert.deepEqual(getMessageDesignFailures().map((failure) => failure.message), ["boom"]);
});

test("S5: a body row wider than the terminal is wrapped, never dropped", () => {
	// Pi's main screen ABORTS the frame on a row wider than the terminal, and a message the agent must
	// read cannot be the thing that crashes it. Only the rows this module fabricates are measured.
	shellFor("acme").messageDesigns.register(
		ungrouped("acme.reminder", REMINDER, "reminder", {
			apply: () => {
				throw new Error("boom");
			},
		}),
	);
	setMessageDesignLineSelection(REMINDER, "acme.reminder");
	const body = "0123456789".repeat(5);

	const component = messageDesignRenderer(REMINDER, undefined)(
		{ customType: REMINDER, content: body },
		options,
		{},
	) as { render(width: number): readonly string[] };

	const rows = component.render(10);
	assert.deepEqual(
		rows.filter((row) => row.startsWith("0123")),
		["0123456789", "0123456789", "0123456789", "0123456789", "0123456789"],
		"four rows of ten plus the remainder, in order",
	);
	assert.ok(rows.every((row) => row.length <= 10), "nothing wider than the width it was given");
	assert.equal(rows.join("").includes(body), true, "and not one character withheld");
});

// ---------------------------------------------------------------------------------------------
// S5 — the collisions the oracle did not handle
// ---------------------------------------------------------------------------------------------

test("S5: a type belongs to ONE line, so a second line claiming it never paints it", () => {
	shellFor("acme").messageDesigns.register(ungrouped("acme.budget", TYPE, "budget"));
	shellFor("beta").messageDesigns.register(grouped("beta.loud", "alerts", [TYPE], "loud"));

	const beta = reportOf("beta");
	assert.equal(beta.refused[0]?.code, "duplicate-type", "the second claim is refused whole");
	assert.match(beta.refused[0]?.detail ?? "", /"acme"/, "and the refusal names the claiming owner");
	assert.deepEqual(
		messageDesignLines().map((line) => line.line),
		[TYPE],
		"the owner's line is the only one claiming the type",
	);

	// The refused line's value is user state nobody can honour: the renderer must never draw it.
	setMessageDesignLineSelection("alerts", "beta.loud");
	assert.deepEqual(
		resolveMessageDesignSelection(TYPE),
		{ kind: "native" },
		"the refused line owns no type, so only the owner's own line can answer",
	);

	const component = messageDesignRenderer(TYPE, hostRendererFor(["host frame"]).renderer)(
		{ customType: TYPE },
		options,
		{},
	) as { render(width: number): readonly string[] };
	assert.deepEqual(component.render(10), ["host frame@10"], "the owner's `default`: the host's frame");
});

test("S5: two owners with the same design id on one line: neither replaces the other", () => {
	// The oracle keyed a design by `(scope, line, id)`, so a second publisher using an id that was
	// already taken silently REPLACED the first design. The contract keys by `(owner, id)`, so both
	// survive, and the switch must still know which of them a stored id paints.
	const acme = ungrouped("shared.design", TYPE, "quiet");
	const beta = ungrouped("shared.design", TYPE, "loud");
	shellFor("acme").messageDesigns.register(acme);
	shellFor("beta").messageDesigns.register(beta);

	assert.deepEqual(reportOf("beta").replaced, [], "another owner's id is not this owner's replacement");
	assert.deepEqual(
		messageDesignLines()[0]?.values.map((value) => [value.owner, value.id, value.label]),
		[
			["acme", "shared.design", "quiet"],
			["beta", "shared.design", "loud"],
		],
		"both values are on the switch, in the contract's order",
	);

	// The switch stores an id, so the value the contract paints is the first of that id in its own
	// order — and the menu must mark exactly that value, never both.
	setMessageDesignLineSelection(TYPE, "shared.design");
	installMessageDesignRows();
	const rows = messageDesignRows();
	assert.deepEqual(
		rows.map((row) => [row.choice?.value, row.choice?.current()]),
		[
			[MESSAGE_DESIGN_DEFAULT_LABEL, false],
			["quiet", true],
			["loud", false],
		],
	);
	assert.deepEqual(resolveMessageDesignSelection(TYPE), { kind: "design", design: acme });
});

// ---------------------------------------------------------------------------------------------
// The adoption pass
// ---------------------------------------------------------------------------------------------

/**
 * The smallest faithful stand-in for Pi's `CustomMessageComponent`: it keeps the renderer it was
 * built with, calls it again on `rebuild()`, and falls back to its own box when the renderer answers
 * `undefined`.
 */
interface FakeMessage {
	message: { customType: string; content: unknown };
	customRenderer: unknown;
	/** What `rebuild()` stored: Pi renders THIS on every frame, it does not re-call the renderer. */
	component: unknown;
	expanded: boolean;
	/** Pi's own default box, present on a real component from construction. */
	box?: {
		paddingX?: number;
		render(width: number): readonly string[];
		setPaddingX?(padding: number): void;
	};
	outputPad?: number;
	rendererCalls: number;
	invalidations: number;
	rebuild(): void;
	invalidate(): void;
	setExpanded(expanded: boolean): void;
	render(width: number): readonly string[];
}

function fakeCustomMessage(
	customType: string,
	hostRows?: (message: unknown, options: unknown) => readonly string[],
): FakeMessage {
	const child: FakeMessage = {
		message: { customType, content: "hello" },
		customRenderer:
			hostRows === undefined
				? undefined
				: (message: unknown, messageOptions: unknown) => ({
						render: (width: number): readonly string[] =>
							hostRows(message, messageOptions).map((row) => `${row}@${width}`),
					}),
		component: undefined,
		expanded: false,
		rendererCalls: 0,
		invalidations: 0,
		// Exactly Pi: the renderer is invoked as a MEMBER, once per rebuild.
		rebuild(): void {
			child.rendererCalls += 1;
			child.component =
				typeof child.customRenderer === "function"
					? (child.customRenderer as (m: unknown, o: unknown, t: unknown) => unknown).call(
							child,
							child.message,
							{ expanded: child.expanded, outputPad: 1 },
							{},
						)
					: undefined;
		},
		invalidate(): void {
			child.invalidations += 1;
			child.rebuild();
		},
		setExpanded(expanded: boolean): void {
			if (child.expanded === expanded) return;
			child.expanded = expanded;
			child.rebuild();
		},
		render(width: number): readonly string[] {
			const component = child.component;
			if (component !== undefined) {
				return (component as { render(width: number): readonly string[] }).render(width);
			}
			return [`[${customType}] pi's own box@${width}`];
		},
	};
	child.rebuild();
	return child;
}

const container = (children: unknown[]): { children: unknown[] } => ({ children });

test("S2: a message of a type nobody claimed is left exactly as it was", () => {
	const child = fakeCustomMessage(TYPE, () => ["host frame"]);
	const before = child.customRenderer;

	const result = adoptCustomMessages(container([child]));

	assert.equal(result.scanned, 0, "no claim anywhere: not one child is looked at");
	assert.equal(result.adopted, 0);
	assert.equal(child.customRenderer, before, "the host's renderer, untouched");
	assert.equal(child.invalidations, 0, "and nothing rebuilt: no work, no bytes changed");
});

test("S2: a child that is not a custom message is not ours to touch", () => {
	// Something IS claimed, so the pass really walks the children; the strangers stay strangers.
	shellFor("acme").messageDesigns.register(design());
	const stranger = { render: () => ["rows"], toolName: "bash" };
	const result = adoptCustomMessages(container([stranger, 42, null]));

	assert.equal(result.scanned, 3);
	assert.equal(result.ignored, 3);
	assert.equal(result.adopted, 0);
});

test("S2: a container that is not a container is answered, never thrown at", () => {
	for (const notAContainer of [undefined, null, 42, {}, { children: "nope" }]) {
		assert.doesNotThrow(() => adoptCustomMessages(notAContainer));
		assert.equal(adoptCustomMessages(notAContainer).scanned, 0);
	}
});

test("S2: the first pass installs the design renderer and rebuilds the message ONCE", () => {
	const child = fakeCustomMessage(TYPE, () => ["host frame"]);
	shellFor("acme").messageDesigns.register(design());

	const result = adoptCustomMessages(container([child]));

	assert.equal(result.adopted, 1);
	assert.equal(child.invalidations, 1, "one rebuild, so the stored renderer is re-resolved");
	assert.notEqual(child.customRenderer, undefined, "the design renderer is in place");
	assert.deepEqual(getMessageDesignAdoptionDiagnostics().adoptedMessages, [
		{ customType: TYPE, messages: 1 },
	]);
});

test("S2: the second pass adopts nothing and rebuilds nothing", () => {
	const child = fakeCustomMessage(TYPE, () => ["host frame"]);
	shellFor("acme").messageDesigns.register(design());

	adoptCustomMessages(container([child]));
	const afterFirst = child.customRenderer;
	const result = adoptCustomMessages(container([child]));

	assert.equal(result.already, 1);
	assert.equal(result.adopted, 0);
	assert.equal(child.customRenderer, afterFirst, "the same renderer, not a second wrapper");
	assert.equal(child.invalidations, 1, "and no second rebuild");
});

test("S2: with `default` selected the host's own frame is drawn, byte for byte", () => {
	const child = fakeCustomMessage(TYPE, () => ["host frame"]);
	shellFor("acme").messageDesigns.register(design());
	adoptCustomMessages(container([child]));

	assert.deepEqual(child.render(40), ["host frame@40"], "exactly what Pi drew before the shell API");
});

test("S2: a selected design receives the host's rows at the message's width and returns the rest", () => {
	const child = fakeCustomMessage(TYPE, () => ["host frame"]);
	shellFor("acme").messageDesigns.register(design({ apply: (lines) => [...lines, "design row"] }));
	setMessageDesignLineSelection(TYPE, "acme.budget");
	adoptCustomMessages(container([child]));

	assert.deepEqual(child.render(40), ["host frame@40", "design row"]);
	assert.deepEqual(child.render(72), ["host frame@72", "design row"], "the width is read per pass");
});

test("S2: choosing a design AFTER the message was drawn reaches it on the next pass", () => {
	const child = fakeCustomMessage(TYPE, () => ["host frame"]);
	shellFor("acme").messageDesigns.register(design({ apply: (lines) => [...lines, "design row"] }));
	adoptCustomMessages(container([child]));
	assert.deepEqual(child.render(40), ["host frame@40"]);

	// The user picks the design: the action repaints, the pass sees the new selection, and the message
	// is rebuilt onto the design renderer. The reused raw host component could never draw it.
	setMessageDesignLineSelection(TYPE, "acme.budget");
	adoptCustomMessages(container([child]));
	assert.deepEqual(child.render(40), ["host frame@40", "design row"]);
});

test("S2: going back to `default` restores Pi's own output on the next pass", () => {
	const child = fakeCustomMessage(TYPE, () => ["host frame"]);
	shellFor("acme").messageDesigns.register(design({ apply: (lines) => [...lines, "design row"] }));
	setMessageDesignLineSelection(TYPE, "acme.budget");
	adoptCustomMessages(container([child]));
	assert.deepEqual(child.render(40), ["host frame@40", "design row"]);

	// `default` with a host renderer needs no rebuild: the component reads the live selection.
	setMessageDesignLineSelection(TYPE, MESSAGE_DESIGN_NATIVE);
	adoptCustomMessages(container([child]));
	assert.deepEqual(child.render(40), ["host frame@40"]);
});

test("S2: a message whose renderer cannot be replaced is reported and left alone", () => {
	const child = fakeCustomMessage(TYPE, () => ["host frame"]);
	const original = child.customRenderer;
	shellFor("acme").messageDesigns.register(design());
	Object.defineProperty(child, "customRenderer", {
		get: () => original,
		set: () => {
			// A host that refuses the assignment without throwing.
		},
		configurable: true,
	});

	const result = adoptCustomMessages(container([child]));

	assert.equal(result.failed, 1);
	assert.equal(
		getMessageDesignFailures().some((failure) => failure.customType === TYPE),
		true,
		"reported through the design bus's one failure channel",
	);
	assert.equal(child.customRenderer, original, "and the host's renderer was never replaced");
});

test("S2: a component that cannot be marked is never half-adopted, so passes cannot stack", () => {
	const child = fakeCustomMessage(TYPE, () => ["host frame"]);
	const original = child.customRenderer;
	shellFor("acme").messageDesigns.register(design());
	// A real Pi component this pass may not add an own symbol to: sealing it must be discovered
	// BEFORE the renderer is replaced, or every pass wraps the same message again.
	Object.preventExtensions(child);

	const first = adoptCustomMessages(container([child]));
	const second = adoptCustomMessages(container([child]));

	assert.equal(first.failed, 1);
	assert.equal(second.failed, 1, "still refused, never silently adopted twice");
	assert.equal(child.customRenderer, original, "the host's renderer was never replaced");
});

test("S2: the design draws the whole box, and `default` gives Pi's own box back after ONE rebuild", () => {
	const child = fakeCustomMessage(REMINDER);
	shellFor("acme").messageDesigns.register(
		ungrouped("acme.reminder", REMINDER, "reminder", {
			apply: () => ["╭─ reminder ─╮", "│ settle    │", "╰───────────╯"],
		}),
	);
	setMessageDesignLineSelection(REMINDER, "acme.reminder");

	adoptCustomMessages(container([child]));
	assert.equal(child.invalidations, 1, "the first adoption rebuilds the message");
	assert.deepEqual(child.render(40), ["╭─ reminder ─╮", "│ settle    │", "╰───────────╯"]);

	// The user goes back to `default`: the renderer must answer `undefined` again so Pi draws its box,
	// which is a different ANSWER from the same renderer, so exactly one rebuild happens.
	setMessageDesignLineSelection(REMINDER, MESSAGE_DESIGN_NATIVE);
	const pass = adoptCustomMessages(container([child]));
	assert.equal(pass.already, 1);
	assert.equal(child.invalidations, 2, "one more rebuild, never two");
	assert.deepEqual(child.render(40), [`[${REMINDER}] pi's own box@40`], "Pi's box, byte for byte");

	// And back again, still one rebuild per switch.
	setMessageDesignLineSelection(REMINDER, "acme.reminder");
	adoptCustomMessages(container([child]));
	assert.equal(child.invalidations, 3);
	assert.equal(child.render(40)[0], "╭─ reminder ─╮");
});

test("S2: own-the-box works for ANY custom type, not just the two Pi ships today", () => {
	const customType = "acme.custom-note";
	const child = fakeCustomMessage(customType);
	shellFor("acme").messageDesigns.register(
		ungrouped("acme.note", customType, "note", {
			apply: (_lines, ctx) => [`╭─ ${ctx.customType} @${ctx.width} ─╮`, "╰─────────╯"],
		}),
	);
	setMessageDesignLineSelection(customType, "acme.note");

	adoptCustomMessages(container([child]));

	assert.deepEqual(child.render(30), ["╭─ acme.custom-note @30 ─╮", "╰─────────╯"]);
});

test("S5: a host renderer that is a METHOD keeps its `this`, as Pi calls it", () => {
	const child = fakeCustomMessage(TYPE);
	let seenThis: unknown;
	child.customRenderer = function (this: unknown): unknown {
		seenThis = this;
		return { render: (): readonly string[] => ["host frame"] };
	};
	shellFor("acme").messageDesigns.register(design());
	setMessageDesignLineSelection(TYPE, "acme.budget");

	adoptCustomMessages(container([child]));
	child.render(40);

	assert.equal(seenThis, child, "the component Pi would have passed as `this`");
});

test("S2: with a host renderer, switching to `default` rebuilds nothing", () => {
	const child = fakeCustomMessage(TYPE, () => ["host frame"]);
	shellFor("acme").messageDesigns.register(design());
	setMessageDesignLineSelection(TYPE, "acme.budget");
	adoptCustomMessages(container([child]));
	assert.equal(child.invalidations, 1, "the adoption itself");

	setMessageDesignLineSelection(TYPE, MESSAGE_DESIGN_NATIVE);
	const pass = adoptCustomMessages(container([child]));

	assert.equal(pass.already, 1);
	assert.equal(
		child.invalidations,
		1,
		"the renderer reads the live selection, so a host-backed switch needs no rebuild",
	);
	assert.deepEqual(child.render(40), ["host frame@40"]);
});

test("S2: disposing the last design restores the host's renderer and stops paying per pass", () => {
	const child = fakeCustomMessage(TYPE, () => ["host frame"]);
	const original = child.customRenderer;
	const dispose = shellFor("acme").messageDesigns.register(design());
	setMessageDesignLineSelection(TYPE, "acme.budget");
	adoptCustomMessages(container([child]));
	assert.notEqual(child.customRenderer, original, "adopted");

	dispose();
	adoptCustomMessages(container([child]));

	assert.equal(child.customRenderer, original, "the host's renderer, back in place");
	assert.deepEqual(child.render(40), ["host frame@40"]);

	storeReads = 0;
	child.render(40);
	assert.equal(storeReads, 0, "no live claim: a render must not read the store any more");
});

test("S5: a failing design on a HOST-rendered message keeps the host's own frame", () => {
	const child = fakeCustomMessage(TYPE, () => ["host frame"]);
	shellFor("acme").messageDesigns.register(
		design({
			apply: () => {
				throw new Error("boom");
			},
		}),
	);
	setMessageDesignLineSelection(TYPE, "acme.budget");
	adoptCustomMessages(container([child]));

	assert.deepEqual(child.render(40), ["host frame@40"], "the host's frame, untouched");
});

test("S2: an external rebuild at `default` does not strand the design", () => {
	// Pi rebuilds on its own (`setExpanded`, a session switch, a reload) and calls the renderer with
	// whatever is selected then. A record that still believed a design was mounted would leave the
	// message on the raw host component and no design could ever reach it again.
	const child = fakeCustomMessage(TYPE, () => ["host frame"]);
	shellFor("acme").messageDesigns.register(design({ apply: (lines) => [...lines, "design row"] }));
	setMessageDesignLineSelection(TYPE, "acme.budget");
	adoptCustomMessages(container([child]));
	assert.deepEqual(child.render(40), ["host frame@40", "design row"]);

	setMessageDesignLineSelection(TYPE, MESSAGE_DESIGN_NATIVE);
	adoptCustomMessages(container([child]));
	child.setExpanded(true); // Pi's own rebuild, at `default`
	assert.deepEqual(child.render(40), ["host frame@40"]);

	setMessageDesignLineSelection(TYPE, "acme.budget");
	adoptCustomMessages(container([child]));
	assert.deepEqual(child.render(40), ["host frame@40", "design row"], "the design draws again");
});

test("S2: a message the host removed stops closing the fast path", () => {
	const child = fakeCustomMessage(TYPE);
	const frame = container([child]);
	const drop = shellFor("acme").messageDesigns.register(design());
	setMessageDesignLineSelection(TYPE, "acme.budget");
	adoptCustomMessages(frame);

	// The host drops the message before anybody disposes the design: the container the message was
	// adopted in is the only one that may conclude it is gone.
	frame.children.length = 0;
	adoptCustomMessages(frame);
	drop();

	let reads = 0;
	const other = fakeCustomMessage(REMINDER);
	Object.defineProperty(other, "message", {
		get: () => {
			reads += 1;
			return { customType: REMINDER, content: "hello" };
		},
		configurable: true,
	});
	adoptCustomMessages(container([other]));

	assert.equal(reads, 0, "nothing claimed and nothing mounted: no child is read again");
});

test("S2: the fallback box carries the message's CURRENT output padding", () => {
	// Pi applies padding to its default box only on its own default path, which a design bypasses.
	// After `setOutputPad(4)` the box still holds the padding it was born with, so a failing design
	// that rendered it as-is would answer a frame indented to a setting nobody has any more.
	const child = fakeCustomMessage(REMINDER);
	child.outputPad = 4;
	child.box = {
		paddingX: 2,
		setPaddingX(this: { paddingX?: number }, padding: number): void {
			this.paddingX = padding;
		},
		render(this: { paddingX?: number }): readonly string[] {
			return [`pad ${String(this.paddingX)}`];
		},
	};
	shellFor("acme").messageDesigns.register(
		ungrouped("acme.reminder", REMINDER, "reminder", {
			apply: () => {
				throw new Error("boom");
			},
		}),
	);
	setMessageDesignLineSelection(REMINDER, "acme.reminder");
	adoptCustomMessages(container([child]));

	assert.deepEqual(child.render(40), ["pad 4"], "the frame that failed shows the box at the padding NOW");
	// And then Pi draws its own box: the failed design is not retried while it is the selected one,
	// which is what lets Pi run the default path that POPULATES the box for the rest of the session.
	assert.deepEqual(child.render(40), [`[${REMINDER}] pi's own box@40`], "Pi's own next frame");
});

// ---------------------------------------------------------------------------------------------
// The `Cards` line
// ---------------------------------------------------------------------------------------------

const ctx = (): RowContext => ({ theme: "dark", configHome });

const rowsNow = (): readonly Row[] => {
	const provider = snapshotProviders().find((entry) => entry.id === MESSAGE_DESIGN_ROWS_PROVIDER_ID);
	assert.ok(provider !== undefined, "the shell API registers its own message-design line");
	return provider.rows(ctx());
};

const valuesOf = (rows: readonly Row[]): string[] => rows.map((row) => row.choice?.value ?? "");

/** The `●`/`○` line the host's renderer draws for one setting. */
const toggleLine = (rows: readonly Row[], setting: string): string => {
	const line = rows.filter((row) => row.choice?.setting === setting);
	return `${setting} ${line
		.map((row) => `${row.choice?.current() === true ? "●" : "○"} ${row.choice?.value ?? ""}`)
		.join("  ")}`;
};

test("S2: with no design the line contributes no row at all", () => {
	assert.deepEqual(messageDesignRows(), [], "an empty line would be worse than no line");
	assert.deepEqual(messageDesignLineNames(), []);
	installMessageDesignRows();
	assert.deepEqual(rowsNow(), [], "arming changes nothing while no design exists");
});

test("S2: one design yields `default` first and the design second, on ONE setting", () => {
	shellFor("acme").messageDesigns.register(design());

	const rows = messageDesignRows();
	assert.equal(rows.length, 2, "default plus one value");
	assert.equal(rows[0]?.choice?.value, MESSAGE_DESIGN_DEFAULT_LABEL, "default is the first value");
	assert.equal(rows[1]?.choice?.value, "budget", "then the design's label, never its id");
	assert.equal(rows[0]?.choice?.setting, rows[1]?.choice?.setting, "one line, coalesced by the host");
	assert.equal(rows[0]?.choice?.setting, messageDesignLineNames()[0]?.name, "named by the derived line");
});

test("S2: the line's name is `Message <words>` and passes the row-name rule", () => {
	shellFor("acme").messageDesigns.register(design());

	const name = messageDesignLineNames()[0]?.name ?? "";
	assert.match(name, /^Message /u, "the message surface's own word");
	assert.equal(rowNameProblem(name), undefined, `the derived name must satisfy the row-name rule: ${name}`);
});

test("S2: several values of one line are the values of ONE line, in the contract's order", () => {
	shellFor("beta").messageDesigns.register(grouped("beta.b", "alerts", [TYPE], "beta", { order: 1 }));
	shellFor("acme").messageDesigns.register(grouped("acme.z", "alerts", [REMINDER], "zulu", { order: 2 }));
	shellFor("acme").messageDesigns.register(grouped("acme.a", "alerts", ["acme.other"], "alpha", { order: 2 }));

	const rows = messageDesignRows();
	assert.deepEqual(
		valuesOf(rows),
		[MESSAGE_DESIGN_DEFAULT_LABEL, "beta", "alpha", "zulu"],
		"default, then `(order, owner, id)` — never load order",
	);
	assert.equal(new Set(rows.map((row) => row.choice?.setting)).size, 1, "and one setting for all of them");
});

test("S2: two lines are told apart, and neither name breaks the rule", () => {
	shellFor("acme").messageDesigns.register(design());
	shellFor("acme").messageDesigns.register(ungrouped("acme.reminder", REMINDER, "reminder"));

	const names = messageDesignLineNames().map((line) => line.name);
	assert.equal(new Set(names).size, 2, "two distinct names");
	for (const name of names) assert.equal(rowNameProblem(name), undefined, name);
	assert.deepEqual(
		messageDesignRows().map((row) => row.choice?.setting),
		[names[0], names[0], names[1], names[1]],
		"each line's values stay together, so the host draws two lines",
	);
});

test("S2: `current()` reads the live selection, and `default` is the identity `native`", () => {
	shellFor("acme").messageDesigns.register(design());
	assert.equal(messageDesignRows()[0]?.choice?.current(), true, "nothing chosen yet");
	assert.equal(messageDesignRows()[1]?.choice?.current(), false);

	setMessageDesignLineSelection(TYPE, "acme.budget");
	const rows = messageDesignRows();
	assert.equal(rows[0]?.choice?.current(), false, "the bullet left default");
	assert.equal(rows[1]?.choice?.current(), true, "and sits on the design");
	assert.equal(toggleLine(rows, rows[0]?.choice?.setting ?? ""), `${rows[0]?.choice?.setting} ○ default  ● budget`);
});

test("S2: an action persists FIRST, then asks for one frame, and a press that changes nothing is a no-op", async () => {
	shellFor("acme").messageDesigns.register(design());
	setRepaintHost({
		terminal: {},
		requestRender: () => {
			frames += 1;
		},
	});
	const rows = messageDesignRows();
	const chooseDesign = rows[1]?.action;
	const chooseDefault = rows[0]?.action;
	assert.ok(chooseDesign !== undefined && chooseDefault !== undefined);

	await chooseDesign();
	assert.equal(
		getMessageDesignLineSelection(TYPE),
		"acme.budget",
		"the value is written before anything repaints",
	);
	assert.equal(frames, 1, "one differential frame");

	const stored = JSON.parse(readFileSync(storePath(), "utf8")) as {
		values?: { selections?: unknown };
	};
	assert.ok(stored.values?.selections !== undefined, "the choice lands in the bridge's own store");

	await chooseDesign();
	assert.equal(frames, 1, "a press of the value in force asks for no frame");

	await chooseDefault();
	assert.equal(getMessageDesignLineSelection(TYPE), MESSAGE_DESIGN_NATIVE);
	assert.equal(frames, 2);
	assert.equal(messageDesignRows()[0]?.choice?.current(), true, "the bullet is back on default");
});

test("S2: a preview shows one row and says what the value paints", () => {
	shellFor("acme").messageDesigns.register(
		design({
			description: "spends the budget as a bar",
			preview: () => ({ title: "Messages · budget", sample: "budget  4 of 6 reads\nsecond row never drawn" }),
		}),
	);

	const preview = messageDesignRows()[1]?.preview();
	assert.equal(preview?.sample, "budget  4 of 6 reads", "the design's own preview, one row");
	assert.match(String(preview?.title), /budget/u);
});

test("S2: a design without a preview still gets a picture, from its own words", () => {
	// v2 makes `preview` optional; the row's own preview is not. The fallback depicts the value
	// literally instead of inventing a design.
	shellFor("acme").messageDesigns.register(design({ description: "spends the budget as a bar" }));

	const preview = messageDesignRows()[1]?.preview();
	assert.match(String(preview?.title), /budget/u, "the title names the value");
	assert.equal(preview?.sample, "spends the budget as a bar", "the author's one line about it");
});

test("S5: a throwing or malformed preview loses its own picture and nothing else", () => {
	shellFor("acme").messageDesigns.register(
		design({
			preview: () => {
				throw new Error("kaboom");
			},
		}),
	);
	assert.doesNotThrow(() => messageDesignRows()[1]?.preview());
	assert.match(String(messageDesignRows()[1]?.preview().sample), /budget/u, "the fallback still says");

	shellFor("beta").messageDesigns.register(
		ungrouped("beta.other", REMINDER, "beta other", { preview: () => ({ title: 1, sample: 2 }) as never }),
	);
	assert.match(
		String(messageDesignRows().at(-1)?.preview().sample),
		/beta other/u,
		"a malformed preview falls back to the label",
	);
});

test("S2: installing twice contributes the line once, and the disposer withdraws it", () => {
	shellFor("acme").messageDesigns.register(design());
	const dispose = installMessageDesignRows();
	installMessageDesignRows();

	assert.equal(
		snapshotProviders().filter((provider) => provider.id === MESSAGE_DESIGN_ROWS_PROVIDER_ID).length,
		1,
		"one provider, however many times the shell API armed",
	);

	dispose();
	assert.equal(
		snapshotProviders().filter((provider) => provider.id === MESSAGE_DESIGN_ROWS_PROVIDER_ID).length,
		0,
		"and the disposer withdraws it",
	);
});

test("S2: the line joins the host's own `Cards` page and carries a preview on every value", () => {
	shellFor("acme").messageDesigns.register(design());
	installMessageDesignRows();

	const provider = snapshotProviders().find((entry) => entry.id === MESSAGE_DESIGN_ROWS_PROVIDER_ID);
	assert.deepEqual(provider?.page, { host: MESSAGE_DESIGN_ROWS_CATEGORY }, "the host's page, never ours");
	assert.equal(MESSAGE_DESIGN_ROWS_CATEGORY, "Cards");

	for (const row of rowsNow()) {
		const preview = row.preview();
		assert.equal(typeof preview.title, "string");
		assert.ok(preview.title.length > 0, "the title names the row");
		assert.equal(typeof preview.sample, "string");
		assert.ok(preview.sample.length > 0, "the sample says what the value does");
		assert.doesNotMatch(preview.sample, /\n/u, "and a Message value draws ONE row");
	}

	const native = rowsNow().filter((row) => row.choice?.value === MESSAGE_DESIGN_DEFAULT_LABEL);
	assert.equal(native.length, 1, "the host's own `default` value is on the line");
	assert.match(native[0]?.preview().sample ?? "", /own output/u, "and says the host's output is untouched");
});

test("S2: a following design contributes no value of its own", () => {
	shellFor("acme").messageDesigns.register(
		ungrouped("acme.alert", TYPE, "quiet", { follows: { line: "cards", id: "acme.cards" } }),
	);

	assert.deepEqual(messageDesignRows(), [], "the tool line it follows is the switch, not this one");
});

test("S5: two owners, one line, one label: the menu keeps the owner's value and never the refused one", () => {
	shellFor("acme").messageDesigns.register(grouped("acme.quiet", "alerts", [TYPE], "quiet"));
	shellFor("beta").messageDesigns.register(grouped("beta.loud", "alerts", [REMINDER], "quiet"));

	assert.equal(reportOf("beta").refused[0]?.code, "duplicate-value", "the second label is refused");
	assert.deepEqual(
		new Set(messageDesignRows().map((row) => row.choice?.setting)).size,
		1,
		"one line on the menu, the owner's",
	);
	assert.deepEqual(valuesOf(messageDesignRows()), [MESSAGE_DESIGN_DEFAULT_LABEL, "quiet"]);
	assert.deepEqual(reportOf("acme").refused, [], "the keeper never sees a registration that did not happen");
});

test("S5: two owners claiming different types both keep their own line", () => {
	shellFor("acme").messageDesigns.register(grouped("acme.quiet", "alerts", [TYPE], "quiet"));
	shellFor("beta").messageDesigns.register(grouped("beta.loud", "others", [REMINDER], "loud"));

	assert.deepEqual(
		messageDesignLineNames().map((line) => line.types),
		[[TYPE], [REMINDER]],
		"each owner's line, told apart by its own derived name",
	);
	assert.deepEqual(valuesOf(messageDesignRows()), [
		MESSAGE_DESIGN_DEFAULT_LABEL,
		"quiet",
		MESSAGE_DESIGN_DEFAULT_LABEL,
		"loud",
	]);
});

const storePath = (): string => join(configHome, "gentle-shell", "gentle-shell-bridge.json");

test("S2: a stored choice survives a reload, because it lives in the bridge's own store", () => {
	const budget = design();
	shellFor("acme").messageDesigns.register(budget);
	setMessageDesignLineSelection(TYPE, "acme.budget");
	assert.equal(existsSync(storePath()), true, "the choice is on disk, not in this process");
	assert.equal(readStoredSelection("message", TYPE), "acme.budget", "and the contract's seam reads the same value");
	assert.deepEqual(resolveMessageDesignSelection(TYPE), { kind: "design", design: budget });
});

test("S2: writing a message selection never touches another switch space", () => {
	// The tool, message and card-style lines share ONE document and ONE reader (the contract asks with
	// `(kind, key)`), so a write to one space must leave every other space exactly as it was.
	setToolDesignSelection("bash", "acme.heading");
	assert.equal(getToolDesignSelection("bash"), "acme.heading", "the tool space holds a value");

	shellFor("acme").messageDesigns.register(design());
	setMessageDesignLineSelection(TYPE, "acme.budget");

	assert.equal(getToolDesignSelection("bash"), "acme.heading", "the tool space is untouched");
	assert.equal(readStoredSelection("message", TYPE), "acme.budget", "and the message space holds both");
	setMessageDesignLineSelection(REMINDER, MESSAGE_DESIGN_NATIVE);
	assert.equal(readStoredSelection("message", TYPE), "acme.budget", "one switch never overwrites another");
	assert.equal(getToolDesignSelection("bash"), "acme.heading");
});
