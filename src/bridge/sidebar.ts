// The rail backend: the seam that lets a contributed section reach Gentle Shell's fullscreen rail.
//
// ## Why the rail map, and not an API
//
// The rail is painted from ONE process-global map: the state hangs on the terminal object under
// `Symbol.for("gentle-pi.experimental-sidebar.state")` (`lib/shell-sidebar.ts:6`), and
// `state.parts` is a `Map<string, SidebarRail>` (`lib/shell-sidebar.ts:32`) created by
// `sidebarState(tui)` (`:66-69`) and written by `sidebarPart` (`:91`). The layout paints only the
// hard-coded keys `["todo", "jobs", "agents", "footer"]` (`lib/shell-sidebar-layout.ts:344`), so a new
// key never renders: contributing rows to one of those parts is the only way in. This backend wraps all
// four, because a section may ask to sit before the first one, after one of the middle ones, or after
// the last (`SIDEBAR_RAIL_KEY`).
//
// ## Order independence
//
// The host registers its parts itself — `footer` (`extensions/gentle-shell.ts:2879`), `jobs`
// (`:2947`), `todo` (`extensions/gentle-todo.ts:292`), `agents` (`extensions/gentle-agents.ts:2575`) —
// so arming may run before OR after any of them. The rail is therefore not the seam; the MAP is. On
// install this module patches the map instance's own `set` and `get`:
//
// - `set` wraps the value when the key is one of the four painted parts, so a registration that
//   happens after arming is captured with no polling;
// - `get` wraps and stores on read, so a value written by a path that skipped our `set` (foreign code
//   calling `Map.prototype.set`, a copy loaded before us) still arrives wrapped, and every later read
//   returns the SAME wrapper object. Stable identity matters: the layout's memo compares the component,
//   and foreign readers compare `parts.get(key).spend` results.
//
// **Why patch the instance instead of subclassing or replacing the map:** `sidebarPart` and every other
// reader re-reads `state.parts` from the state object, but nothing in the host forbids a third-party
// extension from holding its own reference to the map it got earlier. A replacement `Map` would leave
// those holders writing into a copy nobody intercepts, and a `Map` subclass cannot be created from an
// existing map without changing its identity. Patching the instance's own `set`/`get` (non-enumerable,
// configurable) keeps the identity every holder already has, keeps the prototype's methods intact, and
// — unlike a prototype patch — is scoped to the one host map. Restoring is exact: the own property is
// deleted, or the own descriptor that was there before is put back.
//
// ## Wrapping a rail
//
// The wrapper spreads the host rail (`{ ...rail, render, cardGroups, handleMouse }`) so `digest`,
// `spend`, `surface`, `summary`, `open`, `alert`, `invalidate` and every other own enumerable field keep
// reaching their readers with their identity untouched. `digest` is specifically NOT spread: it is
// replaced by a function that answers the host's own value while nothing contributes a signature,
// because the layout memo compares digest VALUES (`lib/shell-sidebar-layout.ts:117,355`) and never
// function identity. The host's rails are object literals, so an own-property spread carries every
// field; a class instance whose methods live on the prototype would need a prototype-preserving
// wrapper, which no host rail requires — and the limit is pinned by a test rather than left to prose.
//
// `render`/`cardGroups` delegate first and only then add: our rows go around the host's own, never
// instead of them. `handleMouse` delegates every event to the host's own handler, with the host's own
// coordinates, and answers an event that lands on a row this backend contributed itself — the host's
// part handler answers every move inside its frame, so waiting for it to decline would never reach us.
//
// ## Markers and idempotency
//
// Same discipline as the capture backend (`./capture.ts`): a marker certifies the EXACT function or
// object it names, is read as an OWN property, and never through the prototype chain.
//
// - `PARTS_INTERCEPTED` (own property on the map) → the exact `set` function installed. A second
//   install, a rebind or a second copy of this package sees it and reports `already-intercepted`
//   instead of stacking a second layer.
// - `RAIL_WRAPPED` (own property on the wrapper) → the exact host rail object it wraps. That makes
//   wrapping idempotent (re-wrapping our own wrapper would double every contributed group) and leaves
//   a FOREIGN wrapper in place: we wrap around it, never replace it.
//
// ## Disable and foreign references
//
// `disableSidebarBackend()` puts the host's rail back and unpatches the map, then bumps the generation.
// Every method the wrapper exposes captures the generation it was built in and degrades to a plain
// pass-through afterwards, so a wrapper that foreign code kept a reference to cannot contribute rows,
// groups or mouse targets once the backend is off.
//
// ## Namespace
//
// `Symbol.for("gentle-pi.shell-api/v2/bridge/sidebar/…")`, versioned like the rest of the bridge: Pi
// may evaluate this source more than once in one process (every plugin inlines its own copy), so no
// state lives on module scope, and a future shape takes a new key instead of mutating this one.
//
// ## Who may contribute, and why the owner is the key
//
// The rail is a seam SEVERAL owners reach in one process: the section renderer under the package's own
// plumbing owner, and whatever a second inlined copy contributes. So the contributors live in one Map
// keyed by OWNER (S3/S4), never in a single field:
//
// - the same owner re-registering REPLACES its entry, so a reload, a rebind or a second copy of this
//   package cannot stack two layers of the same renderer;
// - a different owner contributes BESIDE the first, and the composition order is the owner's
//   code-unit order — never module evaluation order, so a plugin's load timing cannot reorder another
//   owner's rows;
// - nothing here is keyed by visible text. Two owners whose sections carry the SAME title produce two
//   blocks and two cards; a heading is never an identity (S5). The title a human reads is resolved
//   once, by the contract's name policy in `renderSections`, and this backend keeps both.
//
// Each owner's blocks are handed to `handleMouse` as that owner's own row ranges, so a click on one
// owner's row never reaches another owner's target.
//
// ## Reaching a real `tui`
//
// A rail state is reached through a `tui`: `sidebarState(tui)` reads `tui.terminal`. Pi has no `tui`
// getter on `ExtensionUIContext`; the only surfaces that hand an extension factory the real TUI are the
// widget/footer/header/custom installers, and each installs a rendered component. So the rail state
// comes from a RESOLVER the caller supplies (`installSidebarBackend(() => tuiLike)`), which keeps the
// eventual acquisition path a wiring detail of the session entry rather than a rewrite of this module.

import { isRecord } from "../contract/input.ts";
import { compareCodeUnits } from "../contract/order.ts";
import { RAIL_PARTS } from "../contract/sections.ts";
import type { RailPart } from "../contract/types.ts";

/** The host's own state key: the seam this backend intercepts. Never our own state. */
const HOST_STATE = Symbol.for("gentle-pi.experimental-sidebar.state");

/** Process-global backend state, shared across copies like every other bridge slot. */
const BACKEND_STATE = Symbol.for("gentle-pi.shell-api/v2/bridge/sidebar/state");
/** Own property on an intercepted map → the exact `set` function this module installed. */
const PARTS_INTERCEPTED = Symbol.for("gentle-pi.shell-api/v2/bridge/sidebar/parts");
/** Own property on a wrapper rail → the exact host rail object it wraps. */
const RAIL_WRAPPED = Symbol.for("gentle-pi.shell-api/v2/bridge/sidebar/rail");

/**
 * The part that ends the rail, and the one `"end"` means. The layout paints `todo`, `jobs`, `agents`,
 * `footer` in that order (`lib/shell-sidebar-layout.ts:344`), so the footer is after every native
 * section. Every painted part is wrapped (a section may ask for `"start"` or `after` any of them);
 * this key stays the one the diagnostics call "the rail".
 */
export const SIDEBAR_RAIL_KEY = "footer";

/** Whether a map key is a part the layout paints, and therefore one this backend wraps. */
function isPaintedRailKey(key: string): key is RailPart {
	return (RAIL_PARTS as readonly string[]).includes(key);
}

/** Row ranges of the section cards a part draws, as the host's `cardGroups` returns them. */
export interface RailGroupLayout {
	groups: Array<{ start: number; end: number }>;
	loose?: number[];
}

/** What a pointer handler answers: the host's `{ handled, render }`, or our target's own result. */
export interface RailMouseResult {
	handled?: boolean;
	render?: boolean;
	[key: string]: unknown;
}

/**
 * The part of a rail this backend depends on. Every other own enumerable string-keyed property of the
 * host's rail is carried through the wrapper's spread — in practice `digest`, `spend`, `surface`,
 * `summary`, `open`, `alert` and `invalidate` — but "every field" would be false: a non-enumerable
 * property, a method that lives on the prototype, and a getter (snapshotted once at wrap time) do not
 * survive the spread. The suite pins that limit rather than leaving it to prose.
 */
export interface SidebarRailLike {
	render(width: number): string[];
	cardGroups?(width: number): RailGroupLayout | undefined;
	/** The `Component`'s normalized mouse handler; the layout maps a hit into the part's frame first. */
	handleMouse?(event: unknown): RailMouseResult | undefined;
	/**
	 * Cheap live-state digest; the layout memo skips a re-render while its VALUE holds
	 * (`lib/shell-sidebar-layout.ts:117,355`). A wrapper may answer `undefined` when neither the host
	 * nor a contributor has a signature: the layout's reader treats that as "no digest" and falls back
	 * to the revision, which is how a rail without this member behaves. That case stays
	 * distinguishable, so the option is typed here rather than hidden behind a cast.
	 */
	digest?(): string | undefined;
}

/**
 * A value in the host's rail map. The host types it as a map of rails; this backend hands anything it
 * cannot wrap back unchanged instead of claiming every value is a rail, so a foreign write cannot
 * crash a read.
 */
export type RailMapValue = SidebarRailLike | Record<string, unknown> | undefined;

/** What a contributor adds to ONE wrapped part: rows around the host's own. */
export interface RailContribution {
	lines: string[];
	/** Card groups for `lines`, as row ranges RELATIVE to `lines[0]`; the wrapper offsets them. */
	groups: Array<{ start: number; end: number }>;
}

/** One part's contribution: a block drawn above the host's rows and/or a block drawn below them. */
export interface RailPartContribution {
	/** Drawn BEFORE the host's own rows. Absent means nothing above them. */
	before?: RailContribution;
	/** Drawn AFTER the host's own rows. Absent means nothing below them. */
	after?: RailContribution;
}

/** What a contributor is told about the frame it is being asked to contribute to. */
export interface RailContributorContext {
	/** The rail part currently rendering (`todo`, `jobs`, `agents`, `footer`). */
	part: RailPart;
	/**
	 * The parts the host paints, in paint order — what a placement resolves against. A part that is
	 * absent from the map, hidden by `state.visibility.todo === false`, or that rendered no rows in the
	 * previous frame is not painted, and an anchor on it falls forward to the next painted one.
	 */
	painted: readonly RailPart[];
}

/**
 * The extension point the section renderer plugs into. It knows nothing about sections: it contributes
 * rows around one part's own, their card groups, and may answer mouse events over them.
 */
export interface RailContributor {
	render(width: number, context: RailContributorContext): RailPartContribution | undefined;
	/**
	 * A cheap signature of the live state the contributed rows paint. The layout re-renders a part only
	 * when its digest changes, so a row whose `meta` moved between frames must move this value.
	 */
	digest?(context: RailContributorContext): string;
	/**
	 * Our own mouse targets. An event over a row this contributor rendered is offered here FIRST (the
	 * host's own part handler answers every move inside its frame, so waiting for it to decline would
	 * never reach us); every other event is offered here only after the host's own handler declined, so
	 * the host's own targets win wherever it has one. The event's `y` is in the PART's frame, so
	 * `position` says which of those rows are this contributor's.
	 */
	handleMouse?(event: unknown, position?: RailContributionPosition): RailMouseResult | undefined;
}

/** A half-open range of rows in one part's rendered frame: `[start, end)`. */
export interface RailRowRange {
	start: number;
	end: number;
}

/** Where a contributor's rows sit inside the part's rendered frame. */
export interface RailContributionPosition {
	/** The part whose frame the event's `y` counts. */
	part: string;
	/**
	 * The width the event was mapped at for this part — the width whose memo entry produced the ranges
	 * below. A contributor records its rows per part AND per width, so an event that does not match the
	 * width its rows were drawn at is declined instead of mapped onto a stale offset. Optional: a
	 * position produced by an older copy carries no width, and a contributor that checks it declines.
	 */
	width?: number;
	/** The host's own rows in that frame. */
	native?: RailRowRange;
	/** The rows this contributor drew ABOVE the host's own. */
	before?: RailRowRange;
	/** The rows this contributor drew BELOW the host's own. */
	after?: RailRowRange;
}

/**
 * A `tui`-like object: all this backend reads is `terminal`, which carries the host's rail state. The
 * index signature keeps the host's other members irrelevant instead of demanding an exact shape.
 */
export interface SidebarTuiLike {
	terminal?: unknown;
	[key: string]: unknown;
}

/**
 * Supplies the `tui`-like object whose `terminal` carries the host's rail state. Deliberately a
 * function: the real acquisition path may only have a `tui` later (see the module comment).
 */
export type SidebarTuiResolver = () => SidebarTuiLike | undefined;

export type SidebarInstallOutcome =
	| "intercepted"
	| "already-intercepted"
	| "no-sidebar-state"
	| "resolver-threw";

/**
 * What the wiring last recorded: an install attempt's outcome, or a problem that prevented one (no
 * `setWidget` surface, or a factory that has not run yet). The diagnostics report tells the difference
 * between "we could not reach a rail" and "we never had a way to try".
 */
export type SidebarRecordedOutcome = SidebarInstallOutcome | "no-widget-surface";

/** What one install attempt did, so the caller and the diagnostics can report it. */
export interface InstallSidebarResult {
	installed: boolean;
	outcome: SidebarInstallOutcome;
	/** Whether the part `"end"` draws in (the host's `footer`) was already in the map when we looked. */
	rail: "wrapped" | "pending";
	/** Only for `resolver-threw`: the resolver's message. */
	reason?: string;
}

export type SidebarFailurePhase = "render" | "cardGroups" | "contribute" | "handleMouse" | "digest";

/** A delegated host call or a contributor call that threw; recorded, never swallowed silently. */
export interface SidebarFailure {
	key: string;
	phase: SidebarFailurePhase;
	message: string;
}

export interface SidebarDiagnostics {
	/** Host rail maps currently intercepted in this process. */
	interceptedMaps: number;
	/** Painted parts currently wrapped, across every intercepted map (four per complete map). */
	wrappedRails: number;
	/**
	 * Whether the part `"end"` draws in (the host's `footer`) is wrapped in the first intercepted map.
	 * Reported separately from `wrappedRails` because the four parts are wrapped independently.
	 */
	rail?: "wrapped" | "pending";
	lastFailures: SidebarFailure[];
	/** The most recent install attempt's outcome; absent until the backend is installed once. */
	lastOutcome?: SidebarRecordedOutcome;
	/** Only for `resolver-threw` and `no-widget-surface`: the reason, verbatim. */
	lastReason?: string;
}

type Rail = SidebarRailLike & Record<string, unknown>;
type RailMap = Map<string, RailMapValue>;
type MapSet = RailMap["set"];
type MapGet = RailMap["get"];
type MapDelete = RailMap["delete"];
type MapClear = RailMap["clear"];

/** One patched map, with everything a restore needs. */
interface Interception {
	parts: RailMap;
	/**
	 * The host's sidebar state object the map came from. Kept for one field only: `visibility.todo`,
	 * which the layout applies BEFORE asking a part to render, so a part the host hides must not be
	 * treated as a placement anchor. Reading it is optional-chained and a missing field means painted.
	 */
	hostState?: Record<string, unknown>;
	/** The own descriptor the map had before us, if any, so a restore is exact. */
	ownSet?: PropertyDescriptor;
	ownGet?: PropertyDescriptor;
	ownDelete?: PropertyDescriptor;
	ownClear?: PropertyDescriptor;
	/** The methods that were in force before us; a foreign patch stays reachable through them. */
	originalSet: MapSet;
	originalGet: MapGet;
	originalDelete: MapDelete;
	originalClear: MapClear;
	patchedSet: MapSet;
	patchedGet: MapGet;
	patchedDelete: MapDelete;
	patchedClear: MapClear;
}

/** One wrapped part, per (map, key), so a disable can put the host's own rail back. */
interface WrappedRailRecord {
	parts: RailMap;
	key: string;
	original: RailMapValue;
	wrapper: RailMapValue;
	/**
	 * How many rows the host's own `render` produced the last time it was asked — the render-side
	 * answer to "is this part painted?". Absent before the first frame: an unrendered part is assumed
	 * painted, which is what makes the very first frame resolve the way the rail looks.
	 */
	nativeRows?: number;
}

/** One owner's block as it really sits in the part's frame. */
interface OwnerBlock {
	owner: string;
	contributor: RailContributor;
	side: "before" | "after";
	/** Absolute row range in the part frame: `[start, end)`. */
	start: number;
	end: number;
	/** The block's card groups, already absolute. */
	groups: Array<{ start: number; end: number }>;
}

/** One part's whole contribution: every owner's blocks, with absolute positions. */
interface ContributedFrame {
	before: string[];
	after: string[];
	beforeLength: number;
	blocks: OwnerBlock[];
	/** Every contributor asked for this frame, in the order it was asked. */
	contributors: Array<{ owner: string; contributor: RailContributor }>;
}

/** One render's worth of state, so `cardGroups` and `handleMouse` need not re-run the host or the contributors. */
interface RailMemoEntry {
	nativeLength: number;
	frame: ContributedFrame;
}

interface SidebarBackendState {
	/** Bumped by a disable/reset; a wrapper from an older generation is a pass-through. */
	generation: number;
	intercepted: Interception[];
	wrapped: WrappedRailRecord[];
	/**
	 * One contributor per owner, on this shared slot. A Map (never a single field) because the rail is a
	 * seam SEVERAL owners reach: the section renderer under the package's own plumbing owner, and — in a
	 * process where two plugins each inlined their own copy — whatever the other copy contributes. A
	 * single slot would let the last registration replace the previous one in silence, which is exactly
	 * the collision this contract exists to close.
	 */
	contributors: Map<string, RailContributor>;
	lastFailures: SidebarFailure[];
	/** Remembered so the diagnostics can answer "was the rail ever reached?". */
	lastOutcome?: SidebarRecordedOutcome;
	lastReason?: string;
}

function backendHost(): Record<symbol, SidebarBackendState | undefined> {
	// SAFETY: only `sidebarState()` writes this key, and it validates every field before trusting a
	// value it finds, so a foreign or partial slot is replaced rather than used.
	return globalThis as unknown as Record<symbol, SidebarBackendState | undefined>;
}

function sidebarState(): SidebarBackendState {
	const host = backendHost();
	const existing = host[BACKEND_STATE];
	if (
		existing !== undefined &&
		typeof existing.generation === "number" &&
		Array.isArray(existing.intercepted) &&
		Array.isArray(existing.wrapped) &&
		Array.isArray(existing.lastFailures)
	) {
		// A copy evaluated before the contributor registry existed left the rest of the slot in place;
		// filling the one missing field keeps its interceptions instead of dropping a live map.
		if (!(existing.contributors instanceof Map)) existing.contributors = new Map();
		return existing;
	}
	const created: SidebarBackendState = {
		generation: 0,
		intercepted: [],
		wrapped: [],
		contributors: new Map(),
		lastFailures: [],
	};
	host[BACKEND_STATE] = created;
	return created;
}

/** Diagnostics snapshot for `status` and for this backend's own tests. */
export function getSidebarDiagnostics(): SidebarDiagnostics {
	const state = sidebarState();
	const interception = state.intercepted[0];
	return {
		interceptedMaps: state.intercepted.length,
		wrappedRails: state.wrapped.length,
		...(interception === undefined ? {} : { rail: railStatus(interception.parts) }),
		lastFailures: [...state.lastFailures],
		...(state.lastOutcome === undefined ? {} : { lastOutcome: state.lastOutcome }),
		...(state.lastReason === undefined ? {} : { lastReason: state.lastReason }),
	};
}

/** Test-only seam: forget every record and failure, so one test cannot leak into another. */
export function resetSidebarStateForTests(): void {
	const state = sidebarState();
	state.intercepted.length = 0;
	state.wrapped.length = 0;
	state.contributors.clear();
	state.lastFailures.length = 0;
	delete state.lastOutcome;
	delete state.lastReason;
	// Bump so a wrapper a previous test retained becomes a pass-through instead of contributing.
	state.generation += 1;
}

/**
 * Install, replace or clear the contribution one owner makes to the rail.
 *
 * The owner is the identity, exactly as it is everywhere else in the contract: the SAME owner
 * re-registering replaces its entry in place (a reload, a rebind or a second copy of this package
 * cannot stack two layers of the same contributor), while a DIFFERENT owner contributes beside it.
 * Contributions are composed per part in owner order, never in module evaluation order, so nothing a
 * plugin does at load time can reorder another owner's rows.
 *
 * `undefined` clears that owner's contribution and leaves every other owner's untouched.
 */
export function setRailContributor(owner: string, contributor: RailContributor | undefined): void {
	const contributors = sidebarState().contributors;
	if (contributor === undefined) {
		contributors.delete(owner);
		return;
	}
	contributors.set(owner, contributor);
}

/**
 * Record that the wiring could not even attempt an install — Pi's UI has no `setWidget`, or the factory
 * it accepted has not run yet. Reported by the diagnostics as unarmed WITH the reason, so a missing
 * section is explainable instead of silent. Never throws: reporting must not break a session start.
 */
export function noteSidebarUnavailable(reason: string): void {
	const state = sidebarState();
	state.lastOutcome = "no-widget-surface";
	state.lastReason = reason;
}

/**
 * Intercept the host's rail map so our contribution reaches the part the layout paints, whether the
 * host registers that part before or after this call. Safe to call repeatedly: a second arm, a rebind
 * or a second copy of the package reports `already-intercepted` and installs nothing new.
 */
export function installSidebarBackend(resolveTui: SidebarTuiResolver): InstallSidebarResult {
	const result = attemptInstall(resolveTui);
	// Remembered for the diagnostics: "the rail was never reached" must be answerable.
	const state = sidebarState();
	state.lastOutcome = result.outcome;
	if (result.reason === undefined) delete state.lastReason;
	else state.lastReason = result.reason;
	return result;
}

function attemptInstall(resolveTui: SidebarTuiResolver): InstallSidebarResult {
	let resolved: SidebarTuiLike | undefined;
	try {
		resolved = resolveTui();
	} catch (error) {
		// The wiring may not have a `tui` yet; that is a reported outcome, never a crash.
		return { installed: false, outcome: "resolver-threw", rail: "pending", reason: errorMessage(error) };
	}

	const parts = resolveParts(resolved);
	if (parts === undefined) return { installed: false, outcome: "no-sidebar-state", rail: "pending" };
	return intercept(parts, hostSidebarStateOf(resolved));
}

/**
 * Read the host's rail map from a `tui`-like object, exactly as `sidebarState(tui)` does: the state
 * hangs on `tui.terminal`, never on the `tui` itself. Absent state is never created here — inventing an
 * empty map would fabricate host state and mask a wiring mistake.
 */
function resolveParts(tui: SidebarTuiLike | undefined): RailMap | undefined {
	const state = hostSidebarStateOf(tui);
	if (state === undefined) return undefined;
	const parts = state.parts;
	if (!(parts instanceof Map)) return undefined;
	// SAFETY: the host declares `parts` as `Map<string, SidebarRail>`, and `SidebarRailLike` is the
	// part of a rail this backend relies on; anything else a foreign writer puts there is handled
	// defensively by `isRailLike` before it is wrapped.
	return parts as RailMap;
}

/**
 * The host's sidebar state object, read from the `tui` exactly as `sidebarState(tui)` writes it
 * (`lib/shell-sidebar.ts:66-69`): the state hangs on `tui.terminal`, never on the `tui` itself.
 *
 * Exported because the rail rendering unit performs the host's own hover steps against the SAME
 * published slots. One reader for one seam: a second copy of this lookup would be a second place to get
 * the symbol wrong.
 */
export function hostSidebarStateOf(tui: unknown): Record<string, unknown> | undefined {
	if (!isRecord(tui)) return undefined;
	const terminal = tui.terminal;
	if (!isRecord(terminal)) return undefined;
	// SAFETY: the host stores its state under a symbol key; `isRecord` already proved the terminal is
	// an object, and everything read below is re-validated before use.
	const state = (terminal as Record<symbol, unknown>)[HOST_STATE];
	return isRecord(state) ? state : undefined;
}

function intercept(parts: RailMap, hostState?: Record<string, unknown>): InstallSidebarResult {
	const state = sidebarState();
	const existing = state.intercepted.find((record) => record.parts === parts);

	// The marker certifies the EXACT function we installed, read as an own property: a marker found
	// through the prototype chain describes some other object, and a marker whose value is not the
	// live `set` means foreign code replaced ours since (so we re-patch around it below).
	if (existing !== undefined && parts.set === existing.patchedSet) {
		// Already intercepted. Still make sure every painted part currently in the map is wrapped: a
		// value that arrived through a path which skipped our `set` is wrapped by our `get`.
		primePaintedParts(parts);
		return { installed: true, outcome: "already-intercepted", rail: railStatus(parts) };
	}
	if (existing !== undefined) state.intercepted.splice(state.intercepted.indexOf(existing), 1);

	const ownSet = Object.getOwnPropertyDescriptor(parts, "set");
	const ownGet = Object.getOwnPropertyDescriptor(parts, "get");
	const ownDelete = Object.getOwnPropertyDescriptor(parts, "delete");
	const ownClear = Object.getOwnPropertyDescriptor(parts, "clear");
	// Whatever is in force now stays reachable, so a foreign patch already on the map keeps running.
	const originalSet = parts.set;
	const originalGet = parts.get;
	const originalDelete = parts.delete;
	const originalClear = parts.clear;

	const patchedSet = function (this: RailMap, key: string, value: RailMapValue) {
		const stored = isPaintedRailKey(key) ? wrapRail(parts, key, value) : value;
		return originalSet.call(this, key, stored);
	} as MapSet;

	const patchedGet = function (this: RailMap, key: string) {
		const value = originalGet.call(this, key);
		if (!isPaintedRailKey(key) || value === undefined) return value;
		const wrapped = wrapRail(parts, key, value);
		if (wrapped === value) return value;
		// Store through the ORIGINAL set: re-entering our own patch would wrap twice for nothing.
		originalSet.call(this, key, wrapped);
		return wrapped;
	} as MapGet;

	// Deletion prunes the wrapped record, so diagnostics cannot claim a part is wrapped after the host
	// dropped it.
	const patchedDelete = function (this: RailMap, key: string): boolean {
		const deleted = originalDelete.call(this, key);
		if (deleted) forgetWrapped(parts, key);
		return deleted;
	} as MapDelete;

	const patchedClear = function (this: RailMap): void {
		originalClear.call(this);
		forgetWrapped(parts);
	} as MapClear;

	defineHidden(parts, "set", patchedSet);
	defineHidden(parts, "get", patchedGet);
	defineHidden(parts, "delete", patchedDelete);
	defineHidden(parts, "clear", patchedClear);
	defineHidden(parts, PARTS_INTERCEPTED, patchedSet);

	state.intercepted.push({
		parts,
		...(hostState === undefined ? {} : { hostState }),
		ownSet,
		ownGet,
		ownDelete,
		ownClear,
		originalSet,
		originalGet,
		originalDelete,
		originalClear,
		patchedSet,
		patchedGet,
		patchedDelete,
		patchedClear,
	});
	primePaintedParts(parts);
	return { installed: true, outcome: "intercepted", rail: railStatus(parts) };
}

/** Read every painted key once, so a part registered before our arm arrives wrapped (see `patchedGet`). */
function primePaintedParts(parts: RailMap): void {
	for (const key of RAIL_PARTS) void parts.get(key);
}

/** Drop the wrapped-rail records for a part, so a deleted or cleared key is not reported as wrapped. */
function forgetWrapped(parts: RailMap, key?: string): void {
	const state = sidebarState();
	for (let index = state.wrapped.length - 1; index >= 0; index -= 1) {
		const record = state.wrapped[index];
		if (record === undefined || record.parts !== parts) continue;
		if (key !== undefined && record.key !== key) continue;
		state.wrapped.splice(index, 1);
	}
}

function railStatus(parts: RailMap): "wrapped" | "pending" {
	return parts.get(SIDEBAR_RAIL_KEY) === undefined ? "pending" : "wrapped";
}

/** Put the host's own rail back and unpatch every map we intercepted. Returns rails restored. */
export function disableSidebarBackend(): number {
	const state = sidebarState();
	const rails = state.wrapped.splice(0);
	let restored = 0;

	for (const interception of state.intercepted.splice(0)) {
		for (const rail of rails) {
			if (rail.parts !== interception.parts) continue;
			// Write through the ORIGINAL methods: our own `set` would wrap the host's rail again.
			const current = interception.originalGet.call(interception.parts, rail.key);
			if (current !== rail.wrapper) continue; // foreign code replaced it since: leave its value
			interception.originalSet.call(interception.parts, rail.key, rail.original);
			restored += 1;
		}
		restoreOwnMethod(interception.parts, "set", interception.patchedSet, interception.ownSet);
		restoreOwnMethod(interception.parts, "get", interception.patchedGet, interception.ownGet);
		restoreOwnMethod(interception.parts, "delete", interception.patchedDelete, interception.ownDelete);
		restoreOwnMethod(interception.parts, "clear", interception.patchedClear, interception.ownClear);
		if (Object.hasOwn(interception.parts, PARTS_INTERCEPTED)) {
			// SAFETY: the marker is the only symbol-keyed property this module writes on the map, and a
			// `Map` is an object, so it is reachable through a widened index type; this only removes it.
			delete (interception.parts as unknown as Record<PropertyKey, unknown>)[PARTS_INTERCEPTED];
		}
	}

	// A wrapper retained by foreign code becomes a pass-through through this bump. The remembered
	// outcome stays: "installed once, now off" is what lets the diagnostics answer "unarmed" rather
	// than "never attempted".
	state.generation += 1;
	return restored;
}

function restoreOwnMethod(
	parts: RailMap,
	name: "set" | "get" | "delete" | "clear",
	patched: unknown,
	own: PropertyDescriptor | undefined,
): void {
	// SAFETY: `parts` is a real `Map`, i.e. an object; these are ordinary string-keyed properties of it,
	// so reading and deleting them through a widened index type is exact.
	const target = parts as unknown as Record<string, unknown>;
	if (target[name] !== patched) return; // not ours any more: never clobber a foreign patch
	if (own === undefined) delete target[name];
	else Object.defineProperty(parts, name, own);
}

/**
 * Wrap one host rail, once. A value that is already our wrapper is returned unchanged, which is what
 * keeps a second install, a rebind and a second package copy from stacking wrappers or doubling the
 * contributed card groups.
 */
function wrapRail(parts: RailMap, key: string, rail: RailMapValue): RailMapValue {
	if (!isRailLike(rail)) return rail;
	if (isOurWrapper(rail)) return rail;

	const state = sidebarState();
	const original = rail;
	const generation = state.generation;
	const memo = new Map<number, RailMemoEntry>();
	// Only the four painted keys are ever wrapped (`isPaintedRailKey`), so this cast names the part the
	// contributor is told about, and nothing else is inferred from it.
	const part = key as RailPart;

	const wrapper: Rail = {
		...original,
		render: (width: number) => renderThrough(parts, part, original, generation, memo, width),
		cardGroups: (width: number) => groupsThrough(parts, part, original, generation, memo, width),
		handleMouse: (event: unknown) => mouseThrough(part, original, generation, memo, event),
	};

	// The digest is the one field that is not a pass-through: the layout memo re-renders a part only
	// when its digest VALUE moves, so a live row field (`meta`) would otherwise never repaint. When
	// nothing contributes a signature the value is the host's own, unchanged.
	wrapper.digest = () => digestValue(part, original, generation, paintedParts(parts));

	Object.defineProperty(wrapper, RAIL_WRAPPED, {
		value: original,
		enumerable: false,
		configurable: true,
	});
	Object.defineProperty(wrapper, "railMemo", {
		value: memo,
		enumerable: false,
		configurable: true,
	});

	const record: WrappedRailRecord = { parts, key, original, wrapper };
	const index = state.wrapped.findIndex((entry) => entry.parts === parts && entry.key === key);
	if (index === -1) state.wrapped.push(record);
	else state.wrapped[index] = record;
	return wrapper;
}

function isRailLike(value: RailMapValue): value is Rail {
	return isRecord(value) && typeof value.render === "function";
}

/**
 * The rail contributors, in a deterministic order: by owner, never by module evaluation order.
 *
 * The owner sort is what makes two owners' rows reproducible: a process where two plugins loaded in
 * either order composes the same frame, which is the same rule the contract applies to every ordered
 * list it resolves (`(order, owner, id)` in `../contract/order.ts`).
 */
function contributorsInOrder(): Array<{ owner: string; contributor: RailContributor }> {
	const entries: Array<{ owner: string; contributor: RailContributor }> = [];
	for (const [owner, contributor] of sidebarState().contributors) entries.push({ owner, contributor });
	return entries.sort((left, right) => compareCodeUnits(left.owner, right.owner));
}

/**
 * The parts the host actually paints, in paint order — what a placement resolves against.
 *
 * Three facts make a part painted: it is in the map (the host registered it and did not dispose it),
 * the host's own visibility switch does not hide it (`state.visibility.todo === false`, the filter the
 * layout applies at `lib/shell-sidebar-layout.ts:344`), and its own `render` did not return an empty
 * frame the last time it ran. A part that has not rendered yet counts as painted: the first frame must
 * resolve the way the rail looks, not the way an empty observation would.
 */
function paintedParts(parts: RailMap): RailPart[] {
	const state = sidebarState();
	const visibility = hostVisibility(parts);
	return RAIL_PARTS.filter((key) => {
		if (key === "todo" && visibility?.todo === false) return false;
		const record = state.wrapped.find((entry) => entry.parts === parts && entry.key === key);
		return record !== undefined && record.nativeRows !== 0;
	});
}

/** The host's own `state.visibility`, when the object the map came from carries one. */
function hostVisibility(parts: RailMap): { todo?: boolean } | undefined {
	const hostState = sidebarState().intercepted.find((entry) => entry.parts === parts)?.hostState;
	const visibility = hostState?.visibility;
	return isRecord(visibility) ? (visibility as { todo?: boolean }) : undefined;
}

/** Remember how many rows one part's own render produced, so "painted" is a measurement. */
function recordNativeRows(parts: RailMap, key: RailPart, rows: number): void {
	const record = sidebarState().wrapped.find((entry) => entry.parts === parts && entry.key === key);
	if (record !== undefined) record.nativeRows = rows;
}

/**
 * The parts the host paints right now, for a caller that has no frame of its own (the diagnostics).
 * Before the first interception — or before any frame — this is every painted key, which is the rail's
 * normal shape: `todo`, `jobs`, `agents`, `footer`.
 */
export function observedPaintedParts(): RailPart[] {
	const interception = sidebarState().intercepted[0];
	return interception === undefined ? [...RAIL_PARTS] : paintedParts(interception.parts);
}

/** Own-property identity check: the marker's value is the exact rail this object wraps. */
function isOurWrapper(value: RailMapValue): boolean {
	if (!isRecord(value) || !Object.hasOwn(value, RAIL_WRAPPED)) return false;
	// SAFETY: the only writer of this symbol key is `wrapRail` above, whose value is a rail object.
	return isRecord((value as Record<symbol, unknown>)[RAIL_WRAPPED]);
}

/** Delegate to the host's `render`, then wrap our own rows around it — if the host painted anything. */
function renderThrough(
	parts: RailMap,
	key: RailPart,
	original: Rail,
	generation: number,
	memo: Map<number, RailMemoEntry>,
	width: number,
): string[] {
	if (sidebarState().generation !== generation) return [...(original.render(width) ?? [])];

	let native: string[];
	try {
		native = [...(original.render(width) ?? [])];
	} catch (error) {
		recordFailure(key, "render", error);
		// Never swallowed: the host's own failure path decides what a throwing part means.
		throw error;
	}

	// What the host's own frame is, remembered BEFORE the contribution resolves: whether this part is
	// painted is part of the answer to "where does a block anchored on it go".
	recordNativeRows(parts, key, native.length);

	if (native.length === 0) {
		// The host painted no frame (rail inactive, compact work row, another surface owns it). A frame
		// of ours here would appear exactly where the host suppressed its own, so no contributor is
		// asked to build rows; they stay reachable for an event, which is what `contributors` is for.
		remember(memo, width, { nativeLength: 0, frame: emptyFrame(contributorsInOrder()) });
		return native;
	}

	const frame = contributionFrame(key, width, paintedParts(parts), native.length);
	remember(memo, width, { nativeLength: native.length, frame });
	if (frame.before.length === 0 && frame.after.length === 0) return native;
	return [...frame.before, ...native, ...frame.after];
}

/** Delegate to the host's `cardGroups`, then wrap our groups around the host's, offset by ours. */
function groupsThrough(
	parts: RailMap,
	key: RailPart,
	original: Rail,
	generation: number,
	memo: Map<number, RailMemoEntry>,
	width: number,
): RailGroupLayout | undefined {
	if (sidebarState().generation !== generation) return original.cardGroups?.(width);

	const remembered = memo.get(width);
	let nativeLength = remembered?.nativeLength;
	if (nativeLength === undefined) {
		// `cardGroups` without a preceding `render`. The host always renders first (it needs the rows
		// before it asks for their ranges), so this is a fallback: measure instead of dropping our
		// groups silently, and let a throw surface exactly like it does through `render`.
		try {
			nativeLength = [...(original.render(width) ?? [])].length;
		} catch (error) {
			recordFailure(key, "render", error);
			throw error;
		}
	}
	const frame =
		remembered !== undefined ? remembered.frame : contributionFrame(key, width, paintedParts(parts), nativeLength);
	if (remembered === undefined) remember(memo, width, { nativeLength, frame });

	let base: RailGroupLayout | undefined;
	try {
		base = original.cardGroups?.(width);
	} catch (error) {
		recordFailure(key, "cardGroups", error);
		throw error;
	}
	// Same default the layout applies: without `cardGroups` a part is one section headed by its first
	// row, and that one section must cover the rows we wrap around it too.
	const hostLayout: RailGroupLayout = base ?? { groups: [{ start: 0, end: nativeLength }] };

	if (nativeLength === 0 || (frame.before.length === 0 && frame.after.length === 0)) {
		// Nothing of ours: the host's own layout object, untouched.
		return hostLayout;
	}

	return {
		groups: [
			...frame.blocks.filter((block) => block.side === "before").flatMap((block) => block.groups),
			...hostLayout.groups.map((group) => ({
				start: group.start + frame.beforeLength,
				end: group.end + frame.beforeLength,
			})),
			...frame.blocks.filter((block) => block.side === "after").flatMap((block) => block.groups),
		],
		// The host's loose rows (key hints) are indices into the HOST's frame, so they move with it.
		...(hostLayout.loose === undefined
			? {}
			: { loose: hostLayout.loose.map((row) => row + frame.beforeLength) }),
	};
}

/**
 * Delegate mouse dispatch to the host's own handler, and answer the rows we drew.
 *
 * A move or click over our own rows goes to the contributor FIRST. The host's part handler is
 * reachable proof of why: the real `footer` part's `handleMouse` is the `NativePointerRegion` around
 * the status card (`extensions/gentle-shell.ts:2853,2888`), whose `onHover` (`:2854-2864`) claims or
 * clears the shared hover and answers EVERY move with `{ handled: true }` — the layout hands the part
 * every inflated row of its frame, and the part answers all of them. Asking the host first would
 * therefore mean our rows never see a move. Our rows are exactly `[start, end)` of a contributed
 * block, which the host's own targets never cover (they live inside the host's own lines), so asking
 * the contributor first for those rows cannot take the pointer from a host card.
 *
 * Every other event keeps the host first: its targets win wherever it has one, and it DECLINES an event
 * on a row it does not own (`onClick`, `:2869-2879`, answers nothing without a target row), which is
 * how a contributed row's click reaches us. When the contributor declines a row it drew, the host still
 * runs, so its own hover is cleared exactly as it would be for any row it does not own.
 *
 * The event's `y` counts the PART's rows. Since a part can carry our rows ABOVE the host's as well as
 * below, the event is TRANSLATED for the host: `y` minus our before-block, so a host row still reaches
 * the host's handler with the host's own coordinate. An event over one of our own rows is offered to
 * the host one past its last row, where an appended row sits, so the host never claims one of our rows.
 */
function mouseThrough(
	key: RailPart,
	original: Rail,
	generation: number,
	memo: Map<number, RailMemoEntry>,
	event: unknown,
): RailMouseResult | undefined {
	const hostHandler = original.handleMouse;
	if (sidebarState().generation !== generation) {
		return typeof hostHandler === "function" ? hostHandler.call(original, event) : undefined;
	}

	const frame = frameFor(memo, event);
	const width = widthOf(event);
	const y = yOf(event);
	const own = frame === undefined ? undefined : blockAt(frame.frame, y);

	let consulted: string | undefined;
	if (own !== undefined && frame !== undefined) {
		consulted = own.owner;
		const answer = contributorMouse(key, own.contributor, event, ownerPosition(key, frame, own.owner, width));
		if (answer !== undefined) return answer;
	}

	if (typeof hostHandler === "function") {
		const hostY = frame === undefined ? undefined : hostYFor(event, frame);
		const hostEvent = hostY === undefined || !isRecord(event) ? event : { ...event, y: hostY };
		let result: RailMouseResult | undefined;
		try {
			result = hostHandler.call(original, hostEvent);
		} catch (error) {
			recordFailure(key, "handleMouse", error);
			throw error;
		}
		// The host's targets win whenever it handled the event: we add targets, never override.
		if (result !== undefined) return result;
	}

	if (consulted !== undefined) return undefined; // that contributor was already offered the event
	// Offered once each: a second call would run a plugin's handler twice for one event. Without a
	// frame there are no ranges to hand over, and a contributor that checks the position declines —
	// which is exactly what a contributor that contributed nothing this frame sees.
	const candidates = frame === undefined ? contributorsInOrder() : frame.frame.contributors;
	for (const entry of candidates) {
		const answer = contributorMouse(
			key,
			entry.contributor,
			event,
			frame === undefined ? undefined : ownerPosition(key, frame, entry.owner, width),
		);
		if (answer !== undefined) return answer;
	}
	return undefined;
}

/** Ask one contributor, recording a throw instead of letting it reach the host's dispatch. */
function contributorMouse(
	key: string,
	contributor: RailContributor,
	event: unknown,
	position: RailContributionPosition | undefined,
): RailMouseResult | undefined {
	if (contributor.handleMouse === undefined) return undefined;
	try {
		return contributor.handleMouse(event, position);
	} catch (error) {
		recordFailure(key, "handleMouse", error);
		return undefined; // a broken target must not break the host's dispatch
	}
}

/** The frame this event was mapped into, if the render that preceded it recorded one at that width. */
function frameFor(
	memo: Map<number, RailMemoEntry>,
	event: unknown,
): { frame: ContributedFrame; nativeLength: number } | undefined {
	if (!isRecord(event)) return undefined;
	const width = event.width;
	if (typeof width !== "number") return undefined;
	const entry = memo.get(width);
	return entry === undefined ? undefined : { frame: entry.frame, nativeLength: entry.nativeLength };
}

function yOf(event: unknown): number | undefined {
	if (!isRecord(event)) return undefined;
	const y = event.y;
	return typeof y === "number" && Number.isFinite(y) ? y : undefined;
}

/** The width an event was mapped at, when the host's dispatch carries it (`:256-262`). */
function widthOf(event: unknown): number | undefined {
	if (!isRecord(event)) return undefined;
	const width = event.width;
	return typeof width === "number" ? width : undefined;
}

/** The contributed block the event's `y` landed on, if any. */
function blockAt(frame: ContributedFrame, y: number | undefined): OwnerBlock | undefined {
	if (y === undefined) return undefined;
	return frame.blocks.find((block) => y >= block.start && y < block.end);
}

/**
 * One owner's view of the frame: its own blocks as ranges, and the host's rows where they really are.
 * A contributor never sees another owner's rows, so it cannot claim them.
 */
function ownerPosition(
	key: RailPart,
	frame: { frame: ContributedFrame; nativeLength: number },
	owner: string,
	width?: number,
): RailContributionPosition {
	const own = (side: "before" | "after"): RailRowRange | undefined => {
		const block = frame.frame.blocks.find((entry) => entry.side === side && entry.owner === owner);
		return block === undefined ? undefined : { start: block.start, end: block.end };
	};
	const before = own("before");
	const after = own("after");
	return {
		part: key,
		...(width === undefined ? {} : { width }),
		native: {
			start: frame.frame.beforeLength,
			end: frame.frame.beforeLength + frame.nativeLength,
		},
		...(before === undefined ? {} : { before }),
		...(after === undefined ? {} : { after }),
	};
}

/**
 * The same event's `y` in the HOST's own coordinates: its frame starts after our before-block, and a
 * row it did not draw is reported one past its last row, where an appended row sits. `undefined` when
 * there is nothing to translate.
 */
function hostYFor(event: unknown, frame: { frame: ContributedFrame; nativeLength: number }): number | undefined {
	const y = yOf(event);
	if (y === undefined) return undefined;
	const region = blockAt(frame.frame, y);
	return region?.side === "before" ? frame.nativeLength : y - frame.frame.beforeLength;
}

/**
 * The part's digest: the host's own value when nothing contributes a signature, otherwise it with every
 * contributor's signature appended. Each signature receives the same context the render did, so a
 * placement change moves it and the host re-frames the part.
 */
function digestValue(
	key: RailPart,
	original: Rail,
	generation: number,
	painted: readonly RailPart[],
): string | undefined {
	const hostDigest = original.digest;
	const raw = typeof hostDigest === "function" ? hostDigest.call(original) : undefined;
	// A foreign rail can return anything; only a string is a digest the layout can compare.
	const hostValue = typeof raw === "string" ? raw : undefined;
	if (sidebarState().generation !== generation) return hostValue;

	const signatures: string[] = [];
	for (const entry of contributorsInOrder()) {
		if (entry.contributor.digest === undefined) continue;
		try {
			signatures.push(`${entry.owner}:${entry.contributor.digest({ part: key, painted })}`);
		} catch (error) {
			// A broken signature must not take the host's memo down with it: record it and stay on the
			// host's own digest, which degrades to invalidation-only, exactly as the layout does.
			recordFailure(key, "digest", error);
		}
	}
	if (signatures.length === 0) return hostValue;
	return `${hostValue ?? ""}|${signatures.join("|")}`;
}

/** Every contributor's blocks for one part, with absolute positions inside the part's frame. */
function contributionFrame(
	key: RailPart,
	width: number,
	painted: readonly RailPart[],
	nativeLength: number,
): ContributedFrame {
	const contributors = contributorsInOrder();
	const contributions = contributors.map((entry) => ({
		entry,
		contribution: contributionOf(key, entry.contributor, width, painted),
	}));

	const before: string[] = [];
	const after: string[] = [];
	const blocks: OwnerBlock[] = [];

	// Every owner's before-block first, so the host's own rows stay one contiguous run: that run is
	// what `hostLayout.groups` describes and what the host's own mouse handler counts.
	for (const { entry, contribution } of contributions) {
		if (contribution?.before === undefined) continue;
		blocks.push(blockOf(entry, "before", contribution.before, before.length));
		before.push(...contribution.before.lines);
	}

	const afterBase = before.length + nativeLength;
	for (const { entry, contribution } of contributions) {
		if (contribution?.after === undefined) continue;
		blocks.push(blockOf(entry, "after", contribution.after, afterBase + after.length));
		after.push(...contribution.after.lines);
	}

	return { before, after, beforeLength: before.length, blocks, contributors };
}

/**
 * One contributor's contribution to one part, with a throw recorded and reduced to "no contribution":
 * a broken renderer loses its own rows and nothing else.
 */
function contributionOf(
	key: RailPart,
	contributor: RailContributor,
	width: number,
	painted: readonly RailPart[],
): RailPartContribution | undefined {
	let contribution: RailPartContribution | undefined;
	try {
		contribution = contributor.render(width, { part: key, painted });
	} catch (error) {
		recordFailure(key, "contribute", error);
		return undefined;
	}
	if (contribution === undefined) return undefined;
	if ((contribution.before?.lines.length ?? 0) === 0 && (contribution.after?.lines.length ?? 0) === 0) {
		return undefined;
	}
	return contribution;
}

/** One owner's block, with its card groups moved into the part's own coordinates. */
function blockOf(
	entry: { owner: string; contributor: RailContributor },
	side: "before" | "after",
	contribution: RailContribution,
	start: number,
): OwnerBlock {
	return {
		owner: entry.owner,
		contributor: entry.contributor,
		side,
		start,
		end: start + contribution.lines.length,
		groups: contribution.groups.map((group) => ({
			start: group.start + start,
			end: group.end + start,
		})),
	};
}

/** A frame with nothing of ours in it, for a part the host painted nothing for. */
function emptyFrame(contributors: Array<{ owner: string; contributor: RailContributor }>): ContributedFrame {
	return { before: [], after: [], beforeLength: 0, blocks: [], contributors };
}

function remember(memo: Map<number, RailMemoEntry>, width: number, entry: RailMemoEntry): void {
	if (memo.size > 32) memo.clear();
	memo.set(width, entry);
}

function recordFailure(key: string, phase: SidebarFailurePhase, error: unknown): void {
	const state = sidebarState();
	state.lastFailures.push({ key, phase, message: errorMessage(error) });
	if (state.lastFailures.length > 32) state.lastFailures.splice(0, state.lastFailures.length - 32);
}

function defineHidden<T extends object>(target: T, key: PropertyKey, value: unknown): void {
	Object.defineProperty(target, key, {
		value,
		enumerable: false,
		configurable: true,
		writable: true,
	});
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
