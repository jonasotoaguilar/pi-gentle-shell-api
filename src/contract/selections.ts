// T8 / S2, S5: what a switch draws is the value the USER picked, and the store that holds it is the
// host's, not any plugin's.
//
// A design line is a switch, and a switch has a current value. That value is user state: one person
// sets it once and every plugin that contributes to that line — this process may hold several, each
// with its own inlined copy of this package — must read the same answer. It therefore does not live
// in an owner's store (which is keyed by one owner) and not on module scope either: `setSelectionStore`
// installs the one reader on a `Symbol.for` slot, so the copy that installs it and the copy that reads
// it meet at the same object (ADR 0004).
//
// Reading it is always defensive, because the store is the host's code:
//
// - no reader installed, or a non-function left on the slot, is `no-reader` and reads as "no
//   selection", so the host's own card draws;
// - a reader that throws is `reader-threw`, for the same reason;
// - an answer that is neither `undefined` nor a non-empty string is `invalid-answer`.
//
// The reserved labels `native` / `default` are the host's own words for "no design chosen", so they
// read as no selection without being reported: a host stores them all the time. Every other failure
// is reported once per (space, switch, cause), because a resolve runs on every pass and an unchanged
// failure is one fact about one switch, not one fact per frame.
//
// The four answers a resolve can give belong to the design modules, which own the lines, and the
// selection is read FIRST, because user state outlives the designs that made the switch: `native` (the
// switch holds nothing), `design`, `missing` (the selected design was withdrawn — also when nothing
// claims the call any more), and `not-covered` (the selected value IS live on the line but never
// claimed this call). A card-style resolve has no `not-covered`, because the host always paints that
// one line. This module is only the seam between those lines and the user's store.

import { selectCardStyle } from "./card-styles.ts";
import { describeValue, isRecord } from "./input.ts";
import { selectMessageDesign, selectMessageDesignFollow } from "./message-designs.ts";
import { selectToolDesign } from "./tool-designs.ts";
import type {
	CardStyleSelection,
	MessageDesignFollow,
	MessageDesignFollowAnswer,
	MessageDesignSelection,
	SelectionKind,
	SelectionProblem,
	SelectionProblemKind,
	SelectionReader,
	ToolDesignSelection,
} from "./types.ts";

/** Process-wide, versioned key a host reaches with `Symbol.for`, not with an import. */
export const SELECTION_STORE = Symbol.for("gentle-pi.shell-api/v2/selections");

/** The labels a host stores to mean its own output, so they answer `native` and name no design. */
const RESERVED_SELECTIONS: readonly string[] = Object.freeze(["native", "default"]);

/** What the slot holds: the reader a host installed and the failures the readers produced. */
interface SelectionStoreState {
	reader?: SelectionReader;
	/** One record per (space, switch, cause), so a per-pass read cannot grow this without end. */
	readonly problems: SelectionProblem[];
}

type SymbolHolder = { [key: symbol]: unknown };

function selectionState(): SelectionStoreState {
	const holder = globalThis as unknown as SymbolHolder;
	const current = holder[SELECTION_STORE];
	if (isSelectionState(current)) return current;
	const created: SelectionStoreState = { problems: [] };
	holder[SELECTION_STORE] = created;
	return created;
}

/** A value another copy left on the slot counts only when it has the shape of this state. */
function isSelectionState(value: unknown): value is SelectionStoreState {
	if (!isRecord(value)) return false;
	return Array.isArray(value["problems"]);
}

/**
 * Install the one function that answers what a switch is set to. `undefined` (or anything else that
 * is not a function) removes it, which is the normal state of a shell whose host keeps no selections:
 * the host's own output then stands for every line.
 */
export function setSelectionStore(reader: SelectionReader | undefined): void {
	const state = selectionState();
	if (typeof reader === "function") {
		state.reader = reader;
		return;
	}
	delete state.reader;
}

/** Every read of the selection store that produced no selection, deduplicated, oldest first. */
export function selectionProblems(): readonly SelectionProblem[] {
	return Object.freeze([...selectionState().problems]);
}

/**
 * The id the user selected on one switch, or `undefined` when there is none. Never throws and never
 * guesses: anything the host's store cannot answer leaves the line with no selection, which the
 * design modules read as "the host's own card".
 */
function readSelection(kind: SelectionKind, key: string): string | undefined {
	const reader = selectionState().reader;
	if (typeof reader !== "function") {
		reportProblem(
			kind,
			key,
			"no-reader",
			`no selection store is installed, so ${switchText(kind, key)} has no selection and the host's own output stands; install one with setSelectionStore(reader)`,
		);
		return undefined;
	}
	let answer: unknown;
	try {
		answer = reader(kind, key);
	} catch (error) {
		reportProblem(
			kind,
			key,
			"reader-threw",
			`the selection store threw while reading ${switchText(kind, key)} (${errorText(error)}); the switch answers with the host's own output`,
		);
		return undefined;
	}
	if (answer === undefined) return undefined;
	if (typeof answer !== "string") {
		reportProblem(
			kind,
			key,
			"invalid-answer",
			`the selection store answered with ${describeValue(answer)} instead of a design id, so ${switchText(kind, key)} has no selection`,
		);
		return undefined;
	}
	// An id is stored verbatim; only emptiness is judged, so a padded id still names the design the
	// host wrote rather than a trimmed one this module invented.
	if (answer.trim().length === 0) {
		reportProblem(
			kind,
			key,
			"invalid-answer",
			`the selection store answered with an empty string, which names no design, so ${switchText(kind, key)} has no selection`,
		);
		return undefined;
	}
	if (RESERVED_SELECTIONS.includes(answer)) return undefined;
	return answer;
}

/**
 * The message a thrown value reads as, without trusting it to have a `message`. The store is the
 * host's code, so a throw can be anything at all and the report still has to name a cause.
 */
function errorText(error: unknown): string {
	if (error instanceof Error) return error.message;
	return describeValue(error);
}

/** One switch as a sentence, so a report stands on its own. */
function switchText(kind: SelectionKind, key: string): string {
	if (kind === "tool") return `the card line ${JSON.stringify(key)}`;
	if (kind === "message") return `the message line ${JSON.stringify(key)}`;
	return `the card-style line ${JSON.stringify(key)}`;
}

/** Record one failed read, at most once per (space, switch, cause). */
function reportProblem(
	selection: SelectionKind,
	key: string,
	kind: SelectionProblemKind,
	detail: string,
): void {
	const state = selectionState();
	const seen = state.problems.some(
		(problem) => problem.selection === selection && problem.key === key && problem.kind === kind,
	);
	if (seen) return;
	state.problems.push(Object.freeze({ selection, key, kind, detail }));
}

/**
 * What draws one tool's card for one call right now, given the value the user picked on each line
 * that claims it. Never throws, whatever the store answers.
 */
export function resolveToolDesignSelection(tool: string, args?: unknown): ToolDesignSelection {
	return selectToolDesign(tool, args, (line) => readSelection("tool", line));
}

/** What paints one custom message type right now, given the value the user picked on its line. */
export function resolveMessageDesignSelection(customType: string): MessageDesignSelection {
	return selectMessageDesign(customType, (selection, line) => readSelection(selection, line));
}

/**
 * What one follow answers right now: whether the tool design it names is live at all, and whether
 * that design is the value the user selected on its line. A live target nobody selected is `found`
 * and not `active`, so a following design paints nothing until the user turns its switch on.
 */
export function resolveMessageDesignFollow(follow: MessageDesignFollow): MessageDesignFollowAnswer {
	return selectMessageDesignFollow(follow, (line) => readSelection("tool", line));
}

/**
 * Which card style draws the card right now. The one `Card style` line always exists because the host
 * paints it, so this resolver answers native / design / missing and knows no `not-covered`.
 */
export function resolveCardStyleSelection(): CardStyleSelection {
	return selectCardStyle((key) => readSelection("card-style", key));
}
