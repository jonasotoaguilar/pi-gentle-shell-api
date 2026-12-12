// Wiring the card-style repaint to a live TUI: the only way in, done once, with the same marker and
// generation discipline the rail backend uses.
//
// Ported from `odd-worktree/lib/shell-api/card-style-wiring.ts` and
// `odd-worktree/lib/shell-api/card-style-transform.ts` (12e9b9a), merged into one module and adapted to
// contract v2. What the contract owns is not re-implemented here: the selection is
// `resolveCardStyleSelection()`, and the chrome of ONE card is `frameCard(style, card)`. What this
// module owns is the two things the contract cannot know — WHERE the host's already-drawn cards are in
// a frame, and what the host's width discipline is — plus the walk to the component that renders them.
//
// ## The path, and why it is walked here
//
// Pi hands an extension a real `tui` only through `ctx.ui.setWidget`, and from there the conversation
// component is reachable in two ways:
//
// 1. `tui.children[0]` → the document container → `children[2]` (the chat container). `children` is a
//    declared member of the public `TUI` interface and Pi fills it in both renderer modes, document
//    first, so this is the primary hop.
// 2. `tui.layoutRoot` → its layout entries → the primary `ScrollView` → the scroll view's child → the
//    document → `children[2]`. `layoutRoot` is TypeScript-`private` and exists only on the fullscreen
//    renderer, so this is the secondary hop, tried when the first one does not land.
//
// Both end at the same component, and the marker below certifies the exact wrapper installed on it,
// read as an OWN property, so a rebind, a second arm or a second copy of this package reports
// `already-wrapped` instead of stacking a second transform.
//
// ## What the wrapper does
//
// It calls the host's own `render(width)` first (the host's failure path stays the host's), then hands
// the rows to `transformCardLines` (a pass-through unless a style is selected, and it never throws) and
// then to the contract's `applyTransforms`, which runs the registered transcript transforms in order
// over that output. The wrapper captures the generation it was created in: once
// `disableCardStyleTransform()` (or a reset) bumps it, a wrapper foreign code kept a reference to is a
// plain pass-through, not an injector.
//
// ## The rail surface
//
// On a transparent rail the host re-frames every section itself — host sections and contributed ones
// alike — and the FRAMED rows are the child of the rail's `ScrollView` in the layout tree
// (`lib/shell-sidebar-layout.ts:487-495`: the root's layout node is a `vstack` holding an `hstack`
// whose SECOND entry is that scroll view, and `ScrollView[LAYOUT_NODE]()` reports its child). Wrapping
// that child's `render(width)` is the one place that sees every rail frame AFTER the host framed it,
// which is what a repaint needs, and why a style reaches host sections and bridge sections without the
// bridge drawing either frame.
//
// The rail wrapper runs ONLY the card-style transform: the registered transcript transforms are the
// conversation's extension point, and handing a plugin's conversation rows to the rail would let it
// corrupt a surface it never asked for. Every absence is an outcome here too (`no-layout-root`,
// `no-sidebar`, `no-rail`), and each attempt records the surface's reach for the diagnostics record
// (`./repaint.ts`).
//
// ## Every absence is a reported state
//
// The `tui` is host state, so the walk never assumes a shape and never creates one: no tui, no
// children, a first child that is not the document, a document without a third child, a third child
// that cannot render, an accessor that throws — each is an outcome recorded for the diagnostics record
// (`no-tui`, `no-children`, `no-document`, `no-conversation`, `render-missing`, `wrong-shape`), and none
// of them throws. A session that never got a `tui` keeps `lastOutcome` undefined, which is reported as
// "not armed" rather than as a failure.
//
// This module is internal: `./bridge` does not re-export it (see the hoist note in the unit report).

import { getRepaintHost, recordSurfaceReach, type PaintSurface } from "./repaint.ts";
import { isRecord } from "../contract/input.ts";
import { frameCard } from "../contract/card-styles.ts";
import { resolveCardStyleSelection } from "../contract/selections.ts";
import { applyTransforms } from "../contract/transforms.ts";
import type { CardStyle } from "../contract/types.ts";

/** The layout protocol symbol, exactly as `pi-tui` defines it (`lib/shell-sidebar-layout.ts:18`). */
const LAYOUT_NODE: symbol = Symbol.for("@earendil-works/pi-tui/layout-node");

/** Own property on a wrapped component → the exact wrapper function this module installed. */
const TRANSFORM_WRAPPED: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/card-style/wrapped");

/** Process-global, like every other piece of bridge state. */
const WIRING_STATE: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/card-style/wiring");

/** Process-global frame state: what the last pass did per surface, and the failures it kept. */
const FRAME_STATE: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/card-style/frame");

/** Why the transform is (or is not) attached. Every value is reported, none is a throw. */
export type CardStyleInstallOutcome =
	| "wrapped"
	| "already-wrapped"
	| "no-tui"
	| "no-children"
	| "no-document"
	| "no-conversation"
	| "render-missing"
	| "no-layout-root"
	| "no-sidebar"
	| "no-rail"
	| "wrong-shape";

export interface InstallCardStyleResult {
	installed: boolean;
	outcome: CardStyleInstallOutcome;
	/** The component the wrapper landed on, when it landed. */
	component?: "chat" | "rail";
	/** Only for `wrong-shape`: the message a host accessor threw. */
	reason?: string;
}

export interface CardStyleWiringDiagnostics {
	/** Conversation components currently wrapped in this process. */
	wrapped: number;
	/** Present when at least one conversation component is wrapped. */
	component?: "chat";
	/** The most recent conversation install attempt's outcome; absent when never attempted. */
	lastOutcome?: CardStyleInstallOutcome;
	/** Only for `wrong-shape`: the reason, verbatim. */
	lastReason?: string;
	/** Rail components currently wrapped in this process; absent when a rail was never reached. */
	railWrapped?: number;
	/** The most recent rail install attempt's outcome; absent when never attempted. */
	lastRailOutcome?: CardStyleInstallOutcome;
	/** Only for a rail `wrong-shape`: the reason, verbatim. */
	lastRailReason?: string;
}

/** What one frame did, per surface: the diagnostics record reports it. */
export type CardStyleFrameOutcome =
	| { kind: "transformed"; owner: string; id: string; cards: number }
	| { kind: "pass-through"; reason: "native" | "missing" | "no-card" }
	| { kind: "failed"; owner: string; id: string; message: string };

/** One style whose frame was dropped by a failure, kept as data for the report. */
export interface CardStyleTransformFailure {
	readonly owner: string;
	readonly id: string;
	readonly message: string;
}

/** How many failures are kept for the diagnostics record. */
const MAX_FAILURES = 32;

/** The part of a component this module needs: Pi's `Component.render(width): string[]`. */
interface Renderable {
	render(width: number): readonly string[];
}

/** What a host-shaped component's `render` may be, before the wrapper checks it at runtime. */
type RenderFunction = Renderable["render"];

/** A walk's answer: the component, or the hop that failed. */
type ComponentFound = { found: true; component: Renderable } | { found: false; outcome: CardStyleInstallOutcome };

interface WrappedRecord {
	component: Renderable;
	original: RenderFunction;
	wrapper: RenderFunction;
	/** Which surface this record serves; one wrapper draws one surface. */
	surface: PaintSurface;
}

interface WiringState {
	/** Bumped by a disable/reset; a wrapper from an older generation is a pass-through. */
	generation: number;
	wrapped: WrappedRecord[];
	lastOutcome?: CardStyleInstallOutcome;
	lastReason?: string;
	lastRailOutcome?: CardStyleInstallOutcome;
	lastRailReason?: string;
}

interface FrameState {
	failures: CardStyleTransformFailure[];
	/** The most recent frame per SURFACE, so "the style is selected but the rail looks untouched" answers. */
	lastOutcomes: Partial<Record<PaintSurface, CardStyleFrameOutcome>>;
}

function wiringHost(): Record<symbol, WiringState | undefined> {
	return globalThis as unknown as Record<symbol, WiringState | undefined>;
}

function wiringState(): WiringState {
	const host = wiringHost();
	const existing = host[WIRING_STATE];
	if (existing !== undefined && typeof existing.generation === "number" && Array.isArray(existing.wrapped)) {
		return existing;
	}
	const created: WiringState = { generation: 0, wrapped: [] };
	host[WIRING_STATE] = created;
	return created;
}

function frameHost(): Record<symbol, FrameState | undefined> {
	return globalThis as unknown as Record<symbol, FrameState | undefined>;
}

function frameState(): FrameState {
	const host = frameHost();
	const existing = host[FRAME_STATE];
	if (isRecord(existing) && Array.isArray(existing.failures) && isRecord(existing.lastOutcomes)) {
		return existing;
	}
	const created: FrameState = { failures: [], lastOutcomes: {} };
	host[FRAME_STATE] = created;
	return created;
}

/** Diagnostics snapshot for the diagnostics record and for this module's own tests. */
export function getCardStyleWiringDiagnostics(): CardStyleWiringDiagnostics {
	const state = wiringState();
	const chat = state.wrapped.filter((record) => record.surface === "conversation").length;
	const rail = state.wrapped.filter((record) => record.surface === "rail").length;
	return {
		wrapped: chat,
		...(chat === 0 ? {} : { component: "chat" as const }),
		...(state.lastOutcome === undefined ? {} : { lastOutcome: state.lastOutcome }),
		...(state.lastReason === undefined ? {} : { lastReason: state.lastReason }),
		...(rail === 0 ? {} : { railWrapped: rail }),
		...(state.lastRailOutcome === undefined ? {} : { lastRailOutcome: state.lastRailOutcome }),
		...(state.lastRailReason === undefined ? {} : { lastRailReason: state.lastRailReason }),
	};
}

/** Test-only seam: forget every record, so one test cannot leak into another. */
export function resetCardStyleWiringForTests(): void {
	const state = wiringState();
	state.wrapped.length = 0;
	delete state.lastOutcome;
	delete state.lastReason;
	delete state.lastRailOutcome;
	delete state.lastRailReason;
	// Bump so a wrapper a previous test retained becomes a pass-through instead of injecting.
	state.generation += 1;
}

// ---------------------------------------------------------------------------------------------
// The frame, as the diagnostics record reads it
// ---------------------------------------------------------------------------------------------

/** What the last frame did on one surface, or `undefined` before that surface ran once. */
export function cardStyleFrameOutcome(
	surface: PaintSurface = "conversation",
): CardStyleFrameOutcome | undefined {
	const outcome = frameState().lastOutcomes[surface];
	return outcome === undefined ? undefined : { ...outcome };
}

/** The failures the last frames recorded, oldest first. */
export function cardStyleTransformFailures(): CardStyleTransformFailure[] {
	return frameState().failures.map((failure) => ({ ...failure }));
}

/** Test-only seam; deliberately not re-exported from `./bridge`. */
export function resetCardStyleTransformForTests(): void {
	const state = frameState();
	state.failures.length = 0;
	state.lastOutcomes = {};
}

function recordOutcome(surface: PaintSurface, outcome: CardStyleFrameOutcome): void {
	frameState().lastOutcomes[surface] = outcome;
}

/** Record one failure, once per (style, message): a style that throws every frame is one fact. */
function recordFailure(owner: string, id: string, message: string): void {
	const state = frameState();
	if (state.failures.some((failure) => failure.owner === owner && failure.id === id && failure.message === message)) return;
	state.failures.push({ owner, id, message });
	if (state.failures.length > MAX_FAILURES) state.failures.splice(0, state.failures.length - MAX_FAILURES);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------------------------
// Finding the host's float cards in a frame it already drew
// ---------------------------------------------------------------------------------------------

/** The accent bar every float row starts with, one column in from the margin (`lib/shell-card.ts:108`). */
const FLOAT_BAR = "▎";

/** One SGR sequence, for stripping. */
const SGR_ALL = /\u001b\[[0-9;]*m/gu;

function stripAnsi(line: string): string {
	return line.replace(SGR_ALL, "");
}

/** `margin ▎ space` — the float frame's first three columns on every row it draws. */
function isFloatRow(stripped: string): boolean {
	return stripped.length >= 3 && stripped.startsWith(` ${FLOAT_BAR} `);
}

/** A bar and nothing else: the opener, the separator and the closer all look like this. */
function isPaddingRow(stripped: string): boolean {
	return isFloatRow(stripped) && stripped.slice(3).trim() === "";
}

/** A bar and some text: a heading or a body row. */
function isContentRow(stripped: string): boolean {
	return isFloatRow(stripped) && stripped.slice(3).trim() !== "";
}

/** The text a card row carries, without the frame: what a style's `line` is given. */
function rowText(stripped: string): string {
	return stripped.slice(3).trimEnd();
}

/** One span of a raw row with a single SGR state, and where it starts in the stripped row. */
interface Segment {
	code: string;
	text: string;
	start: number;
}

/** SGR params that leave no foreground/background in force. */
const RESET_PARAMS = new Set(["", "0", "39", "49", "22", "23", "24", "25", "27", "28", "29"]);

/**
 * Split a raw row into runs of constant SGR state, recording each run's start offset in the STRIPPED
 * row, so a heading can be sliced by visible position afterwards.
 */
function segmentsOf(raw: string): Segment[] {
	const segments: Segment[] = [];
	const pattern = new RegExp(SGR_ALL.source, "gu");
	let code = "";
	let cursor = 0;
	let visible = 0;
	for (let match = pattern.exec(raw); match !== null; match = pattern.exec(raw)) {
		const text = raw.slice(cursor, match.index);
		if (text !== "") {
			segments.push({ code, text, start: visible });
			visible += text.length;
		}
		code = sgrCode(match[0]);
		cursor = match.index + match[0].length;
	}
	const tail = raw.slice(cursor);
	if (tail !== "") segments.push({ code, text: tail, start: visible });
	return segments;
}

/** The SGR that is in force after `sgr`; `""` for a reset, the sequence itself otherwise. */
function sgrCode(sgr: string): string {
	const params = sgr.slice(2, -1);
	const parts = params === "" ? [""] : params.split(";");
	return parts.every((part) => RESET_PARAMS.has(part)) ? "" : sgr;
}

interface CardHeading {
	/** The heading text without the host's glyph; undefined when the row carried none. */
	title?: string;
	/** The right-aligned hint, only when its structure proves it is one. */
	hint?: string;
}

/**
 * Extract a float card's heading from its header row.
 *
 * The split is proved structurally, never guessed: the hint is the last styled run of the row, it is
 * flanked by UNSTYLED single spaces (`cardTop`'s tail), and its SGR differs from the title's
 * (`HINT_ROLE` is `dim`). A subtitle (`· subtitle`, in the muted role) is preceded by the dotted run
 * instead of an unstyled space, so it is not mistaken for a hint. When the structure does not hold, the
 * whole remainder is the title and `hint` is undefined — a style then draws the heading exactly as the
 * host printed it, which is worse-looking but never wrong.
 */
function extractHeading(rawHeader: string): CardHeading {
	const stripped = stripAnsi(rawHeader);
	if (!isFloatRow(stripped)) return {};
	const segments = segmentsOf(rawHeader).filter((segment) => segment.start >= 3);
	const firstContent = segments.findIndex((segment) => segment.text.trim() !== "");
	if (firstContent === -1) return {};

	let hint: string | undefined;
	let titleEnd = stripped.length;
	for (let index = segments.length - 1; index > firstContent; index -= 1) {
		const candidate = segments[index];
		if (candidate === undefined) break;
		if (candidate.text.trim() === "") continue;
		const before = segments[index - 1];
		const after = segments[index + 1];
		const proven =
			before !== undefined &&
			after !== undefined &&
			before.code === "" &&
			before.text.trim() === "" &&
			after.code === "" &&
			after.text.trim() === "" &&
			candidate.code !== "" &&
			candidate.code !== segments[firstContent]?.code;
		if (proven) {
			hint = candidate.text.trim();
			titleEnd = candidate.start;
		}
		break;
	}

	const heading = stripGlyph(stripped.slice(3, titleEnd).trim());
	return hint === undefined ? { title: heading } : { title: heading, hint };
}

/**
 * Drop the host's leading glyph (`${card.glyph ?? "✿"} `). The glyph is always one character followed
 * by exactly one space; the title is what follows it.
 */
function stripGlyph(heading: string): string | undefined {
	const characters = [...heading];
	if (characters.length > 2 && characters[1] === " ") return characters.slice(2).join("");
	return heading === "" ? undefined : heading;
}

interface CardSpan {
	/** The opener (padding) row. */
	start: number;
	/** The header row. */
	header: number;
	/** First body row; equals `bodyEnd` for an empty body. */
	bodyStart: number;
	/** One past the last body row. */
	bodyEnd: number;
	/** The closing padding row. */
	closer: number;
}

function matchCard(stripped: readonly string[], start: number): CardSpan | undefined {
	if (!isPaddingRow(stripped[start] ?? "")) return undefined;
	if (!isContentRow(stripped[start + 1] ?? "")) return undefined;

	const third = stripped[start + 2];
	if (third === undefined) return undefined;

	if (isContentRow(third)) {
		// Header straight into body, with no separator: a shape `floatRows` can produce when a caller
		// supplies a body without a head, and one that costs nothing to accept.
		const closer = findCloser(stripped, start + 2);
		if (closer === undefined) return undefined;
		return { start, header: start + 1, bodyStart: start + 2, bodyEnd: closer, closer };
	}
	if (!isPaddingRow(third)) return undefined;

	// A padding row after the header is a separator when body content follows it, and the closer when
	// nothing does — which is what makes an empty-body card exactly three rows.
	if (isContentRow(stripped[start + 3] ?? "")) {
		const closer = findCloser(stripped, start + 3);
		if (closer === undefined) return undefined;
		return { start, header: start + 1, bodyStart: start + 3, bodyEnd: closer, closer };
	}
	return { start, header: start + 1, bodyStart: start + 2, bodyEnd: start + 2, closer: start + 2 };
}

/** The first padding row at or after `from`: the card's closer. An unterminated card is not a card. */
function findCloser(stripped: readonly string[], from: number): number | undefined {
	for (let index = from; index < stripped.length; index += 1) {
		if (isPaddingRow(stripped[index] ?? "")) return index;
	}
	return undefined;
}

/**
 * Every float card in the frame, in order, skipping the rows it already claimed so a body row can never
 * be read as the opener of the next card.
 */
function findCards(lines: readonly string[]): CardSpan[] {
	const stripped = lines.map((line) => stripAnsi(line));
	const cards: CardSpan[] = [];
	let index = 0;
	while (index < stripped.length) {
		const card = matchCard(stripped, index);
		if (card === undefined) {
			index += 1;
			continue;
		}
		cards.push(card);
		index = card.closer + 1;
	}
	return cards;
}

// ---------------------------------------------------------------------------------------------
// The pass
// ---------------------------------------------------------------------------------------------

/** Resolve the selection, recording what it means instead of ever throwing. */
function activeStyle(surface: PaintSurface): CardStyle | undefined {
	let selection: ReturnType<typeof resolveCardStyleSelection>;
	try {
		selection = resolveCardStyleSelection();
	} catch (error) {
		const message = errorMessage(error);
		recordFailure("(selection)", "card-style", message);
		recordOutcome(surface, { kind: "failed", owner: "(selection)", id: "card-style", message });
		return undefined;
	}
	if (selection.kind === "native") {
		recordOutcome(surface, { kind: "pass-through", reason: "native" });
		return undefined;
	}
	if (selection.kind === "missing") {
		// A selection nobody owns must not render chrome that no longer exists.
		recordOutcome(surface, { kind: "pass-through", reason: "missing" });
		return undefined;
	}
	return selection.style;
}

/**
 * Rewrite every float card in `lines` with the selected style's chrome, or return `lines` itself when
 * there is nothing to do or anything at all went wrong.
 *
 * One function serves every surface: the conversation wrapper calls it with `conversation`, the rail
 * wrapper with `rail`, and the frame is treated identically — the grammar, the clipping and the
 * pass-through are the same code. `surface` only decides WHERE the frame outcome is recorded, so the
 * diagnostics record can answer for both. The chrome itself is the contract's `frameCard`, so a frame
 * callback that throws drops exactly that card's frame and is reported on its owner's report.
 *
 * The returned array is the input instance whenever the frame was not changed: `native`, no selection,
 * a selection naming a style that no longer exists, no card in the frame, or a throw.
 */
export function transformCardLines(lines: string[], width: number, surface: PaintSurface = "conversation"): string[] {
	const style = activeStyle(surface);
	if (style === undefined) return lines;

	try {
		const cards = findCards(lines);
		if (cards.length === 0) {
			recordOutcome(surface, { kind: "pass-through", reason: "no-card" });
			return lines;
		}

		const stripped = lines.map((line) => stripAnsi(line));
		const output: string[] = [];
		let cursor = 0;
		for (const card of cards) {
			output.push(...lines.slice(cursor, card.start));
			const heading = extractHeading(lines[card.header] ?? "");
			const painted = frameCard(style, {
				width,
				...(heading.title === undefined ? {} : { title: heading.title }),
				...(heading.hint === undefined ? {} : { hint: heading.hint }),
				lines: stripped.slice(card.bodyStart, card.bodyEnd).map((row) => rowText(row)),
			});
			// The host owns the frame width. A style that returns something wider is clipped here, never
			// emitted, and a row that already fits is returned byte-identical.
			output.push(...painted.map((line) => clipToWidth(line, width)));
			cursor = card.closer + 1;
		}
		output.push(...lines.slice(cursor));
		recordOutcome(surface, { kind: "transformed", owner: style.owner, id: style.id, cards: cards.length });
		return output;
	} catch (error) {
		const message = errorMessage(error);
		recordFailure(style.owner, style.id, message);
		recordOutcome(surface, { kind: "failed", owner: style.owner, id: style.id, message });
		return lines;
	}
}

// ---------------------------------------------------------------------------------------------
// The walk
// ---------------------------------------------------------------------------------------------

/** Read `[LAYOUT_NODE]()` from a component, if it exposes it. */
interface LayoutNode {
	type?: unknown;
	entries?: ReadonlyArray<{ component?: unknown }>;
	component?: unknown;
}

function layoutNodeOf(value: unknown): LayoutNode | undefined {
	if (value === null || typeof value !== "object") return undefined;
	const read = (value as Record<symbol, unknown>)[LAYOUT_NODE];
	if (typeof read !== "function") return undefined;
	const node: unknown = read.call(value);
	// SAFETY: the layout protocol's node is `{ type, entries?, component? }`; every member this module
	// reads is re-validated at the point of use.
	return isRecord(node) ? (node as LayoutNode) : undefined;
}

/**
 * The conversation component inside a document container: `children[2]`. Returns why it is not, when it
 * is not.
 */
function conversationOf(document: unknown): ComponentFound {
	if (!isRecord(document)) return { found: false, outcome: "no-document" };
	const children = document.children;
	if (!Array.isArray(children)) return { found: false, outcome: "no-document" };
	const candidate = children[2];
	if (!isRecord(candidate)) return { found: false, outcome: "no-conversation" };
	if (typeof candidate.render !== "function") return { found: false, outcome: "render-missing" };
	// SAFETY: `render` is verified callable above, and it is the only member this module reads.
	return { found: true, component: candidate as unknown as Renderable };
}

/**
 * Walk `tui` down to the conversation component: primary through `children`, secondary through the
 * layout root. The outcome names the FIRST hop that failed, so the diagnostics record can say which
 * shape was not what this host promised.
 */
function findConversation(tui: Record<string, unknown>): ComponentFound {
	const children = tui.children;
	const primary: ComponentFound =
		Array.isArray(children) && children.length > 0
			? conversationOf(children[0])
			: { found: false, outcome: "no-children" };
	if (primary.found) return primary;

	// The secondary hop exists because a host may not have mounted its children yet (or at all) while its
	// layout root still carries the transcript. It is tried whenever the primary hop failed.
	const root = tui.layoutRoot;
	if (root !== undefined) {
		const entries = layoutNodeOf(root)?.entries;
		const scroll = Array.isArray(entries) ? entries[0]?.component : undefined;
		const document = layoutNodeOf(scroll)?.component;
		if (document !== undefined) {
			const secondary = conversationOf(document);
			if (secondary.found) return secondary;
		}
	}
	return primary;
}

/** The component name each surface reports when its wrapper lands. */
const SURFACE_COMPONENT: Record<PaintSurface, "chat" | "rail"> = {
	conversation: "chat",
	rail: "rail",
};

/**
 * Find the rail component behind `tui`: the child of the rail `ScrollView` in the host's layout tree.
 *
 * The tree is walked by SHAPE, not by index into the root: the root's layout node is a `vstack` whose
 * entries include the `hstack` host, and that hstack is `[conversation, rail ScrollView]`
 * (`lib/shell-sidebar-layout.ts:490-493`). A second entry qualifies only when its own layout node is a
 * `scroll` AND the component that node reports has a `render`, so neither the transcript's scroll view
 * nor an unrelated stack can be mistaken for the rail.
 */
function findRail(tui: Record<string, unknown>): ComponentFound {
	const root = tui.layoutRoot;
	if (root === undefined) return { found: false, outcome: "no-layout-root" };
	const scroll = findRailScroll(layoutNodeOf(root), 0);
	if (scroll === undefined) return { found: false, outcome: "no-sidebar" };
	const rail = layoutNodeOf(scroll)?.component;
	if (!isRecord(rail) || typeof rail.render !== "function") {
		return { found: false, outcome: "no-rail" };
	}
	// SAFETY: `render` is verified callable above, and it is the only member this module reads; the
	// rail's other fields stay on the host's own object because the wrapper replaces only `render`.
	return { found: true, component: rail as unknown as Renderable };
}

/** The rail `ScrollView` of the host's `hstack`, found in the small tree the layout root publishes. */
function findRailScroll(node: LayoutNode | undefined, depth: number): Record<string, unknown> | undefined {
	if (node === undefined || depth > 3) return undefined;
	if (node.type === "hstack") {
		// entries[0] is the conversation's host, entries[1] the rail (`lib/shell-sidebar-layout.ts:490-493`).
		const candidate = node.entries?.[1]?.component;
		if (isRecord(candidate) && layoutNodeOf(candidate)?.type === "scroll") return candidate;
	}
	for (const entry of node.entries ?? []) {
		const found = findRailScroll(layoutNodeOf(entry.component), depth + 1);
		if (found !== undefined) return found;
	}
	return undefined;
}

// ---------------------------------------------------------------------------------------------
// Installing, disabling, and re-attempting
// ---------------------------------------------------------------------------------------------

/** Wrap one component, once, with a marker that certifies the exact function installed. */
function wrapComponent(component: Renderable, surface: PaintSurface): InstallCardStyleResult {
	const current = component.render;
	// SAFETY: a component is an object (verified by `isRecord` before it gets here) and the marker is the
	// only symbol-keyed property this module writes on it.
	const marked = component as unknown as Record<symbol, unknown>;
	if (Object.hasOwn(component, TRANSFORM_WRAPPED) && marked[TRANSFORM_WRAPPED] === current) {
		return { installed: true, outcome: "already-wrapped", component: SURFACE_COMPONENT[surface] };
	}

	const state = wiringState();
	const generation = state.generation;
	const wrapper = function (this: unknown, width: number): readonly string[] {
		// The host's own render always runs first: a host failure stays the host's to report.
		const lines = current.call(component, width);
		if (wiringState().generation !== generation) return lines;
		if (!Array.isArray(lines)) return lines;
		// SAFETY: `Array.isArray` just proved this is the host's own `string[]`; the card-style
		// transformer and the transform pass only ever read it and answer either that instance or a new
		// array of strings.
		const rows = lines as string[];
		// ONE repaint for every surface. The rail stops after the card style — the registered transcript
		// transforms belong to the conversation, and a plugin's conversation rows must never be handed the
		// rail.
		const painted = transformCardLines(rows, width, surface);
		if (surface !== "conversation") return painted;
		// The contract's one pass, AFTER the card style: a transform sees the rows the user will see.
		return applyTransforms(painted, { width });
	};

	component.render = wrapper;
	Object.defineProperty(component, TRANSFORM_WRAPPED, {
		value: wrapper,
		enumerable: false,
		configurable: true,
	});
	// Reconfiguring a component we already wrapped (a foreign rebind kept the marker but replaced
	// `render`) replaces the record instead of adding a second one.
	const previous = state.wrapped.findIndex((record) => record.component === component);
	const record: WrappedRecord = { component, original: current, wrapper, surface };
	if (previous === -1) state.wrapped.push(record);
	else state.wrapped[previous] = record;
	return { installed: true, outcome: "wrapped", component: SURFACE_COMPONENT[surface] };
}

/**
 * Attach the transform to the live conversation component behind `tui`.
 *
 * Called from the one place this package receives a real `tui` (the session entry's widget factory),
 * never at module load. Safe to call repeatedly: a second call on the same component reports
 * `already-wrapped` and installs nothing. Any absence is an outcome, never a throw — this runs inside
 * the host's widget factory, where an exception would take the rail and the rows with it.
 */
export function installCardStyleTransform(tui: unknown): InstallCardStyleResult {
	const result = attemptInstall(tui, "conversation");
	const state = wiringState();
	state.lastOutcome = result.outcome;
	if (result.reason === undefined) delete state.lastReason;
	else state.lastReason = result.reason;
	return result;
}

/**
 * Attach the same transform to the host's rail component. Called from the widget factory, and
 * re-attempted by `refreshCardStyleSurfaces()` because the host's fullscreen layout may not be mounted at
 * the moment the factory runs — a reported outcome, never a timer.
 */
export function installRailCardStyleTransform(tui: unknown): InstallCardStyleResult {
	const result = attemptInstall(tui, "rail");
	const state = wiringState();
	state.lastRailOutcome = result.outcome;
	if (result.reason === undefined) delete state.lastRailReason;
	else state.lastRailReason = result.reason;
	return result;
}

/**
 * Re-attempt every surface whose repaint path was not reached, against the `tui` the bridge captured.
 *
 * Not a retry loop and not a poll: this runs exactly once per bridge-owned write, at the moment that
 * write needs its surface repainted. The host's rail is mounted by the time a user can open the
 * customize menu, which is why that moment is the reliable one; when even then no rail is reachable,
 * the outcome stays recorded for the diagnostics record.
 */
export function refreshCardStyleSurfaces(): void {
	const tui = getRepaintHost();
	if (tui === undefined) return;
	// Re-attempting an attached surface is free (`already-wrapped`), and it keeps a reloaded host's new
	// component wrapped without another entry point.
	installCardStyleTransform(tui);
	installRailCardStyleTransform(tui);
}

function attemptInstall(tui: unknown, surface: PaintSurface): InstallCardStyleResult {
	if (!isRecord(tui)) {
		recordSurfaceReach(surface, { reached: false, reason: "no-tui" });
		return { installed: false, outcome: "no-tui" };
	}
	let result: InstallCardStyleResult;
	try {
		const found = surface === "conversation" ? findConversation(tui) : findRail(tui);
		// The answer carries either the component or the hop that failed; testing for the component is what
		// narrows it.
		result =
			"component" in found
				? wrapComponent(found.component, surface)
				: { installed: false, outcome: found.outcome };
	} catch (error) {
		// A host accessor that throws is a shape problem, not a crash: report it and stay inert.
		result = {
			installed: false,
			outcome: "wrong-shape",
			reason: errorMessage(error),
		};
	}
	recordSurfaceReach(surface, result.installed ? { reached: true } : { reached: false, reason: result.outcome });
	return result;
}

/**
 * Restore every wrapped component's own `render` and bump the generation, so a wrapper retained by
 * foreign code becomes a pass-through. Returns how many components were restored.
 */
export function disableCardStyleTransform(): number {
	const state = wiringState();
	let restored = 0;
	for (const record of state.wrapped.splice(0)) {
		try {
			if (record.component.render === record.wrapper) {
				record.component.render = record.original;
			}
			if (Object.hasOwn(record.component, TRANSFORM_WRAPPED)) {
				// SAFETY: the marker is the only symbol-keyed property this module writes on a component, and
				// this only removes it.
				delete (record.component as unknown as Record<PropertyKey, unknown>)[TRANSFORM_WRAPPED];
			}
			restored += 1;
		} catch {
			// A component that refuses the assignment keeps its wrapper; the generation still makes it a
			// pass-through, so the transform is off either way.
		}
	}
	state.generation += 1;
	return restored;
}

// ---------------------------------------------------------------------------------------------
// The host's width model, and the clip that obeys it
// ---------------------------------------------------------------------------------------------
//
// Anything this module contributes to the HOST's frame is measured the host's way, because a row this
// package believes fits can measure wider to the host (and a fitting row can be cut). The model below
// is the port of pi-tui's `visibleWidth` / `graphemeWidth` / `clusterWidth` (1.8.0, `dist/utils.js`
// `:285-333`, `:213-284`, `:510-534`, `:536-568`), which is what Gentle Shell measures with:
//
// - ANSI/CSI, OSC and APC sequences are zero columns (and an OSC-8 hyperlink contributes its TEXT, not
//   its URL);
// - a TAB is THREE columns, not one (`clean.replace(/\t/g, "   ")`);
// - the rest is segmented into GRAPHEME CLUSTERS and each cluster is charged the way `graphemeWidth`
//   charges it: a lone printable ASCII byte one, a cluster of terminal-spacing marks its code point
//   count, a cluster of nothing but ignorables/controls/marks/surrogates none, an RGI emoji (after the
//   host's own `couldBeEmoji` prefilter, so bare `©`/`☺`/`▶` are NOT emoji) two, a leading
//   regional-indicator pair two, otherwise the base's East Asian `W|F` width plus every
//   terminal-spacing mark and mark-following VISIBLE code point.
//
// The host keeps two caches inside that module (`widthCache`, `singleUnitWidths`); this port keeps
// none, because a cache is module-scope mutable state and a package that several plugins inline must
// not carry any.
//
// HOIST NOTE: a later unit (`sidebar-render`, `section-panel`) needs exactly this model too. It lives
// here because this unit's allowed surface is these three files; hoisting it to
// `src/bridge/host-width.ts` is a pure move, and the unit report names it.

/** A full reset, appended after a clipped styled line so the paint cannot leak. */
const RESET = "\u001b[0m";

/** The OSC-8 close, so a link opened before a cut does not stay clickable over the rows after it. */
const OSC8_CLOSE = "\u001b]8;;\u0007";

/** How many columns the host charges for a TAB (`graphemeWidth`). */
const TAB_COLUMNS = 3;

/** A row of printable ASCII, the one shape whose width needs no grapheme segmentation. */
const ASCII_ONLY = /^[\x20-\x7e]*$/;

/** A grapheme segmenter, or `undefined` on a runtime without `Intl.Segmenter`. */
const GRAPHEMES: Intl.Segmenter | undefined =
	typeof Intl === "object" && typeof Intl.Segmenter === "function"
		? new Intl.Segmenter(undefined, { granularity: "grapheme" })
		: undefined;

/**
 * A cluster made only of ignorables, controls, marks, formats or surrogates has no columns
 * (`zeroWidthRegex`).
 */
const ZERO_WIDTH_CLUSTER = /^(?:\p{Default_Ignorable_Code_Point}|\p{Control}|\p{Mark}|\p{Surrogate})+$/u;

/** The marks an emoji or a consonant may carry before its base (`leadingNonPrintingRegex`). */
const LEADING_NON_PRINTING = /^[\p{Default_Ignorable_Code_Point}\p{Control}\p{Format}\p{Mark}\p{Surrogate}]+/u;

/** One character the host's trailing loop skips (`nonPrintingCharRegex`). */
const NON_PRINTING_CHAR = /^(?:\p{Default_Ignorable_Code_Point}|\p{Control}|\p{Format}|\p{Mark}|\p{Surrogate})$/u;

/** One combining mark (`markCharRegex`). */
const MARK_CHAR = /^\p{Mark}$/u;

/** One spacing mark (`\p{Spacing_Mark}`, which a `u`-flag regex can still name one code point at a time). */
const SPACING_MARK = /^\p{Spacing_Mark}$/u;

/** The spacing marks whose legacy wcwidth is ZERO, so the host does not charge them (`:38-40`). */
const ZERO_WIDTH_SPACING_MARKS: ReadonlySet<string> = new Set(["\u1734", "\u302e", "\u302f"]);

/** The scripts whose spacing marks legacy wcwidth tables charge, listed by the host (`:38-40`). */
const LEGACY_SPACING_MARK = /^[\u065F\u0F7F\u102B\u102C\u1031\u1033-\u1035\u1038\u103A-\u103E]$/u;

/**
 * `terminalSpacingMarkRegex`, without the set-subtraction syntax that needs the `v` flag (this project
 * targets ES2022): the host's pattern is a `+` over the union of "spacing marks except U+1734/U+302E/
 * U+302F" and that explicit list, so one code point at a time is the same predicate.
 */
function isTerminalSpacingMark(text: string): boolean {
	const characters = [...text];
	if (characters.length === 0) return false;
	return characters.every(
		(character) =>
			(SPACING_MARK.test(character) && !ZERO_WIDTH_SPACING_MARKS.has(character)) ||
			LEGACY_SPACING_MARK.test(character),
	);
}

/**
 * The host's cheap emoji prefilter (`couldBeEmoji`): broad blocks, an explicit emoji presentation
 * selector, or a multi-code-unit sequence. Without it, a bare `\u00a9` or `\u263a` would be charged as
 * an emoji when the host charges them one column.
 */
function couldBeEmoji(segment: string): boolean {
	const codePoint = segment.codePointAt(0) ?? 0;
	return (
		(codePoint >= 0x1f000 && codePoint <= 0x1fbff) ||
		(codePoint >= 0x2300 && codePoint <= 0x23ff) ||
		(codePoint >= 0x2600 && codePoint <= 0x27bf) ||
		(codePoint >= 0x2b50 && codePoint <= 0x2b55) ||
		segment.includes("\ufe0f") ||
		segment.length > 2
	);
}

/** One code point the host's emoji prefilter admits as an emoji by default presentation. */
const EMOJI_PRESENTATION = /^\p{Emoji_Presentation}$/u;

/** One emoji skin-tone modifier (`U+1F3FB..U+1F3FF`). */
const EMOJI_MODIFIER = /^[\u{1F3FB}-\u{1F3FF}]$/u;

/**
 * `rgiEmojiRegex`, approximated for a project that cannot use the `v` flag.
 *
 * The host tests `\p{RGI_Emoji}`, a property of STRINGS, after its `couldBeEmoji` prefilter. The `v`
 * flag is what makes property-of-strings escapes legal and it needs `target: ES2024`; this project
 * targets ES2022, so the same answer is derived structurally instead — an emoji-by-default single code
 * point, or a sequence carrying a presentation selector, a ZWJ join, a skin tone, or a keycap. This is
 * the one place the port is not byte-for-byte, and it is reported as such (Unit T21 report).
 */
function isRgiEmoji(cluster: string): boolean {
	const characters = [...cluster];
	const first = characters[0];
	if (first === undefined) return false;
	if (characters.length === 1) return EMOJI_PRESENTATION.test(first);
	if (cluster.includes("\uFE0F") || cluster.includes("\u200D")) return true;
	if (characters.some((character) => EMOJI_MODIFIER.test(character))) return true;
	// A keycap sequence (`1\uFE0F\u20E3`), and every other enclosing-keycap form, is an RGI sequence.
	return cluster.includes("\u20E3");
}

/**
 * The East Asian width of a base code point, as the host reads it: `W` or `F` is two columns, every
 * other class one (the `get-east-asian-width` tables the host calls). This is its `W|F` range set,
 * flattened to `[start, end, start, end, …]`, so the port stays dependency-free.
 */
const WIDE_RANGES: readonly number[] = [
	0x1100, 0x115f, 0x231a, 0x231b, 0x2329, 0x232a, 0x23e9, 0x23ec,
	0x23f0, 0x23f0, 0x23f3, 0x23f3, 0x25fd, 0x25fe, 0x2614, 0x2615,
	0x2630, 0x2637, 0x2648, 0x2653, 0x267f, 0x267f, 0x268a, 0x268f,
	0x2693, 0x2693, 0x26a1, 0x26a1, 0x26aa, 0x26ab, 0x26bd, 0x26be,
	0x26c4, 0x26c5, 0x26ce, 0x26ce, 0x26d4, 0x26d4, 0x26ea, 0x26ea,
	0x26f2, 0x26f3, 0x26f5, 0x26f5, 0x26fa, 0x26fa, 0x26fd, 0x26fd,
	0x2705, 0x2705, 0x270a, 0x270b, 0x2728, 0x2728, 0x274c, 0x274c,
	0x274e, 0x274e, 0x2753, 0x2755, 0x2757, 0x2757, 0x2795, 0x2797,
	0x27b0, 0x27b0, 0x27bf, 0x27bf, 0x2b1b, 0x2b1c, 0x2b50, 0x2b50,
	0x2b55, 0x2b55, 0x2e80, 0x2e99, 0x2e9b, 0x2ef3, 0x2f00, 0x2fd5,
	0x2ff0, 0x303e, 0x3041, 0x3096, 0x3099, 0x30ff, 0x3105, 0x312f,
	0x3131, 0x318e, 0x3190, 0x31e5, 0x31ef, 0x321e, 0x3220, 0x3247,
	0x3250, 0xa48c, 0xa490, 0xa4c6, 0xa960, 0xa97c, 0xac00, 0xd7a3,
	0xf900, 0xfaff, 0xfe10, 0xfe19, 0xfe30, 0xfe52, 0xfe54, 0xfe66,
	0xfe68, 0xfe6b, 0xff01, 0xff60, 0xffe0, 0xffe6, 0x16fe0, 0x16fe4,
	0x16ff0, 0x16ff6, 0x17000, 0x18cd5, 0x18cff, 0x18d1e, 0x18d80, 0x18df2,
	0x1aff0, 0x1aff3, 0x1aff5, 0x1affb, 0x1affd, 0x1affe, 0x1b000, 0x1b122,
	0x1b132, 0x1b132, 0x1b150, 0x1b152, 0x1b155, 0x1b155, 0x1b164, 0x1b167,
	0x1b170, 0x1b2fb, 0x1d300, 0x1d356, 0x1d360, 0x1d376, 0x1f004, 0x1f004,
	0x1f0cf, 0x1f0cf, 0x1f18e, 0x1f18e, 0x1f191, 0x1f19a, 0x1f200, 0x1f202,
	0x1f210, 0x1f23b, 0x1f240, 0x1f248, 0x1f250, 0x1f251, 0x1f260, 0x1f265,
	0x1f300, 0x1f320, 0x1f32d, 0x1f335, 0x1f337, 0x1f37c, 0x1f37e, 0x1f393,
	0x1f3a0, 0x1f3ca, 0x1f3cf, 0x1f3d3, 0x1f3e0, 0x1f3f0, 0x1f3f4, 0x1f3f4,
	0x1f3f8, 0x1f43e, 0x1f440, 0x1f440, 0x1f442, 0x1f4fc, 0x1f4ff, 0x1f53d,
	0x1f54b, 0x1f54e, 0x1f550, 0x1f567, 0x1f57a, 0x1f57a, 0x1f595, 0x1f596,
	0x1f5a4, 0x1f5a4, 0x1f5fb, 0x1f64f, 0x1f680, 0x1f6c5, 0x1f6cc, 0x1f6cc,
	0x1f6d0, 0x1f6d2, 0x1f6d5, 0x1f6d8, 0x1f6dc, 0x1f6df, 0x1f6eb, 0x1f6ec,
	0x1f6f4, 0x1f6fc, 0x1f7e0, 0x1f7eb, 0x1f7f0, 0x1f7f0, 0x1f90c, 0x1f93a,
	0x1f93c, 0x1f945, 0x1f947, 0x1f9ff, 0x1fa70, 0x1fa7c, 0x1fa80, 0x1fa8a,
	0x1fa8e, 0x1fac6, 0x1fac8, 0x1fac8, 0x1facd, 0x1fadc, 0x1fadf, 0x1faea,
	0x1faef, 0x1faf8, 0x20000, 0x2fffd, 0x30000, 0x3fffd,
];

/** Whether a base code point is East Asian Wide or Fullwidth: two columns, as the host charges it. */
function isEastAsianWide(codePoint: number): boolean {
	let low = 0;
	let high = WIDE_RANGES.length / 2 - 1;
	while (low <= high) {
		const middle = (low + high) >> 1;
		const start = WIDE_RANGES[middle * 2] ?? 0;
		const end = WIDE_RANGES[middle * 2 + 1] ?? 0;
		if (codePoint < start) high = middle - 1;
		else if (codePoint > end) low = middle + 1;
		else return true;
	}
	return false;
}

/**
 * The columns one grapheme cluster occupies, as the host charges it (`clusterWidth`), in the host's own
 * order: terminal-spacing marks alone, then zero-width clusters, then RGI emoji, then the base's East
 * Asian width plus every trailing spacing mark and mark-following visible code point.
 */
function clusterColumns(cluster: string): number {
	if (isTerminalSpacingMark(cluster)) return [...cluster].length;
	if (ZERO_WIDTH_CLUSTER.test(cluster)) return 0;
	if (couldBeEmoji(cluster) && isRgiEmoji(cluster)) return 2;

	const base = cluster.replace(LEADING_NON_PRINTING, "");
	const codePoint = base.codePointAt(0);
	if (codePoint === undefined) return 0;
	if (codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff) return 2;

	let width = isEastAsianWide(codePoint) ? 2 : 1;
	let followsMark = false;
	for (const char of [...base].slice(1)) {
		if (isTerminalSpacingMark(char)) {
			width += 1;
			followsMark = false;
			continue;
		}
		if (MARK_CHAR.test(char)) {
			followsMark = true;
			continue;
		}
		if (NON_PRINTING_CHAR.test(char)) continue;
		const trailing = char.codePointAt(0) ?? 0;
		if (followsMark) width += isEastAsianWide(trailing) ? 2 : 1;
		else if (trailing >= 0xff00 && trailing <= 0xffef) width += isEastAsianWide(trailing) ? 2 : 1;
		else if (trailing === 0x0e33 || trailing === 0x0eb3) width += 1;
		followsMark = false;
	}
	return width;
}

/** The grapheme clusters of one row, falling back to code points when no segmenter exists. */
function graphemes(clean: string): string[] {
	if (GRAPHEMES === undefined) return Array.from(clean);
	const clusters: string[] = [];
	for (const { segment } of GRAPHEMES.segment(clean)) clusters.push(segment);
	return clusters;
}

/** One complete escape sequence at `index`, read exactly as pi-tui's `ansiCodeLength` reads it. */
function hostEscapeAt(line: string, index: number): { code: string; length: number } | undefined {
	if (line[index] !== "\u001b") return undefined;
	const kind = line[index + 1];
	if (kind === "[") {
		// CSI: `ESC [` up to and including the first final byte the host recognises.
		let end = index + 2;
		while (end < line.length && !/[mGKHJ]/u.test(line[end] ?? "")) end += 1;
		return end < line.length ? { code: line.slice(index, end + 1), length: end + 1 - index } : undefined;
	}
	if (kind === "]" || kind === "_") {
		// OSC / APC: terminated by BEL or by ST (`ESC \\`).
		let end = index + 2;
		while (end < line.length) {
			if (line[end] === "\u0007") return { code: line.slice(index, end + 1), length: end + 1 - index };
			if (line[end] === "\u001b" && line[end + 1] === "\\") {
				return { code: line.slice(index, end + 2), length: end + 2 - index };
			}
			end += 1;
		}
		return undefined;
	}
	return undefined;
}

/** A row with every complete escape sequence removed, as the host strips before measuring. */
function stripHostEscapes(line: string): string {
	if (!line.includes("\u001b")) return line;
	let clean = "";
	let index = 0;
	while (index < line.length) {
		const escape = hostEscapeAt(line, index);
		if (escape !== undefined) {
			index += escape.length;
			continue;
		}
		clean += line[index];
		index += 1;
	}
	return clean;
}

/**
 * The visible columns of one row, measured exactly the way the host measures a frame it renders.
 *
 * Exported because the clip's discipline ("a row that fits is byte-identical") is only checkable
 * against the same measurement, and because the caller that reports a clipped row needs a number.
 */
export function hostColumns(line: string): number {
	if (line === "") return 0;
	// Tabs first, exactly like the host: `clean.replace(/\t/g, "   ")`.
	const expanded = line.includes("\t") ? line.replace(/\t/gu, "   ") : line;
	const clean = stripHostEscapes(expanded);
	// The host's own fast path: printable ASCII is one column per byte.
	if (ASCII_ONLY.test(clean)) return clean.length;
	let columns = 0;
	for (const segment of graphemes(clean)) columns += clusterColumns(segment);
	return columns;
}

/** The URI of an OSC-8 hyperlink, or `""` for its closing sequence; `undefined` for anything else. */
function osc8Target(code: string): string | undefined {
	if (!code.startsWith("\u001b]8;")) return undefined;
	const end = code.endsWith("\u0007") ? code.length - 1 : code.length - 2;
	const body = code.slice(4, end);
	const separator = body.indexOf(";");
	return separator === -1 ? undefined : body.slice(separator + 1);
}

/**
 * Clip one row to the host's width, measured and cut the way the host measures and cuts.
 *
 * A row that already fits under `hostColumns` is returned BYTE-IDENTICAL, escapes included: the host's
 * own rows must survive a transform that did not touch them (an OSC-8 hyperlink made a code-point
 * counter disagree with pi-tui, and a fitting row was cut on the right).
 *
 * A row that must be cut keeps every escape it reaches whole, charges a TAB three columns and a
 * grapheme cluster as a unit, and never splits one. An OSC-8 link left open by the cut is closed and an
 * active SGR is reset, so the cut cannot leak a link or a paint into the following rows. Nothing is
 * ever appended to fit: padding is the style's business.
 */
export function clipToWidth(line: string, width: number): string {
	// A row that already fits is the same bytes, at every width, so it is returned unmeasured.
	if (hostColumns(line) <= width) return line;
	if (width <= 0) return "";

	// Segment the VISIBLE text, not one escape-free run at a time: an SGR sequence may sit inside a
	// grapheme cluster, and cutting at a run boundary split that cluster. Every visible character is
	// mapped back to where it starts in the raw row, so the kept prefix is one raw slice.
	const visible: string[] = [];
	const rawAt: number[] = [];
	let index = 0;
	while (index < line.length) {
		const escape = hostEscapeAt(line, index);
		if (escape !== undefined) {
			index += escape.length;
			continue;
		}
		rawAt.push(index);
		visible.push(String.fromCodePoint(line.codePointAt(index) ?? 0));
		index += visible[visible.length - 1]?.length ?? 1;
	}
	rawAt.push(line.length);

	let used = 0;
	let kept = 0;
	let codePoints = 0;
	for (const cluster of graphemes(visible.join(""))) {
		const cells = cluster === "\t" ? TAB_COLUMNS : clusterColumns(cluster);
		if (used + cells > width) break;
		used += cells;
		codePoints += [...cluster].length;
		kept = codePoints;
	}

	let output = line.slice(0, rawAt[kept] ?? line.length);
	let styled = false;
	let linkOpen = false;
	let scan = 0;
	while (scan < output.length) {
		const escape = hostEscapeAt(output, scan);
		if (escape === undefined) {
			scan += 1;
			continue;
		}
		if (escape.code.endsWith("m")) styled = true;
		const target = osc8Target(escape.code);
		if (target !== undefined) linkOpen = target !== "";
		scan += escape.length;
	}
	if (linkOpen) output += OSC8_CLOSE;
	return styled ? `${output}${RESET}` : output;
}
