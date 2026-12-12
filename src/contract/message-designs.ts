// T8 / S2, S5: a message design is one VALUE on a shared `Message <line>` switch.
//
// The line is a JOIN POINT, like a card line: two owners may contribute values to one switch. A custom
// TYPE is not a join point: one design line owns it, because two switches that could both paint one
// message leave the user with a choice that cannot be honoured. A second LINE claiming an owned type
// is therefore refused whole and reported, while several values of the one owning line may cover the
// same type — those are that switch's values.
//
// The `label` is literally the text on the switch, so it must be unique on its line across owners,
// and `native` / `default` are refused as a LABEL and as an ID: they already mean the host's own
// output, a switch stores them to say "no design chosen", so a design carrying one could never be
// selected — the user would see it as current while nothing changed.
//
// A design that FOLLOWS a tool design contributes no value of its own: it takes no label and no type
// claim, and it is in force while the tool design it names is live AND is the value the user selected
// on that line.
//
// A batch is all-or-nothing: everything is planned against a copy of the live state and installed
// only when every member passed, so a refusal leaves the previous state exactly as it was.

import { isRecord, isText, readField } from "./input.ts";
import { compareOrdered, sortableOrder, type Ordered } from "./order.ts";
import { checkOwner } from "./owner.ts";
import { ID_RULE, entriesOf, installEntry, noop, readId, recordRefusal } from "./registry.ts";
import { hasToolDesign } from "./tool-designs.ts";
import type {
	Disposer,
	MessageDesignFollow,
	MessageDesignFollowAnswer,
	MessageDesignInput,
	MessageDesignLine,
	MessageDesignSelection,
	MessageDesignValue,
	RefusalCode,
} from "./types.ts";

/** The keyed surface message designs live on. The line itself is not a key: it is a join point. */
const MESSAGE_DESIGN_SURFACE = "message-designs";

const SHAPE_RULE =
	"exactly one of `customType` / (`line` + `types`) is required: `{ customType, … }` gives the type its own line, `{ line, types, … }` paints several types from one line";

const TYPES_RULE =
	"`types` must be a non-empty array of distinct custom types; a line that lists no type paints nothing, and a repeated type would claim it twice";

const LABEL_RULE = "`label` must be a non-empty string: it is the value a human reads on the switch";

const APPLY_RULE = "`apply` must be a function `(lines, ctx)` returning the rows to draw";

const PREVIEW_RULE = "`preview`, when declared, must be a function `() => ({ title, sample })`";

const FOLLOWS_RULE = "`follows`, when declared, must be `{ line, id }` with both a non-empty string";

const RESERVED_VALUES: readonly string[] = Object.freeze(["native", "default"]);

/** One stored design: the owner's declaration plus what a resolve reads without re-parsing it. */
interface StoredMessageDesign {
	readonly owner: string;
	readonly id: string;
	readonly scope: "type" | "line";
	readonly line: string;
	readonly types: readonly string[];
	readonly label: string;
	readonly order?: number;
	/** The tool design this one follows instead of having a value of its own. */
	readonly follow: MessageDesignFollow | undefined;
	/** The plugin's own declaration, kept by reference so `apply` and `preview` stay live. */
	readonly design: MessageDesignInput;
}

/** Why one design did not become live: the rule, the key and the sentence a maintainer reads. */
interface DesignProblem {
	readonly key: string;
	readonly code: RefusalCode;
	readonly detail: string;
}

type DesignPlan = { readonly value: StoredMessageDesign } | { readonly problem: DesignProblem };

/**
 * Register one design, or several as ONE all-or-nothing batch, and return a disposer that withdraws
 * exactly what this call stored. A replaced design's disposer is a no-op afterwards.
 */
export function registerMessageDesigns(
	owner: string,
	input: MessageDesignInput | readonly MessageDesignInput[],
): Disposer {
	const ownerIssue = checkOwner(owner);
	if (ownerIssue !== undefined) {
		recordRefusal(owner, MESSAGE_DESIGN_SURFACE, "message design", "invalid-owner", ownerIssue.detail);
		return noop;
	}
	const live = liveMessageDesigns();
	const planned: StoredMessageDesign[] = [];
	for (const candidate of batchOf(input)) {
		const plan = planDesign(owner, candidate);
		if ("problem" in plan) return refuse(owner, plan.problem);
		// The identity this member replaces withdraws first: a re-registration is a replacement, so the
		// design it replaces must not read as another design claiming its label or its type.
		withdraw(live, plan.value);
		const conflict = conflictOf(plan.value, live);
		if (conflict !== undefined) return refuse(owner, conflict);
		live.push(plan.value);
		planned.push(plan.value);
	}
	if (planned.length === 0) return noop;
	const disposers = planned.map((value) => installEntry(MESSAGE_DESIGN_SURFACE, owner, identityOf(value), value));
	return () => {
		for (const dispose of disposers) dispose();
	};
}

/**
 * How this module asks what a line is set to: the space the line lives in, plus its key. A follow is
 * decided by a CARD line, so one lookup has to reach both stores — a message design never reads the
 * card store behind the user's back and never reads the message store for a card switch.
 */
export type MessageSelectionLookup = (selection: "tool" | "message", line: string) => string | undefined;

/**
 * What paints one custom type right now, given the value the user selected on its line. Never throws.
 *
 * A type no live design claims any more still keeps its own `Message <type>` switch, because a
 * selection is USER state: a value the user set there answers `missing` with the id it names, or
 * `native` when the switch holds nothing, instead of reading as a `default` nobody can explain. A
 * design that FOLLOWS a card switch is answered next, decided by that switch
 * and by nothing else — no stored value on the message side may veto it, and none is needed to turn it
 * on. A following design nobody switched on paints nothing, so the type then falls back to the line's
 * own values; if it has none, the answer is `native`.
 *
 * The line that owns the type answers with the value the user picked on it: `missing` when that value
 * names a design the line no longer holds, and `not-covered` when the value the user picked is live
 * on the line but never claimed THIS type, so a grouped line cannot quietly paint a message it never
 * claimed.
 */
export function selectMessageDesign(customType: string, read: MessageSelectionLookup): MessageDesignSelection {
	if (typeof customType !== "string") return Object.freeze({ kind: "native" });
	const live = sortedDesigns(liveMessageDesigns());
	const claimed = live.filter((design) => design.types.includes(customType));
	if (claimed.length === 0) {
		// No live claim on the type. A value still stored for it names a design that was withdrawn, and
		// saying so is what lets the caller draw the host's own output and REPORT it rather than quietly
		// reading as the host's default. This is the one path that opens the store for an unclaimed type.
		const stored = read("message", customType);
		if (stored === undefined) return Object.freeze({ kind: "native" });
		return Object.freeze({ kind: "missing", id: stored });
	}

	// The follow is answered live, from the card-design registry, so a target that registers, is
	// selected or goes away later flips this design without a re-registration.
	const activeFollow = claimed.find(
		(design) =>
			design.follow !== undefined &&
			selectMessageDesignFollow(design.follow, (line) => read("tool", line)).active,
	);
	if (activeFollow !== undefined) return Object.freeze({ kind: "design", design: activeFollow.design });

	// A following design contributes no value, so the switch that decides this type is the one line
	// with designs of its own.
	const line = claimed.find((design) => design.follow === undefined);
	if (line === undefined) return Object.freeze({ kind: "native" });
	const stored = read("message", line.line);
	if (stored === undefined) return Object.freeze({ kind: "native" });
	const chosen = live.find(
		(design) =>
			design.follow === undefined &&
			design.scope === line.scope &&
			design.line === line.line &&
			design.id === stored,
	);
	if (chosen === undefined) return Object.freeze({ kind: "missing", id: stored });
	if (!chosen.types.includes(customType)) return Object.freeze({ kind: "not-covered" });
	return Object.freeze({ kind: "design", design: chosen.design });
}

/**
 * What one follow answers right now: whether a live, selectable tool design answers that line and id
 * at all, and whether it is the value the user actually selected there. `active` is what turns a
 * following message design on, so a live target nobody selected reads as `found` and not `active`.
 */
export function selectMessageDesignFollow(
	follow: MessageDesignFollow,
	readSelection: (line: string) => string | undefined,
): MessageDesignFollowAnswer {
	const lineValue = readField(follow, "line");
	const idValue = readField(follow, "id");
	const line = isText(lineValue) ? lineValue : "";
	const id = isText(idValue) ? idValue : "";
	const found = line !== "" && id !== "" && hasToolDesign(line, id);
	// A follow with no live target paints nothing, so the store is not asked on its behalf.
	const selected = found ? readSelection(line) : undefined;
	return Object.freeze({ line, found, active: found && selected === id });
}

/** Every message line with its switch values, in `(order, owner, id)` order and never in load order. */
export function messageDesignLines(): readonly MessageDesignLine[] {
	const lines: Array<{ scope: "type" | "line"; line: string; types: string[]; values: MessageDesignValue[] }> = [];
	const byKey = new Map<string, (typeof lines)[number]>();
	for (const design of sortedDesigns(liveMessageDesigns())) {
		// A following design contributes no value, so it defines no line and adds no value to one.
		if (design.follow !== undefined) continue;
		const key = JSON.stringify([design.scope, design.line]);
		let line = byKey.get(key);
		if (line === undefined) {
			line = { scope: design.scope, line: design.line, types: [], values: [] };
			byKey.set(key, line);
			lines.push(line);
		}
		for (const type of design.types) if (!line.types.includes(type)) line.types.push(type);
		line.values.push({ owner: design.owner, id: design.id, label: design.label });
	}
	return Object.freeze(
		lines.map((line) =>
			Object.freeze({
				scope: line.scope,
				line: line.line,
				types: Object.freeze([...line.types]),
				values: Object.freeze(line.values.map((value) => Object.freeze(value))),
			}),
		),
	);
}

/** Read one registration into the stored shape, refusing the fields that can never work. */
function planDesign(owner: string, candidate: unknown): DesignPlan {
	const id = readId(readField(candidate, "id"));
	const key = id ?? "message design";
	if (!isRecord(candidate)) {
		return { problem: { key, code: "invalid-design", detail: `a message design must be an object carrying ${SHAPE_RULE}` } };
	}
	const hasType = candidate["customType"] !== undefined;
	const hasLine = candidate["line"] !== undefined || candidate["types"] !== undefined;
	if (hasType && hasLine) {
		return {
			problem: {
				key,
				code: "invalid-design",
				detail: "`customType` cannot be combined with `line` or `types`; a registration has exactly one shape. " + SHAPE_RULE,
			},
		};
	}
	if (!hasType && !hasLine) return { problem: { key, code: "invalid-design", detail: SHAPE_RULE } };
	if (id === undefined) return { problem: { key, code: "invalid-id", detail: ID_RULE } };

	let scope: "type" | "line";
	let line: string;
	let types: readonly string[];
	if (hasType) {
		const customType = candidate["customType"];
		if (!isText(customType)) {
			return { problem: { key, code: "invalid-design", detail: "`customType` must be a non-empty string; it is the message this design paints" } };
		}
		scope = "type";
		line = customType;
		types = Object.freeze([customType]);
	} else {
		const rawLine = candidate["line"];
		if (!isText(rawLine)) {
			return { problem: { key, code: "invalid-design", detail: "`line` must be a non-empty line id; it is the switch this design joins" } };
		}
		const read = readTypes(candidate["types"]);
		if ("problem" in read) return { problem: { key, code: "invalid-types", detail: read.problem } };
		scope = "line";
		line = rawLine;
		types = read.types;
	}

	const label = candidate["label"];
	if (!isText(label)) return { problem: { key, code: "invalid-name", detail: LABEL_RULE } };
	// The host's own words are refused under the code this surface already refuses them with, and the
	// sentence names the field that took one. An id is checked before the label because a switch stores
	// that word to mean "no design chosen": such a design could never be selected at all.
	if (RESERVED_VALUES.includes(id)) {
		return {
			problem: {
				key,
				code: "reserved-label",
				detail: `id ${JSON.stringify(id)} is reserved: "native" is the host's own identity and "default" is what the menu already shows for it`,
			},
		};
	}
	if (RESERVED_VALUES.includes(label)) {
		return {
			problem: {
				key,
				code: "reserved-label",
				detail: `label ${JSON.stringify(label)} is reserved: "native" is the host's own identity and "default" is what the menu already shows for it`,
			},
		};
	}
	if (typeof candidate["apply"] !== "function") return { problem: { key, code: "invalid-design", detail: APPLY_RULE } };
	const preview = candidate["preview"];
	if (preview !== undefined && typeof preview !== "function") {
		return { problem: { key, code: "invalid-design", detail: PREVIEW_RULE } };
	}
	const follow = readFollow(candidate["follows"]);
	if ("problem" in follow) return { problem: { key, code: "invalid-follows", detail: follow.problem } };

	const order = sortableOrder(candidate["order"]);
	const value: StoredMessageDesign = Object.freeze({
		owner,
		id,
		scope,
		line,
		types,
		label,
		...(order === undefined ? {} : { order }),
		follow: follow.follow,
		// The plugin's own object is kept by reference: `apply` and `preview` must stay the functions it
		// declared, and freezing another owner's object would be a write to state this module does not own.
		design: candidate as unknown as MessageDesignInput,
	});
	return { value };
}

/** Read a grouped design's type list: non-empty, text, distinct. */
function readTypes(value: unknown): { readonly types: readonly string[] } | { readonly problem: string } {
	if (!Array.isArray(value) || value.length === 0) return { problem: TYPES_RULE };
	const types: string[] = [];
	for (const type of value) {
		if (!isText(type)) return { problem: `${TYPES_RULE}, and every entry must be a non-empty custom type` };
		if (types.includes(type)) return { problem: `${TYPES_RULE}, and ${JSON.stringify(type)} is listed twice` };
		types.push(type);
	}
	return { types: Object.freeze(types) };
}

/** Read an optional `follows` declaration. */
function readFollow(value: unknown): { readonly follow: MessageDesignFollow | undefined } | { readonly problem: string } {
	if (value === undefined) return { follow: undefined };
	const line = readField(value, "line");
	const id = readField(value, "id");
	if (!isText(line) || !isText(id)) return { problem: FOLLOWS_RULE };
	return { follow: Object.freeze({ line, id }) };
}

/**
 * The collisions a design may not cause: a type another LINE already owns, and a label already read
 * on its line. A following design contributes no value and no claim, so it is exempt from both.
 */
function conflictOf(value: StoredMessageDesign, live: readonly StoredMessageDesign[]): DesignProblem | undefined {
	if (value.follow !== undefined) return undefined;
	for (const type of value.types) {
		const owner = live.find(
			(candidate) => candidate.follow === undefined && !sameLine(candidate, value) && candidate.types.includes(type),
		);
		if (owner === undefined) continue;
		return {
			key: value.id,
			code: "duplicate-type",
			detail:
				`message ${JSON.stringify(type)} is already owned by ${lineText(owner)} of owner ${JSON.stringify(owner.owner)}, ` +
				`so design ${JSON.stringify(value.id)} was refused whole; a custom type belongs to one line, or two switches could disagree about one message`,
		};
	}
	for (const candidate of live) {
		if (candidate.follow !== undefined || !sameLine(candidate, value) || candidate.label !== value.label) continue;
		return {
			key: value.id,
			code: "duplicate-value",
			detail:
				`label ${JSON.stringify(value.label)} is already used by design ${JSON.stringify(candidate.id)} of owner ` +
				`${JSON.stringify(candidate.owner)} on ${lineText(value)}; the label IS the value on the switch, so two of them reading the same cannot be told apart`,
		};
	}
	return undefined;
}

/** Record the one refusal a batch produced, and hand back the disposer that removes nothing. */
function refuse(owner: string, problem: DesignProblem): Disposer {
	// The sentence names the design it is about, so a reported refusal stands on its own line.
	recordRefusal(owner, MESSAGE_DESIGN_SURFACE, problem.key, problem.code, `design ${JSON.stringify(problem.key)}: ${problem.detail}`);
	return noop;
}

/** One line as a sentence: the type's own line, or the named line. */
function lineText(design: StoredMessageDesign): string {
	return design.scope === "type" ? `the type's own line ${JSON.stringify(design.line)}` : `the line ${JSON.stringify(design.line)}`;
}

function sameLine(left: StoredMessageDesign, right: StoredMessageDesign): boolean {
	return left.scope === right.scope && left.line === right.line;
}

/** The registry key of one design: its whole identity, encoded so no separator can be ambiguous. */
function identityOf(design: StoredMessageDesign): string {
	return JSON.stringify([design.scope, design.line, design.id]);
}

function withdraw(live: StoredMessageDesign[], value: StoredMessageDesign): void {
	const index = live.findIndex((candidate) => candidate.owner === value.owner && identityOf(candidate) === identityOf(value));
	if (index !== -1) live.splice(index, 1);
}

/** The batch a call registered: one design, or the array it passed. */
function batchOf(input: MessageDesignInput | readonly MessageDesignInput[]): readonly unknown[] {
	return Array.isArray(input) ? input : [input];
}

/** Every stored design, read from the registry so no second copy of the state can disagree with it. */
function liveMessageDesigns(): StoredMessageDesign[] {
	const designs: StoredMessageDesign[] = [];
	for (const entry of entriesOf(MESSAGE_DESIGN_SURFACE)) {
		if (isStoredMessageDesign(entry.value)) designs.push(entry.value);
	}
	return designs;
}

function isStoredMessageDesign(value: unknown): value is StoredMessageDesign {
	if (!isRecord(value)) return false;
	return (
		isText(value["owner"]) &&
		isText(value["id"]) &&
		isText(value["line"]) &&
		typeof value["label"] === "string" &&
		Array.isArray(value["types"])
	);
}

/** `(order, owner, id)`, with the line and the scope as the id's own tie-breakers. */
function sortedDesigns(designs: readonly StoredMessageDesign[]): readonly StoredMessageDesign[] {
	return [...designs].sort((left, right) => compareOrdered(orderedOf(left), orderedOf(right)));
}

function orderedOf(design: StoredMessageDesign): Ordered {
	return {
		owner: design.owner,
		id: JSON.stringify([design.line, design.scope, design.id]),
		...(design.order === undefined ? {} : { order: design.order }),
	};
}
