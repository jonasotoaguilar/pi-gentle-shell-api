// The ONE tool-renderer resolver, and the store that says which design the user picked.
//
// Ported from `odd-worktree/lib/shell-api/tool-design-wiring.ts` (12e9b9a) and adapted to the v2
// contract. Pi has exactly one sanctioned way to choose how a tool's card is drawn —
// `pi.registerToolRenderer(resolver)` — and resolvers COMPOSE, so two plugins that each called it would
// each wrap the other's component and neither could see the other's choice. So this package registers
// one resolver and fans it out to the contract's designs: the designs live in the contract
// (`src/contract/tool-designs.ts`), the user's answer lives in the contract's one selection seam
// (`setSelectionStore`), and this module is only the host-side adapter between them.
//
// ## What the host can and cannot do today (re-verified against the Gentle Shell checkout)
//
// - Pi's hook is `pi.registerToolRenderer(resolver)` (`dist/core/extensions/types.d.ts:1324`, resolver
//   type `:566`), and the chain is built in EXTENSION LOAD ORDER
//   (`dist/core/extensions/runner.js:558`, appended only — `dist/core/extensions/loader.js:304-305`).
//   There is NO collection point across extensions and no way to reorder: the host hands `pi` to an
//   extension and that is the whole seam, which is why `installToolDesignResolver(pi)` takes the host
//   by reference instead of inventing a host mechanism.
// - A resolver loaded BEFORE this package can answer a tool without calling `next()` — Gentle Shell's
//   quiet bash resolver does exactly that while `Card content` is `minimal`
//   (`extensions/quiet-tools.ts:901-903`) — and then this resolver is never consulted. That is why
//   `./tool-design-adoption.ts` exists.
//
// ## The resolution is LIVE, never captured
//
// Pi resolves a card ONCE and re-renders that component on every frame, so a design that was not
// selected when the card was built could never repaint it. The wrapper therefore reads the selection
// on every render pass, and the raw matcher is the contract's `resolveToolDesignSelection(tool, args)`
// — `args` comes from the host's own render context (`(args, theme, context)` for `renderCall`,
// `(result, options, theme, context)` for `renderResult`; `tool-execution.js:232-243,251-258`, context
// built at `:76-90`), so a scoped claim is a candidate for THIS call.
//
// ## Nothing here may throw into Pi's render loop
//
// A design that throws, `apply` answering something that is not strings, a selection that cannot be
// read, a host component whose accessors throw: each leaves the host's own rows drawn and is recorded
// in ONE bounded, deduplicated failure record (`getToolDesignFailures`), because a design that throws
// on every frame is one fact about that design, not one fact per frame.
//
// ## Idempotency
//
// Registering twice would stack two wrappers around one component and apply the design twice, so the
// install records the exact `pi` objects it registered on in the process-global slot: a reload, a
// rebind or a second loaded copy of this package reports `already-registered` instead of adding a
// second resolver. The wrapper itself is stamped (`TOOL_RENDERERS_WRAPPED`), so the adoption path and
// this one can never apply one design twice.
//
// ## The selection store, and why it lives here
//
// A switch value is USER state: one person picks one value on one line and every design surface —
// every owner's plugin, and the card/message style lines too — must read the same answer. The contract
// reads it through ONE seam (`setSelectionStore(reader)`), so the bridge fills that seam with its own
// store document: one key, `SELECTIONS_STORE_KEY`, in the bridge's own store file, holding one map per
// `SelectionKind` — the contract's own vocabulary, so `read("tool", line)` is `document.tool[line]`.
// Installing it is idempotent (it installs the same function).
//
// The seam holds ONE reader, so the last install wins: a surface that stores into this same document
// under another shape (a second key, or a key encoding of its own) would answer `undefined` for every
// switch it does not know and silently switch the others off. That is why the document convention is
// the contract's `(kind, key)` pair and nothing else; a shared reader over it is the piece to hoist
// into one bridge module when the session entry installs the seam (reported, not silently assumed).
//
// This module is internal: `./index.ts` does not re-export it.

import { isRecord } from "../contract/input.ts";
import { resolveToolDesignSelection, setSelectionStore } from "../contract/selections.ts";
import { createStoreSurface } from "../contract/store.ts";
import { toolDesignLines } from "../contract/tool-designs.ts";
import type {
	SelectionKind,
	ToolDesignContext,
	ToolDesignInput,
	ToolDesignSelection,
} from "../contract/types.ts";
import { BRIDGE_STORE_OWNER } from "./visibility.ts";

/** The stored value that means "the host's own card"; reserved by the contract, written by the rows. */
export const TOOL_DESIGN_NATIVE = "native";

/**
 * The renderers Pi hands a resolver, described structurally: this module reads `renderCall` and
 * `renderResult` and preserves every other member, so a host that grows a new one keeps it.
 */
export interface ToolRenderersLike {
	renderShell?: unknown;
	renderCall?: unknown;
	renderResult?: unknown;
	[member: string]: unknown;
}

/** What `next()` answers: the renderers the remaining resolvers and the tool itself would use. */
export type ToolRendererNext = () => ToolRenderersLike | undefined;

/** Pi's `ToolRendererResolver`, structurally (`dist/core/extensions/types.d.ts:566`). */
export type ToolDesignResolver = (toolName: string, next: ToolRendererNext) => ToolRenderersLike | undefined;

/** Which path produced a wrapper: this module's own registration, or the post-construction adoption. */
export type ToolRendererWrapperOrigin = "resolver" | "adoption";

/** Why a resolver is (or is not) installed. Every value is reported, none is a throw. */
export type ToolDesignResolverOutcome =
	| "registered"
	| "already-registered"
	| "no-register-function"
	| "threw";

export interface InstallToolDesignResolverResult {
	installed: boolean;
	outcome: ToolDesignResolverOutcome;
	/** Only for `threw`: what the host's `registerToolRenderer` threw. */
	reason?: string;
}

/** One design (or one adoption/selection step) that could not draw, reported once per cause. */
export interface ToolDesignFailure {
	readonly tool: string;
	/** The design id, or the step that failed: `(adoption)`, `(selection)`. */
	readonly designId: string;
	readonly message: string;
}

/** What the diagnostics record reports about this integration point. */
export interface ToolDesignWiringDiagnostics {
	/** How many `pi` objects this process registered the resolver on (`0` or `1` in a real TUI). */
	registered: number;
	/** The most recent install attempt's outcome; absent when it was never attempted. */
	lastOutcome?: ToolDesignResolverOutcome;
	/** Only for `threw`: the reason, verbatim. */
	lastReason?: string;
	/**
	 * Per tool, how many card components were built through the wrapper. A tool with designs and no
	 * entry has never had a card resolved through this path, which answers "is this card even
	 * wrapped?" without a debugger.
	 */
	wrappedCards: Array<{ tool: string; cards: number }>;
}

/** What one Pi component of a card keeps working: `render` plus the optional members. */
interface Renderable {
	render(width: number): readonly string[];
	invalidate?(): void;
	handleMouse?(event: Record<string, unknown>): Record<string, unknown> | undefined;
	wantsKeyRelease?: boolean;
	capturesViewportInput?: boolean;
}

/**
 * Own property on a renderers object THIS package wrapped: the resolver path and the adoption path
 * share it, so a card is wrapped exactly once no matter which path reached it first.
 */
export const TOOL_RENDERERS_WRAPPED: unique symbol = Symbol.for(
	"gentle-pi.shell-api/v2/bridge/tool-designs.renderers-wrapped",
);

const WIRING_STATE: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/tool-designs.wiring");

/** How many distinct failures are kept. A bounded record, so a plugin cannot grow it without limit. */
export const MAX_DESIGN_FAILURES = 20;

interface WiringState {
	/** The exact `pi` objects this process registered on; identity is the idempotency key. */
	targets: unknown[];
	lastOutcome?: ToolDesignResolverOutcome;
	lastReason?: string;
	/** Per tool, how many card components were built through the wrapper. */
	wrappedCards: Array<{ tool: string; cards: number }>;
	/** The designs that could not draw, one record per distinct cause. */
	failures: ToolDesignFailure[];
}

function wiringHost(): Record<symbol, WiringState | undefined> {
	// SAFETY: only `wiringState()` writes this key, and it re-checks the shape before trusting a value
	// left behind by another copy or an older load.
	return globalThis as unknown as Record<symbol, WiringState | undefined>;
}

function wiringState(): WiringState {
	const host = wiringHost();
	const existing = host[WIRING_STATE];
	if (existing !== undefined && Array.isArray(existing.targets)) {
		if (!Array.isArray(existing.wrappedCards)) existing.wrappedCards = [];
		if (!Array.isArray(existing.failures)) existing.failures = [];
		return existing;
	}
	const created: WiringState = { targets: [], wrappedCards: [], failures: [] };
	host[WIRING_STATE] = created;
	return created;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------------------------
// The selection store: one document, one map per switch space
// ---------------------------------------------------------------------------------------------

/** The key the bridge's switches live under, beside the `Sections` flags in the same store file. */
export const SELECTIONS_STORE_KEY = "selections";

/** Where one switch space is stored: `<kind>` → `<switch key>` → design id. */
type SwitchSpace = Record<string, string>;
type SelectionDocument = Record<string, SwitchSpace>;

/**
 * A NULL-prototype map: a persisted or plugin-declared key such as `__proto__` must be an ordinary
 * entry. On a plain `{}` that write hits the inherited setter, is silently dropped, and the next write
 * erases it.
 */
function emptySpace(): SwitchSpace {
	return Object.create(null) as SwitchSpace;
}

function emptyDocument(): SelectionDocument {
	return Object.create(null) as SelectionDocument;
}

function switchStore(): ReturnType<typeof createStoreSurface> {
	return createStoreSurface(BRIDGE_STORE_OWNER);
}

/**
 * The whole document, read live and validated: anything a hand-edited file put there that is not a
 * map of non-empty strings names no design and is dropped, so a broken file can never make a card
 * draw something the user did not choose.
 */
function selectionDocument(): SelectionDocument {
	const stored = switchStore().get<unknown>(SELECTIONS_STORE_KEY, {});
	const document = emptyDocument();
	if (!isRecord(stored)) return document;
	for (const [kind, space] of Object.entries(stored)) {
		if (!isRecord(space)) continue;
		const entries = emptySpace();
		for (const [key, id] of Object.entries(space)) {
			if (typeof id === "string" && id.length > 0) entries[key] = id;
		}
		document[kind] = entries;
	}
	return document;
}

/**
 * The key a single-value switch space stores under. A card style is one value per owner, not one value
 * per line, so its space holds one entry and any key the contract asks with reads it back.
 */
export const SINGLE_VALUE_KEY = "$";

/**
 * The id the user selected in one switch space, or `undefined` when the switch holds nothing. This is
 * the reader the contract's seam receives, installed by `installToolDesignSelectionStore()`.
 */
export function readStoredSelection(kind: SelectionKind, key: string): string | undefined {
	const space = selectionDocument()[kind];
	if (space === undefined) return undefined;
	if (Object.hasOwn(space, key)) return space[key];
	// A single-value space answers whatever key the contract asks with: the switch holds one choice, and
	// asking it with a per-line key would otherwise always read `native`.
	if (kind === "card-style" && Object.hasOwn(space, SINGLE_VALUE_KEY)) return space[SINGLE_VALUE_KEY];
	return undefined;
}

/** What the user selected on one tool-design line, or `undefined` when nothing was ever picked. */
export function getToolDesignSelection(line: string): string | undefined {
	return readStoredSelection("tool", line);
}

/**
 * Persist one switch value. Only the `kind` space of the document is touched, so a value another design
 * surface stored in the same file is never lost, and the selection is written BEFORE any frame is
 * asked for, so the host can never paint a value that was not stored.
 */
export function writeStoredSelection(kind: SelectionKind, key: string, id: string): void {
	const document = selectionDocument();
	const space = emptySpace();
	for (const [storedKey, stored] of Object.entries(document[kind] ?? {})) space[storedKey] = stored;
	space[key] = id;
	const next = emptyDocument();
	for (const [storedKind, stored] of Object.entries(document)) next[storedKind] = stored;
	next[kind] = space;
	switchStore().set(SELECTIONS_STORE_KEY, { ...next });
}

/**
 * Persist one tool-design line's value. Only the `tool` space of the document is touched, so a value
 * another design surface stored in the same file is never lost.
 */
export function setToolDesignSelection(line: string, id: string): void {
	writeStoredSelection("tool", line, id);
}

/**
 * Install the one reader the contract's resolution seam asks. Installing twice is a no-op: it is the
 * same function, and the seam stores the reader it is handed (`src/contract/selections.ts`). It
 * answers EVERY switch space from the bridge's own document, keyed by the contract's `(kind, key)`
 * pair, so one reader serves the tool, message and card-style lines without one of them blanking the
 * others.
 */
export function installToolDesignSelectionStore(): void {
	setSelectionStore(readStoredSelection);
}

// ---------------------------------------------------------------------------------------------
// The failures record
// ---------------------------------------------------------------------------------------------

/**
 * Record one design failure, ONCE per (tool, id, message): a design that throws every frame is one
 * fact, not one line per frame. Bounded, so a plugin cannot grow the record without limit.
 */
export function recordToolDesignFailure(tool: string, designId: string, message: string): void {
	const state = wiringState();
	const seen = state.failures.some(
		(failure) => failure.tool === tool && failure.designId === designId && failure.message === message,
	);
	if (seen) return;
	state.failures.push({ tool, designId, message });
	if (state.failures.length > MAX_DESIGN_FAILURES) {
		state.failures.splice(0, state.failures.length - MAX_DESIGN_FAILURES);
	}
}

/** The failures the last frames recorded, oldest first, as a copy. */
export function getToolDesignFailures(): ToolDesignFailure[] {
	return wiringState().failures.map((failure) => ({ ...failure }));
}

/**
 * Whether any live design claims this tool, which is what decides whether a card is worth wrapping at
 * all. Read from the contract's projection, never from a second index of this module's own.
 */
export function hasDesignForTool(tool: string): boolean {
	return toolDesignLines().some((line) => line.tools.includes(tool));
}

// ---------------------------------------------------------------------------------------------
// Wrapping the host's renderers
// ---------------------------------------------------------------------------------------------

/** The renderer members wrapped, with the argument index carrying the host's theme, its render context
 * and the part of the card that renderer draws. The two are wrapped SEPARATELY, so a design is told
 * which half of the card it is drawing instead of having to guess it from the rows. */
const WRAPPED_RENDERERS: ReadonlyArray<{
	member: "renderCall" | "renderResult";
	themeIndex: number;
	contextIndex: number;
	part: "call" | "result";
}> = [
	{ member: "renderCall", themeIndex: 1, contextIndex: 2, part: "call" },
	{ member: "renderResult", themeIndex: 2, contextIndex: 3, part: "result" },
];

/**
 * The call's arguments, read from the host's own render context (`tool-execution.js:76-90`) and taken
 * on every pass, because the context is live. Inside Pi's render loop: a host context whose accessors
 * throw has no arguments this module can read, so a scoped claim is simply not a candidate and the
 * host's own card stands.
 */
function callArgs(context: unknown): unknown {
	try {
		if (!isRecord(context)) return undefined;
		return "args" in context ? context["args"] : undefined;
	} catch {
		return undefined;
	}
}

/**
 * A copy of the host's renderers with the call/result renderer wrapped. Everything else — including
 * `renderShell`, which decides whether the host frames the card itself — is the host's own value.
 *
 * The copy is stamped with `TOOL_RENDERERS_WRAPPED`, and an already-stamped object comes back
 * untouched: the resolver path and the adoption path cooperate instead of stacking two wrappers (and
 * two design applications) around one card.
 */
export function wrapRenderers(
	renderers: ToolRenderersLike,
	tool: string,
	origin: ToolRendererWrapperOrigin = "resolver",
): ToolRenderersLike {
	// Already wrapped by the other path: wrapping again would apply the design twice.
	if (Object.hasOwn(renderers, TOOL_RENDERERS_WRAPPED)) return renderers;
	const wrapCall = typeof renderers["renderCall"] === "function";
	const wrapResult = typeof renderers["renderResult"] === "function";
	// Nothing renderable to wrap: hand the host's own object back rather than a copy nobody needs.
	if (!wrapCall && !wrapResult) return renderers;

	const wrapped: ToolRenderersLike = { ...renderers };
	for (const { member, themeIndex, contextIndex, part } of WRAPPED_RENDERERS) {
		const original = renderers[member];
		if (typeof original !== "function") continue;
		// SAFETY: `typeof` just proved this member callable. A renderer's arguments and its answer (a
		// Component) are objects the host owns, so they are forwarded rather than re-typed here.
		const hostRenderer = original as (...args: unknown[]) => unknown;
		wrapped[member] = function (this: unknown, ...args: unknown[]): unknown {
			const component = hostRenderer.apply(this, args);
			// The theme sits at the documented index of this renderer's arguments; the shell API only
			// forwards it.
			return wrapComponent(component, tool, args[themeIndex], args[contextIndex], origin, part);
		};
	}
	Object.defineProperty(wrapped, TOOL_RENDERERS_WRAPPED, {
		value: true,
		enumerable: false,
		configurable: true,
	});
	return wrapped;
}

/**
 * The Component Pi mounts for one card: it renders the host's component, then reads the LIVE selection
 * on every pass. No design selected (or a design that disappeared) returns the host's own lines
 * untouched. `invalidate()` and the optional mouse/key-release members are delegated, so the card keeps
 * behaving exactly as the host's did — only the rows can differ.
 */
function wrapComponent(
	component: unknown,
	tool: string,
	theme: unknown,
	hostContext: unknown,
	origin: ToolRendererWrapperOrigin,
	part: "call" | "result",
): unknown {
	if (!isRecord(component) || typeof component["render"] !== "function") return component;
	// SAFETY: a record whose own `render` is callable is exactly the Pi component contract
	// (`render(width): string[]`, plus the optional members). The shell API replaces nothing on the
	// host's object; it only calls `render`/`invalidate`/`handleMouse` and reads two booleans.
	const child = component as unknown as Renderable;
	const hostRender = child.render;
	// A card is now mounted through the resolver's wrapper: the diagnostics record can answer "is this
	// card even wrapped?" per tool. The adoption path counts its own cards separately.
	if (origin === "resolver") recordWrappedCard(tool);

	return {
		render(width: number): string[] {
			const lines = hostRender.call(child, width);
			// A host that answers something other than rows keeps its own answer; the design has nothing
			// to rewrite and the shell API invents nothing.
			if (!Array.isArray(lines)) return lines as string[];
			const rows = lines as string[];
			// The host's context is read BEFORE resolving: the scope decides on THIS call.
			const args = callArgs(hostContext);
			let selection: ToolDesignSelection;
			try {
				// Read on EVERY pass, never captured at resolution: that is what lets a design selected
				// after this card was drawn repaint it.
				selection = resolveToolDesignSelection(tool, args);
			} catch (error) {
				recordToolDesignFailure(tool, "(selection)", errorText(error));
				return rows;
			}
			// No design selected, or the selected one is gone: the host's bytes, untouched.
			if (selection.kind !== "design") return rows;
			const ctx: ToolDesignContext = { width, tool, theme, part };
			const applied = applyDesign(selection.design, rows, ctx);
			return applied === undefined ? rows : applied;
		},
		invalidate(): void {
			if (typeof child.invalidate === "function") child.invalidate.call(child);
		},
		handleMouse(event: Record<string, unknown>): Record<string, unknown> | undefined {
			if (typeof child.handleMouse === "function") return child.handleMouse.call(child, event);
			return undefined;
		},
		get wantsKeyRelease(): boolean {
			return child.wantsKeyRelease === true;
		},
		get capturesViewportInput(): boolean {
			return child.capturesViewportInput === true;
		},
	};
}

/**
 * Hand the host's own rows to the selected design. Returns `undefined` when the host's rows must stand
 * — a throw, or an answer that is not an array of strings — so the caller draws the host's card
 * unchanged. The design receives a COPY: a design that mutates its input cannot corrupt the array the
 * host's component still owns.
 */
function applyDesign(design: ToolDesignInput, lines: readonly string[], ctx: ToolDesignContext): string[] | undefined {
	let applied: unknown;
	try {
		applied = design.apply([...lines], ctx);
	} catch (error) {
		recordToolDesignFailure(ctx.tool, design.id, errorText(error));
		return undefined;
	}
	if (!Array.isArray(applied) || !applied.every((line) => typeof line === "string")) {
		recordToolDesignFailure(
			ctx.tool,
			design.id,
			"apply returned something that is not an array of strings; the host's own rows are drawn " +
				"instead. Return the rows to draw, e.g. `return lines`.",
		);
		return undefined;
	}
	// SAFETY: the element check above proves every member is a string.
	return applied as string[];
}

/** Record that one card of `tool` was built through the wrapper (monotonic, per process). */
function recordWrappedCard(tool: string): void {
	const state = wiringState();
	const entry = state.wrappedCards.find((candidate) => candidate.tool === tool);
	if (entry === undefined) state.wrappedCards.push({ tool, cards: 1 });
	else entry.cards += 1;
}

/**
 * The resolver this package registers. Returns `next()`'s renderers themselves only when the tool has
 * no design at all; otherwise a wrapper that reads the selection on every render pass, so a design
 * selected after a card was drawn repaints that card.
 */
export const toolDesignResolver: ToolDesignResolver = (toolName, next) => {
	// The host's own answer first, and outside the guard: a host resolver that throws keeps its own
	// failure path, and `next()` must run exactly once either way.
	const renderers = next();
	try {
		// No design for this tool: there is nothing to choose, so nothing may change, not even identity.
		if (!hasDesignForTool(toolName)) return renderers;
		if (renderers === undefined) return renderers;
		return wrapRenderers(renderers, toolName);
	} catch (error) {
		// A registry that refuses to answer is reported, and the host's card is what the user sees.
		recordToolDesignFailure(toolName, "(resolver)", errorText(error));
		return renderers;
	}
};

// ---------------------------------------------------------------------------------------------
// Installing on one host
// ---------------------------------------------------------------------------------------------

function recordOutcome(
	state: WiringState,
	result: InstallToolDesignResolverResult,
): InstallToolDesignResolverResult {
	state.lastOutcome = result.outcome;
	if (result.reason === undefined) delete state.lastReason;
	else state.lastReason = result.reason;
	return result;
}

/**
 * Install the resolver on one `pi`, once. Called from the same `session_start` that arms the row
 * surfaces, never at module load.
 *
 * The selection store is installed FIRST, because a resolver that cannot read the user's switch is
 * useless: with no reader, every resolve would report `no-reader` and draw the host's card. Idempotent
 * per `pi` object through the process-global slot, so a rebind, a `/reload` or a second loaded copy of
 * this package reports `already-registered` and adds no second resolver. A host without
 * `registerToolRenderer` is a reported outcome instead of a throw inside the session handler.
 */
export function installToolDesignResolver(pi: unknown): InstallToolDesignResolverResult {
	const state = wiringState();
	installToolDesignSelectionStore();
	let register: unknown;
	try {
		register = isRecord(pi) ? pi["registerToolRenderer"] : undefined;
	} catch (error) {
		return recordOutcome(state, { installed: false, outcome: "threw", reason: errorText(error) });
	}
	if (typeof register !== "function") {
		return recordOutcome(state, { installed: false, outcome: "no-register-function" });
	}
	if (state.targets.includes(pi)) {
		return recordOutcome(state, { installed: true, outcome: "already-registered" });
	}

	try {
		(register as (resolver: ToolDesignResolver) => void).call(pi, toolDesignResolver);
	} catch (error) {
		return recordOutcome(state, { installed: false, outcome: "threw", reason: errorText(error) });
	}
	state.targets.push(pi);
	return recordOutcome(state, { installed: true, outcome: "registered" });
}

/** Diagnostics snapshot for the diagnostics record. */
export function getToolDesignWiringDiagnostics(): ToolDesignWiringDiagnostics {
	const state = wiringState();
	return {
		registered: state.targets.length,
		...(state.lastOutcome === undefined ? {} : { lastOutcome: state.lastOutcome }),
		...(state.lastReason === undefined ? {} : { lastReason: state.lastReason }),
		wrappedCards: state.wrappedCards.map((entry) => ({ ...entry })),
	};
}

/** Test-only seam; deliberately not re-exported from `./bridge/index.ts`. */
export function resetToolDesignWiringForTests(): void {
	const state = wiringState();
	state.targets.length = 0;
	delete state.lastOutcome;
	delete state.lastReason;
	state.wrappedCards.length = 0;
	state.failures.length = 0;
}
