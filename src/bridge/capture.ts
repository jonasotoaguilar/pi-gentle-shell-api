// The capture backend: the one moment the host's customize rows are reachable.
//
// Gentle Shell's `ctx.ui.custom` factory returns a plain adapter, not the view, so the rows array is
// unreachable by duck-typing. The only reachable moment is the view constructor's `options.rows.map(…)`,
// which runs synchronously inside the factory call. So: swap `Array.prototype.map` for the duration of
// the outermost factory call, record every row-like array it is invoked on BY REFERENCE, restore the
// original in `finally`, then write the providers' rows into that captured array and invalidate the
// adapter.
//
// Host coupling, re-verified against the Gentle Shell checkout for this package:
// - `extensions/gentle-shell.ts:3775` hands the factory to `ctx.ui.custom(factory, options)` and
//   `:3781` constructs the view from the `rows` array the factory closed over;
// - `lib/visual-customize-view.ts:387` derives the page list with ONE synchronous
//   `options.rows.map(row => row.category ?? "Settings")` inside the factory — the shape this backend
//   proves before it touches an array;
// - `lib/visual-customize-view.ts:391-393` filters `options.rows` live, which is why a row that joins
//   an EXISTING page appears after a late push and a row that opens a NEW page must be in the array
//   before that `map` reads it;
// - `lib/visual-customize-view.ts:123` makes `action` required on every row the view renders, so every
//   row this backend contributes carries one.
// If any of those moves, this backend's proof stops matching the host and the shapes below must be
// re-derived from the new source, not guessed at.
//
// ## What the v2 contract owns, and what this backend owns
//
// The contract owns identity `(owner, id)` and the ORDER of a page's blocks: `buildRows(page, ctx)` in
// `../contract/rows.ts` calls each provider once, validates its rows, coalesces settings, orders the
// blocks and reports every placement it refused. This backend never re-sorts those rows and never
// re-resolves a placement. Its own job is the merge the contract cannot do: a page the host builds
// already has ROWS of its own, and only the array can say where the provider rows sit relative to
// them. So it splits one page's contract-ordered rows at the one boundary the contract cannot see:
//
// - blocks that hang off `start` go BEFORE the page's first host row;
// - every other block goes AFTER the page's last host row;
// - a block that opted into nothing (`placement` and `order` both absent) keeps the pre-feature tail
//   append, together with the blocks that follow it, exactly as the original shipped;
// - a page the host did not build (an owned or joined page) has no host rows, so its rows are appended
//   after the host's own pages, in the contract's page order (`resolvePages()`), never load order.
//
// ## Two moments, because the view fixes its page list in the constructor
//
// The early step is provisional and is reconciled at the end of the factory: it appends every row this
// build contributes, so a brand-new page is in the array before the host's `map` derives the page list.
// When the factory returns a component the late decision picks the array (one candidate, or the one
// array the proof named). If it is the same array the rows stay and are moved to their slots in one
// planned write; otherwise — another array, several candidates, a promise — the early rows and the
// marker are removed and the late path behaves exactly as it would have. If the factory throws, the
// same rollback runs in the `finally` that restores `Array.prototype.map`.
//
// Net guarantee: after any factory invocation, no array holds shell API rows except the one the late
// decision chose, and a menu whose planned write the host refuses keeps the rows it really has and
// says so in the landing record.
//
// ## Capture-selection rule (why a wrong target can never be silent)
//
// Each wrapped `custom` call owns one capture session and one candidate list, and the probe records a
// mapped array into the innermost active session only. A nested `custom` call gets its own session, so
// it can never steal the outer menu's capture, and its throw rolls back only its own array. If ONE
// session captured more than one row-like array the outcome is `uncaptured (ambiguous)` and nothing is
// injected — unless exactly ONE of them proved itself the menu's rows, which is evidence, not a guess.
//
// ## Arming is idempotent per target, and state is process-global
//
// The non-enumerable marker holds the exact wrapper function it installed and is read as an OWN
// property, so a rebind that installs a new `custom` always rearms instead of reporting a stale
// `already-armed`, while a double load resolves to `already-armed`. The state lives on `globalThis`
// behind `Symbol.for` keys, never on module scope: a second evaluated copy of this package (every
// plugin inlines its own) meets the first one on that slot, so it cannot arm a target twice and cannot
// lose what the first copy recorded.
//
// ## What is wired here, and what belongs to another unit
//
// The host's own `Sections` rows are patched in place (`./sections-preview.ts`) so their preview lists the
// shell API's sections too, and a rollback takes that patch back with everything else.
//
// The host's own `Card style` line is extended in place by this build path, through the unit that owns the
// style line (`card-style-rows`, `card-style-line`): `extendCardStyleLineReversibly` splices one row per
// registered style into that line BEFORE the providers are read — so the values are the host's own rows
// for this build and no provider is asked to place them — and hands back the exact undo. The rollback
// takes the splice back with everything else, which is why a factory that throws leaves the host's array
// with the same length, the same order and the same row objects it built. A build that cannot splice
// (no host line, an array that refuses the edit) reports `separate` and contributes the bridge's own
// `API card style` line instead; nothing here throws into the host's menu.

import { resolvePages } from "../contract/pages.ts";
import { compareCodeUnits } from "../contract/order.ts";
import { buildRows } from "../contract/rows.ts";
import type {
	BuiltButtonRow,
	BuiltValue,
	RowBuild,
	RowContext,
	RowPlacement,
	RowProviderFailure,
	RefusedEntry,
} from "../contract/types.ts";
import {
	recordObservedHostCategories,
	recordRowPlacementLandings,
	snapshotProviders,
	type BridgeRowProvider,
	type RowPlacementLandingRecord,
} from "./bus.ts";
import { extendCardStyleLineReversibly, type CardStyleLineExtension } from "./card-style-rows.ts";
import { getConfigHome } from "./config.ts";
import type { HostCustomizeRow } from "./host-types.ts";
import { recordNotice } from "./notices.ts";
import { clearRowNameRejections, rejectReservedCategory, rejectRowName } from "./row-names.ts";
import { patchSharedSections, resetSharedSectionsPreviewForTests, undoSharedSections, type SharedSectionsPatch } from "./sections-preview.ts";

/** Marks a UI target this module wrapped; the value is the wrapper function it installed. */
const CAPTURE_WRAPPED = Symbol.for("gentle-pi.shell-api/v2/bridge/capture/wrapped");
/** Marks a captured rows array that already received an injection. */
const CAPTURE_INJECTED = Symbol.for("gentle-pi.shell-api/v2/bridge/capture/injected");
/** Process-global arming/diagnostics slot. */
const CAPTURE_STATE = Symbol.for("gentle-pi.shell-api/v2/bridge/capture/state");

/**
 * Minimum length for a mapped array to count as the host's rows array.
 *
 * There is no type or name to key on, so the shape test is structural: an array of at least three
 * objects that each expose a callable `action` — the field the host's own renderer requires
 * (`lib/visual-customize-view.ts:123`). Three keeps incidental one- and two-element arrays of objects
 * out of the capture. The cost is explicit: a host menu with fewer than three rows is below the
 * threshold and would not be captured.
 */
const MIN_ROW_ARRAY_LENGTH = 3;

/**
 * The host's own page for a row that names none, read from the view's page derivation
 * (`row.category ?? "Settings"`, `lib/visual-customize-view.ts:387`). The proof compares against it, so
 * a host that renames the default falls back to the late path instead of qualifying on a guess.
 */
const HOST_DEFAULT_CATEGORY = "Settings";

/**
 * The page name no host row can name, used by the proof's second synthetic row. A mapper that ignores
 * its argument cannot return this for one row and `"Settings"` for another, and a mapper that echoes
 * `row.category` cannot return `"Settings"` for the row that has none.
 */
const SENTINEL_CATEGORY = "shell-api probe sentinel";

/** The prefix every notice from this package carries. */
const NOTICE_PREFIX = "pi-gentle-shell-api: ";

/**
 * The two rows the host never had. They are the whole difference between "this callback derives pages"
 * and "this callback happens to fit these rows": an incidental array mapped with
 * `row => row.category` fits the host's rows perfectly and returns `undefined` for the first one.
 */
const SYNTHETIC_PROOF_ROWS: readonly HostCustomizeRow[] = [
	// The mapper only reads `category`; the preview keeps each row a valid row without adding a third
	// difference to the two these rows exist to prove.
	{
		label: "Shell API probe without a category",
		action: () => {},
		preview: () => ({ title: "Shell API probe", sample: "no category" }),
	},
	{
		category: SENTINEL_CATEGORY,
		label: "Shell API probe with a sentinel category",
		action: () => {},
		preview: () => ({ title: "Shell API probe", sample: "sentinel category" }),
	},
];

/** A provider that threw while its rows were built; its rows were dropped. The contract's own record. */
export type CaptureFailure = RowProviderFailure;

/** Outcome of the most recent menu build the backend observed. */
export interface CaptureOutcome {
	kind: "injected" | "uncaptured" | "already-injected";
	/** How many rows this backend pushed into the captured array. */
	injectedRows: number;
	/** Only for `uncaptured`: why nothing was injected. */
	reason?: "async-factory" | "no-capture" | "ambiguous" | "factory-threw";
}

/** What the `status` diagnostics read from the capture backend. */
export interface CaptureDiagnostics {
	/** Number of UI targets currently wrapped in this process. */
	armedTargets: number;
	/** Nesting depth of in-flight `custom` calls; 0 when idle. */
	nestingDepth: number;
	lastOutcome?: CaptureOutcome;
	/** Failures recorded during the most recent menu build. */
	lastFailures: CaptureFailure[];
}

/** Result of one arming attempt, so diagnostics can report why nothing was armed. */
export interface InstallCaptureResult {
	armed: boolean;
	/** Where the wrapper landed: the instance's own `custom`, the prototype's, or nowhere. */
	target: "instance" | "prototype" | "none";
	outcome: "armed" | "already-armed" | "no-custom";
}

/**
 * What the host's `custom` hands back: the plain adapter component Gentle Shell returns
 * (`extensions/gentle-shell.ts:3786-3791`), possibly wrapped in a promise. Opaque by design — the shell
 * API only ever calls `invalidate()`, and only on the sync shape.
 */
export interface HostComponent {
	invalidate?: () => void;
	[key: string]: unknown;
}

export type HostCustomResult = HostComponent | PromiseLike<HostComponent>;

type HostCustom = (this: unknown, factory: unknown, ...rest: unknown[]) => HostCustomResult;
type HostFactory = (ui: unknown, theme: unknown, ...rest: unknown[]) => HostCustomResult;
/** `Array.prototype.map` with the argument types widened, for the temporary patch only. */
type LooseMap = (this: unknown, callback: unknown, thisArg?: unknown) => unknown[];

/**
 * The callback a `map` call passed, typed the way `Array.prototype.map` calls it — the shape the proof
 * runs it with, so a mapper sees exactly what it would have seen.
 */
type CategoryMapper = (this: unknown, row: HostCustomizeRow, index: number, rows: readonly HostCustomizeRow[]) => unknown;

type MutableTarget = Record<PropertyKey, unknown> & { custom?: unknown };

type CaptureWrapper = (this: unknown, ...args: unknown[]) => HostCustomResult;

/** Which side of the host's own rows a block lands on. */
type BlockSide = "start" | "end" | "tail";

/** One page this build contributes to: its category, and the rows on each side of the host's own. */
interface PlannedPage {
	/** The page as the host filters it: a host page's name, or the resolved title of an owned page. */
	readonly category: string;
	readonly start: readonly HostCustomizeRow[];
	readonly end: readonly HostCustomizeRow[];
	readonly tail: readonly HostCustomizeRow[];
	readonly landings: readonly PendingLanding[];
	/** The host page this owned page asked to follow, when its `categoryPlacement` named one. */
	readonly hostAnchor?: string;
}

/** One block's landing, before the array decides whether the planned write can be made. */
interface PendingLanding {
	readonly owner: string;
	readonly providerId: string;
	readonly page: string;
	readonly requested: string;
	readonly landed: string;
	readonly reason?: string;
}

/** Everything one build contributed, before it is written into the host's array. */
interface MenuBuild {
	readonly pages: readonly PlannedPage[];
	readonly hostCategories: readonly string[];
	readonly failures: readonly RowProviderFailure[];
}

/** One write the host's page map must see: rows at an index of the host's own array. */
interface EarlyInsert {
	readonly index: number;
	readonly rows: readonly HostCustomizeRow[];
}

/** The rows one build contributes and the array that results from placing them. */
interface MenuPlan {
	/** Every row this build adds, in the order the early step appends them. */
	readonly rows: readonly HostCustomizeRow[];
	/** The complete array: the host's rows by identity, with each page's block at its slot. */
	readonly planned: readonly HostCustomizeRow[];
	/** The pages the host's own array showed before this build, in first-appearance order. */
	readonly hostCategories: readonly string[];
	/** What each block asked for and where it really lands. */
	readonly landings: readonly RowPlacementLandingRecord[];
	/**
	 * Rows that must exist in the host's array BEFORE it derives its page list, at the index they must
	 * occupy. Only a page anchored to a host page needs this: the host keeps the FIRST appearance of
	 * every category, so the page opens there only when its rows are already in that slot.
	 */
	readonly earlyInserts: readonly EarlyInsert[];
}

/** One wrapped `custom` call in flight, with the arrays its factory mapped. */
interface CaptureSession {
	candidates: HostCustomizeRow[][];
	/** The candidates that proved themselves the menu's rows at a `map` call. */
	proven: HostCustomizeRow[][];
	/**
	 * The theme this factory invocation received, so the rows can be built BEFORE the factory returns —
	 * the early path runs inside the view constructor's own `map` call.
	 */
	theme: unknown;
	/** True while this session is building/injecting rows, so its own maps are not re-captured. */
	injecting: boolean;
	/** True while a `map` call is being proved, so a mapper that maps again cannot recurse. */
	proving: boolean;
	/** What the early path appended and where it belongs, so the late decision can keep or undo it. */
	early?: EarlyInjection;
}

/** One provisional injection: what landed, where, and how to take it back out. */
interface EarlyInjection {
	readonly array: HostCustomizeRow[];
	/** The array exactly as it was before this build wrote to it, by identity. */
	readonly original: readonly HostCustomizeRow[];
	/** Every row this build added, by identity, in the plan's row order. */
	readonly rows: readonly HostCustomizeRow[];
	/** The rows actually appended at the tail; an inserted row is not one of them. */
	readonly tailRows: readonly HostCustomizeRow[];
	/** The rows written before the host's page map, at the index they were written. */
	readonly inserts: readonly EarlyInsert[];
	/** The array exactly as this build left it, so a later edit by the host is detectable. */
	readonly shape: readonly HostCustomizeRow[];
	/** The plan: where the blocks go once the host's page map has finished. */
	readonly plan: MenuPlan;
	/** The in-place `Sections` preview patch, when one happened, for the same rollback. */
	readonly sectionPreview?: SharedSectionsPatch;
	/** The in-place `Card style` splice, when one happened, for the same rollback. */
	readonly cardStyle?: CardStyleLineExtension;
	/** What the build recorded while failing, reported if the injection survives. */
	readonly failures: readonly RowProviderFailure[];
}

interface CaptureState {
	armedTargets: number;
	nestingDepth: number;
	/** Bumped by `disableCaptureBackend()`; a wrapper from an older generation is a pass-through. */
	generation: number;
	/** Innermost last: a mapped array is recorded into the top session only. */
	sessions: CaptureSession[];
	/** The `Array.prototype.map` in force before the probe was installed, while it is installed. */
	savedMap?: typeof Array.prototype.map;
	lastOutcome?: CaptureOutcome;
	lastFailures: CaptureFailure[];
	/** One record per wrapped target, so a backend transition can restore the host's own method. */
	wrappers: Array<{ target: MutableTarget; original: unknown; wrapper: CaptureWrapper }>;
	/** The `ctx.ui` this backend armed on, so a row's action can reach `notify` later. */
	ui?: unknown;
}

function captureHost(): Record<symbol, CaptureState | undefined> {
	return globalThis as unknown as Record<symbol, CaptureState | undefined>;
}

/**
 * The one state, created on demand. A value already on the slot is adopted when it has the shape this
 * module writes, so a second evaluated copy writes into the state the first one created; a foreign
 * value under our own versioned symbol is replaced rather than trusted.
 */
function captureState(): CaptureState {
	const host = captureHost();
	const existing = host[CAPTURE_STATE];
	if (existing !== undefined && typeof existing.armedTargets === "number") return existing;
	const created: CaptureState = {
		armedTargets: 0,
		nestingDepth: 0,
		generation: 0,
		sessions: [],
		lastFailures: [],
		wrappers: [],
	};
	host[CAPTURE_STATE] = created;
	return created;
}

/** Diagnostics snapshot for the status line and for this backend's own tests. */
export function getCaptureDiagnostics(): CaptureDiagnostics {
	const state = captureState();
	return {
		armedTargets: state.armedTargets,
		nestingDepth: state.nestingDepth,
		...(state.lastOutcome === undefined ? {} : { lastOutcome: state.lastOutcome }),
		lastFailures: [...state.lastFailures],
	};
}

/**
 * Test-only seam: forget arming counts, the last outcome and the last failures. Markers live on host
 * objects and arrays and are not cleared; `disableCaptureBackend()` is the seam that unwraps.
 */
export function resetCaptureStateForTests(): void {
	const state = captureState();
	state.armedTargets = 0;
	state.nestingDepth = 0;
	// Bump so wrappers left in foreign closures from an earlier test become pass-throughs.
	state.generation += 1;
	state.sessions = [];
	state.savedMap = undefined;
	state.lastOutcome = undefined;
	state.lastFailures = [];
	state.wrappers = [];
	state.ui = undefined;
	// The shared `Sections` preview keeps the last patch, which is how a shell API row finds the host's
	// base list; a new test starts with no patched array to borrow from.
	resetSharedSectionsPreviewForTests();
}

/** The probe records into the innermost session and forwards to the saved original. */
const probe = function (this: unknown, callback: unknown, thisArg?: unknown): unknown[] {
	const state = captureState();
	const session = state.sessions[state.sessions.length - 1];
	if (session !== undefined) {
		try {
			if (isRowLikeArray(this)) {
				if (!session.candidates.includes(this)) session.candidates.push(this);
				// A brand-new page only exists if its rows are already in the array when the host's own
				// `map` reads it, so the proof and the append happen BEFORE the call is forwarded. The
				// proof is evaluated on EVERY call, and the append is provisional until the factory ends.
				observeRowMap(session, this, callback, thisArg);
			}
		} catch {
			// Never break the host's own `map` call.
		}
	}

	const original = state.savedMap;
	// Unreachable while the probe is installed (installing saves the original first); returning an empty
	// array keeps the host's call from throwing if a foreign swap cleared the saved value.
	if (original === undefined) return [];
	// SAFETY: `original` is the real `Array.prototype.map` captured in `installProbe()`; `LooseMap` only
	// widens the parameter types so this forwards whatever the host's own call passed.
	return (original as unknown as LooseMap).call(this, callback, thisArg);
};

function installProbe(): void {
	const state = captureState();
	if (state.savedMap !== undefined) return;
	state.savedMap = Array.prototype.map;
	// SAFETY: `probe` forwards the exact (callback, thisArg) pair to the saved original and only observes
	// `this`, so it is a behavioural drop-in for the duration of one outermost call; the original is
	// restored by `removeProbe()` in the wrapper's `finally`.
	Array.prototype.map = probe as unknown as typeof Array.prototype.map;
}

function removeProbe(): void {
	const state = captureState();
	const saved = state.savedMap;
	if (saved === undefined) return;
	Array.prototype.map = saved;
	state.savedMap = undefined;
}

/**
 * Arm the capture backend on a `ctx.ui`-shaped object. Idempotent per target and per function: the marker
 * is an own property holding the exact wrapper installed, so a rebind that gives the instance a new
 * `custom` always rearms instead of reporting a stale `already-armed`.
 *
 * Both shapes Pi can use are covered. When the instance owns `custom`, that own property is wrapped.
 * Otherwise the prototype method that provides `custom` is wrapped once for every instance that
 * inherits it.
 */
export function installCaptureBackend(ui: unknown): InstallCaptureResult {
	if (ui === null || typeof ui !== "object") {
		return { armed: false, target: "none", outcome: "no-custom" };
	}
	const instance = ui as MutableTarget;
	// Every row action runs long after this call, so the ui is kept where the reload reminder can reach
	// the host's own `notify` (a host that has none stays silent, see `notifyReload`).
	captureState().ui = ui;

	if (Object.prototype.hasOwnProperty.call(instance, "custom")) {
		return wrapCustom(instance, "instance");
	}

	const proto: unknown = Object.getPrototypeOf(instance);
	const protoCustom = proto !== null && typeof proto === "object" ? (proto as MutableTarget).custom : undefined;
	if (typeof protoCustom === "function") {
		return wrapCustom(proto as MutableTarget, "prototype");
	}

	return { armed: false, target: "none", outcome: "no-custom" };
}

function wrapCustom(target: MutableTarget, shape: "instance" | "prototype"): InstallCaptureResult {
	const current = target.custom;
	if (typeof current !== "function") {
		return { armed: false, target: "none", outcome: "no-custom" };
	}

	// Own-property check plus function identity: an inherited marker describes the prototype's function,
	// not this instance's, so it must never certify this target. A second evaluated copy of this package
	// finds the FIRST copy's wrapper here, which is what makes a double load resolve to `already-armed`.
	if (Object.hasOwn(target, CAPTURE_WRAPPED) && target[CAPTURE_WRAPPED] === current) {
		return { armed: false, target: shape, outcome: "already-armed" };
	}

	const callHost = current as HostCustom;
	const generation = captureState().generation;
	const wrapper = function (this: unknown, ...args: unknown[]): HostCustomResult {
		const state = captureState();
		const factory = args[0];
		const rest = args.slice(1);
		// A wrapper retained by foreign code after a disable must never capture or inject again; it
		// behaves exactly like the host's own method.
		if (state.generation !== generation || typeof factory !== "function") {
			return callHost.apply(this, args as [unknown, ...unknown[]]);
		}
		return callHost.apply(this, [createCaptureFactory(factory as HostFactory), ...rest]);
	};

	target.custom = wrapper;
	Object.defineProperty(target, CAPTURE_WRAPPED, {
		value: wrapper,
		enumerable: false,
		configurable: true,
	});
	const state = captureState();
	const previous = state.wrappers.findIndex((record) => record.target === target);
	if (previous === -1) state.armedTargets += 1;
	else state.wrappers.splice(previous, 1);
	state.wrappers.push({ target, original: current, wrapper });
	return { armed: true, target: shape, outcome: "armed" };
}

/**
 * Disable every capture wrapper, restoring the host's own `custom` on the exact targets that were
 * wrapped. Used when a different backend becomes active, so one menu cannot receive two copies of the
 * shell API's rows.
 */
export function disableCaptureBackend(): number {
	const state = captureState();
	let restored = 0;
	for (const record of state.wrappers.splice(0)) {
		try {
			if (record.target.custom === record.wrapper) record.target.custom = record.original;
			if (Object.hasOwn(record.target, CAPTURE_WRAPPED)) delete record.target[CAPTURE_WRAPPED];
			restored += 1;
		} catch {
			// A host object that refuses the assignment keeps its wrapper; the backend is still off.
		}
	}
	state.armedTargets = 0;
	state.generation += 1;
	return restored;
}

/** Wrap exactly one factory invocation, attributing every mapped array to its own session. */
function createCaptureFactory(factory: HostFactory): HostFactory {
	return (ui, theme, ...rest) => {
		const state = captureState();
		const outermost = state.sessions.length === 0;
		const session: CaptureSession = {
			candidates: [],
			proven: [],
			theme,
			injecting: false,
			proving: false,
		};
		state.sessions.push(session);
		state.nestingDepth = state.sessions.length;
		// The probe wraps the FACTORY INVOCATION, so a host that calls the factory in a later microtask
		// still runs under it. A factory that returns a promise is handled below.
		if (outermost) installProbe();

		let component: HostCustomResult;
		let failed = true;
		try {
			component = factory(ui, theme, ...rest);
			failed = false;
		} catch (error) {
			// Nothing was injected into this session: say so rather than leaving the previous outcome.
			state.lastOutcome = { kind: "uncaptured", injectedRows: 0, reason: "factory-threw" };
			throw error;
		} finally {
			// A throw leaves no trace: the early rows and the marker come out of the array in the SAME
			// `finally` that restores `Array.prototype.map`. Only this session's own array is touched, so
			// an inner factory's rollback can never reach the outer session's rows.
			// The stack and the patched `map` are restored FIRST and unconditionally, so nothing the
			// rollback does can leave either installed. `rollbackEarly` never throws.
			state.sessions.pop();
			state.nestingDepth = state.sessions.length;
			if (outermost) removeProbe();
			if (failed) {
				rollbackEarly(session);
				state.lastFailures = [];
			}
		}
		resolveSession(session, component);
		return component;
	};
}

/**
 * Decide what this session's candidates mean and inject once. Never injects into an array it did not
 * capture, and never reports `injected` for a menu that received nothing.
 *
 * This is also where the provisional early injection is reconciled: the early step is a guess, this
 * function is the decision, so it either keeps the guess (same array, sync factory) or takes it back
 * before applying the late behaviour exactly.
 */
function resolveSession(session: CaptureSession, component: HostCustomResult): void {
	const state = captureState();

	// The host may resolve its factory asynchronously. This backend only observes the synchronous shape,
	// so the promise is returned untouched, the early rows are taken back (no late decision will ever run
	// for them) and the outcome is the previous one.
	if (isThenable(component)) {
		rollbackEarly(session);
		state.lastFailures = [];
		state.lastOutcome = { kind: "uncaptured", injectedRows: 0, reason: "async-factory" };
		return;
	}

	const picked = pickLateTarget(session);
	if (picked.kind === "none") {
		// No array can be named, or several can (the ambiguity rule). Either way the guess is undone
		// first, so the net guarantee holds whatever the report says.
		rollbackEarly(session);
		state.lastFailures = [];
		state.lastOutcome = { kind: "uncaptured", injectedRows: 0, reason: picked.reason };
		return;
	}
	const captured = picked.array;
	const early = session.early;

	// The early path put the rows in before the view read its page list, and the late decision agrees:
	// report that build and do not build a second time, so the providers run once.
	if (early !== undefined && early.array === captured) {
		recordObservedHostCategories(early.plan.hostCategories);
		const problem = placeEarlyBlocks(early);
		recordRowPlacementLandings(
			problem === undefined
				? early.plan.landings
				: landingsAfterSkippedMove(early.plan.landings, problem),
		);
		state.lastFailures = [...early.failures];
		state.lastOutcome = { kind: "injected", injectedRows: early.rows.length };
		invalidate(component);
		return;
	}

	// The guess did not survive the decision (another array, or several arrays proved themselves): remove
	// every trace of it before the late path runs.
	rollbackEarly(session);

	if (Object.hasOwn(captured, CAPTURE_INJECTED)) {
		state.lastOutcome = { kind: "already-injected", injectedRows: 0 };
		return;
	}

	// The host's own `Card style` line is extended BEFORE the providers are read: the rows this package's
	// styles contribute are the host's own rows for this build, so nothing is asked to place or re-sort
	// them, and the package's own `Card style` switch is withdrawn in the same breath (it never repeats
	// the host's line). `separate` is reported by the style unit when there is no line to extend.
	const cardStyle = extendCardStyleLineReversibly(captured);

	// Non-enumerable marker on the array: the same menu built twice injects once. An array that refuses
	// even this write (frozen, sealed) cannot receive a row either, so nothing else is written, the splice
	// is taken back, and the host's own menu keeps working.
	if (!markInjected(captured)) {
		cardStyle.restore();
		state.lastFailures = [];
		recordRowPlacementLandings([]);
		state.lastOutcome = { kind: "injected", injectedRows: 0 };
		invalidate(component);
		return;
	}

	// The host's own `Sections` rows now preview the shell API's sections too. Patched before the rows are
	// built, so a shell API toggle row's preview reads the same patched list the host paints.
	patchSharedSections(captured);

	const build = planMenu(captured, { theme: session.theme, configHome: getConfigHome() });
	state.lastFailures = [...build.failures];
	const plan = planPlacement(captured, build);
	recordObservedHostCategories(plan.hostCategories);
	if (plan.rows.length === 0) {
		// Nothing to contribute: the host's own rows are not touched at all, and no landing is reported
		// for a block that never existed.
		recordRowPlacementLandings([]);
		state.lastOutcome = { kind: "injected", injectedRows: 0 };
		invalidate(component);
		return;
	}
	for (const row of plan.rows) captured.push(row);
	const problem = applyRowPlacementPlan(captured, plan.planned);
	recordRowPlacementLandings(problem === undefined ? plan.landings : landingsAfterSkippedMove(plan.landings, problem));
	state.lastOutcome = { kind: "injected", injectedRows: plan.rows.length };

	invalidate(component);
}

/** What the late decision chose: one array, or nothing with the reason to report. */
type LatePick = { kind: "pick"; array: HostCustomizeRow[] } | { kind: "none"; reason: "no-capture" | "ambiguous" };

/**
 * The late decision: which array this factory's rows belong in, if any.
 *
 * The rule is the previous one — one row-like candidate is the menu, none means nothing was captured,
 * several are ambiguous — with one refinement: when exactly ONE candidate proved itself the menu's rows
 * at a `map` call, that array is the menu by evidence, so a merely row-LIKE array mapped beside it does
 * not make the target ambiguous. Two proven arrays are ambiguous, and so are two unproven ones: this
 * backend never guesses between two arrays that both look like a menu.
 */
function pickLateTarget(session: CaptureSession): LatePick {
	if (session.proven.length === 1) {
		const proven = session.proven[0];
		if (proven !== undefined) return { kind: "pick", array: proven };
	}
	if (session.proven.length > 1) return { kind: "none", reason: "ambiguous" };
	if (session.candidates.length === 0) return { kind: "none", reason: "no-capture" };
	if (session.candidates.length > 1) return { kind: "none", reason: "ambiguous" };
	const only = session.candidates[0];
	if (only === undefined) return { kind: "none", reason: "no-capture" };
	return { kind: "pick", array: only };
}

/**
 * Move the provisional rows to the slots the plan names, once the host's page map has finished. Only the
 * exact `original + added` shape is moved: if the host changed its array in the meantime, the rows stay
 * where the append put them rather than losing a host row.
 */
function placeEarlyBlocks(early: EarlyInjection): string | undefined {
	const { array } = early;
	if (array.length !== early.original.length + early.rows.length) return "the host array changed before the planned move";
	// With an insert the host's own rows are no longer a prefix, so the whole shape is compared; without
	// one the original rows still are, and that is the stricter check the tail-only path always used.
	const expected = early.inserts.length === 0 ? early.original : early.shape;
	for (let index = 0; index < expected.length; index += 1) {
		if (array[index] !== expected[index]) return "the host array changed before the planned move";
	}
	for (const row of early.rows) {
		if (!array.includes(row)) return "the host array changed before the planned move";
	}
	return applyRowPlacementPlan(array, early.plan.planned);
}

/** Describe an error without reading any property off it (a hostile getter can throw). */
function describeRollbackError(error: unknown): string {
	try {
		if (error === null) return "null";
		if (error === undefined) return "undefined";
		if (typeof error === "string") return "a string";
		if (typeof error === "number") return "a number";
		if (typeof error === "boolean") return "a boolean";
		if (typeof error === "object") return "an object";
		return `a ${typeof error}`;
	} catch {
		return "an unreadable value";
	}
}

/** One truthful rollback count: appended, already removed by the host, removed here, left. */
function removalReport(appended: number, hostRemoved: number, shellApiRemoved: number, unremovable: number, detail?: string): string {
	const rows = appended === 1 ? "row" : "rows";
	const counts =
		`appended ${appended} ${rows}; ${hostRemoved} already removed by the host; ` +
		`${shellApiRemoved} removed by the shell API; ${unremovable} could not be removed`;
	return detail === undefined ? counts : `${detail}; ${counts}`;
}

/** Why one index cannot receive a write, decided from its own descriptor. */
function indexWriteProblem(array: readonly HostCustomizeRow[], index: number, descriptor: PropertyDescriptor | undefined): string | undefined {
	if (descriptor === undefined) {
		return Object.isExtensible(array) ? undefined : `index ${index} cannot be written`;
	}
	if ("get" in descriptor || "set" in descriptor) {
		// A setter is code, not a write this preflight can verify: it may reject or swallow the value.
		return `index ${index} is read-only`;
	}
	return descriptor.writable === true ? undefined : `index ${index} is read-only`;
}

/** Why the appended range cannot be deleted as one unit, checked before any write. */
function appendedRangeProblem(array: readonly HostCustomizeRow[], start: number, count: number): string | undefined {
	for (let index = start; index < start + count; index += 1) {
		const descriptor = Object.getOwnPropertyDescriptor(array, String(index));
		if (descriptor === undefined) return `index ${index} is missing`;
		if (descriptor.configurable === false) return `index ${index} is non-configurable`;
		const writeProblem = indexWriteProblem(array, index, descriptor);
		if (writeProblem !== undefined) return writeProblem;
	}
	return undefined;
}

/** Match every appended occurrence by identity anywhere in one range, not by suffix position. */
function matchAppendedRange(
	array: readonly HostCustomizeRow[],
	start: number,
	count: number,
	rows: readonly HostCustomizeRow[],
): { found: number; reordered: boolean } | undefined {
	const matched = rows.map(() => false);
	let found = 0;
	let reordered = false;
	for (let offset = 0; offset < count; offset += 1) {
		const row = array[start + offset];
		const expected = offset;
		if (expected < rows.length && !matched[expected] && row === rows[expected]) {
			matched[expected] = true;
			found += 1;
			continue;
		}
		const index = rows.findIndex((candidate, candidateIndex) => !matched[candidateIndex] && candidate === row);
		if (index === -1) return undefined;
		matched[index] = true;
		found += 1;
		reordered = true;
	}
	return { found, reordered };
}

/** Shrink the array to `start` after its appended range was preflighted, writing no element. */
function removeTailTo(array: HostCustomizeRow[], start: number): string | undefined {
	const descriptor = Object.getOwnPropertyDescriptor(array, "length");
	if (descriptor !== undefined && descriptor.writable === false) return "the host array's length is read-only";
	try {
		array.length = start;
	} catch {
		return "the host array refused the tail trim";
	}
	return array.length === start ? undefined : "the host array kept a phantom length";
}

/**
 * Remove the rows written before the host's page map, highest index first so the earlier indices stay
 * valid. The rows are matched by identity at their recorded slot: a host that changed them is reported
 * instead of having its own rows removed.
 */
function removeEarlyInserts(early: EarlyInjection): string | undefined {
	if (early.inserts.length === 0) return undefined;
	const { array } = early;
	for (const insert of [...early.inserts].sort((left, right) => right.index - left.index)) {
		const { index, rows } = insert;
		let present: HostCustomizeRow[];
		try {
			present = array.slice(index, index + rows.length);
		} catch {
			return "the host array could not be inspected for the inserted rows";
		}
		if (present.length !== rows.length || present.some((row, offset) => row !== rows[offset])) {
			return "the host changed the inserted rows before the rollback";
		}
		const problem = appendedRangeProblem(array, index, rows.length);
		if (problem !== undefined) return problem;
		try {
			array.splice(index, rows.length);
		} catch {
			return "the host array refused the inserted-range removal";
		}
	}
	return undefined;
}

/**
 * Remove exactly the rows this build appended, without writing a retained host index.
 *
 * The normal case is the unchanged array `original + rows`: shrinking `length` removes the tail append
 * and writes no element, so a retained read-only index is never touched and no hole can appear. If the
 * host already removed some appended rows, the remaining tail rows are removed and the notice says who
 * removed what. If the host appended its own rows after ours, only the indices at or after the append
 * point are rewritten, after the whole appended range is preflighted. Anything that cannot be removed as
 * a whole removes nothing, leaves the array as the build left it, and returns the reason and truthful
 * counts for the notice.
 */
function removeInjectedTail(early: EarlyInjection): string | undefined {
	const { array, original, tailRows: rows } = early;
	const appended = rows.length;
	if (appended === 0) return undefined;
	const start = original.length;
	try {
		const length = array.length;
		const target = start + appended;
		const tailCount = Math.max(0, length - start);
		if (length <= target) {
			// Everything after `start` must be one of our identities; a foreign row means the host mutated
			// the segment beyond recognition, so remove nothing rather than guess.
			const match = matchAppendedRange(array, start, tailCount, rows);
			if (match === undefined) {
				return removalReport(appended, 0, 0, appended, "the host changed the appended rows beyond recognition");
			}
			const hostRemoved = appended - match.found;
			if (tailCount > 0) {
				const rangeProblem = appendedRangeProblem(array, start, tailCount);
				if (rangeProblem !== undefined) return removalReport(appended, hostRemoved, 0, match.found, rangeProblem);
				const trimProblem = removeTailTo(array, start);
				if (trimProblem !== undefined) return removalReport(appended, hostRemoved, 0, match.found, trimProblem);
			}
			if (hostRemoved === 0 && !match.reordered) return undefined;
			return removalReport(
				appended,
				hostRemoved,
				match.found,
				0,
				match.reordered ? "the host changed the appended rows before the rollback" : undefined,
			);
		}

		// The host appended rows after ours. Only the first `appended` positions may be ours; a host row
		// carrying one of our identities makes the boundary ambiguous, so remove nothing.
		const match = matchAppendedRange(array, start, appended, rows);
		if (match === undefined) {
			return removalReport(appended, 0, 0, appended, "the host changed the appended rows beyond recognition");
		}
		for (let index = target; index < length; index += 1) {
			const row = array[index];
			if (row !== undefined && rows.includes(row)) {
				return removalReport(appended, 0, 0, appended, "the host changed the appended rows beyond recognition");
			}
		}

		// The removal really touches every index from `start` to the current end while it shifts the host's
		// later rows; preflight that whole range, then the target indices the splice will assign.
		const rangeProblem = appendedRangeProblem(array, start, length - start);
		if (rangeProblem !== undefined) return removalReport(appended, 0, 0, appended, rangeProblem);
		const nextLength = length - appended;
		const lengthDescriptor = Object.getOwnPropertyDescriptor(array, "length");
		if (lengthDescriptor !== undefined && lengthDescriptor.writable === false) {
			return removalReport(appended, 0, 0, appended, "the host array's length is read-only");
		}
		for (let index = start; index < nextLength; index += 1) {
			const descriptor = Object.getOwnPropertyDescriptor(array, String(index));
			const writeProblem = indexWriteProblem(array, index, descriptor);
			if (writeProblem !== undefined) return removalReport(appended, 0, 0, appended, writeProblem);
		}
		try {
			array.splice(start, appended);
		} catch {
			return removalReport(appended, 0, 0, appended, "the host array refused the tail trim");
		}
		if (array.length !== nextLength) {
			return removalReport(appended, 0, 0, appended, "the host array kept a phantom length");
		}
		return match.reordered
			? removalReport(appended, 0, appended, 0, "the host changed the appended rows before the rollback")
			: undefined;
	} catch (error) {
		return removalReport(appended, 0, 0, appended, `the host array could not be inspected or changed (${describeRollbackError(error)})`);
	}
}

/**
 * Mark this menu as injected, or answer `false` when the host's array refuses even that write. A frozen
 * or sealed array cannot receive a row either, so the caller contributes nothing and the host's menu
 * keeps working instead of meeting a throw from `defineProperty`.
 */
function markInjected(array: HostCustomizeRow[]): boolean {
	try {
		Object.defineProperty(array as object, CAPTURE_INJECTED, { value: true, enumerable: false, configurable: true });
		return true;
	} catch {
		return false;
	}
}

/**
 * Take a provisional injection back out, exactly.
 *
 * The appended rows and the injection marker are undone in place, on the SAME array object the host
 * holds: the rows are removed from their tail segment, never by filtering identities, and a retained
 * index the build never changed is never written. If the host moved the appended rows the rollback
 * reports that instead of guessing, but the marker still comes off.
 */
function rollbackEarly(session: CaptureSession): void {
	const early = session.early;
	if (early === undefined) return;
	session.early = undefined;
	const { array } = early;

	// Every step is best effort and none may throw: the host can freeze, seal or proxy its array between
	// our append and this rollback, and a rollback that threw would replace the host's own error and skip
	// the steps after it. An array we cannot restore is left as the host made it.
	const rollbackProblem = removeEarlyInserts(early) ?? removeInjectedTail(early);
	if (rollbackProblem !== undefined) {
		recordNotice(
			`${NOTICE_PREFIX}could not fully roll back the provisional rows: ${rollbackProblem}. ` +
				"The host menu was left as consistent as the array allowed.",
			"error",
		);
	}
	// The patch went on after the array already held the host's rows, so it comes back AFTER the appended
	// rows are gone and its recorded indices describe the array it edited again. The `Card style` splice
	// comes back last, for the same reason: its range is only correct once the tail append is removed.
	try {
		undoSharedSections(early.sectionPreview);
	} catch {
		// the host's own previews stay as the host left them
	}
	try {
		early.cardStyle?.restore();
	} catch {
		// the host's own rows stay as the host left them
	}
	try {
		Reflect.deleteProperty(array as object, CAPTURE_INJECTED);
	} catch {
		// A hostile Proxy can refuse even the marker removal; the host's own error still surfaces.
	}
}

/**
 * Observe one `map` call on a row-like array.
 *
 * The proof runs on EVERY call — never latched to the first one, because the host may map its rows to
 * labels before the constructor maps them to pages. An array that proves itself is remembered as such,
 * and the provisional append happens at most once per build.
 */
function observeRowMap(session: CaptureSession, array: HostCustomizeRow[], callback: unknown, thisArg: unknown): void {
	// Reentrancy: building the rows itself maps row-like arrays (a provider's own array, a nested menu's),
	// and those maps belong to the build, not to the host's menu. A mapper that itself maps is the same
	// case: the callback is proved once, and its own maps prove nothing.
	if (session.injecting || session.proving) return;
	session.proving = true;
	let proven: boolean;
	try {
		proven = provesCategoryMap(array, callback, thisArg);
	} finally {
		session.proving = false;
	}
	if (!proven) return;
	if (!session.proven.includes(array)) session.proven.push(array);
	injectProvisionalRows(session, array, callback, thisArg);
}

/**
 * Give a brand-new page to the view before it fixes its page list — provisionally.
 *
 * The view computes its pages once, in its constructor, from `options.rows.map(...)`
 * (`lib/visual-customize-view.ts:387`). A row that joins an EXISTING page is visible after a late append
 * because `categoryRows()` filters `options.rows` live (`:391-393`); a row naming a NEW page is not,
 * because nothing can select a page the list does not hold. So the rows must be in the array before that
 * `map` reads it.
 *
 * Everything here is recorded so `rollbackEarly` can undo it. The mapper is also run over the rows about
 * to be appended, before they are pushed, so the host's own `map` can never throw because of a shell API
 * row — if it would, nothing is appended and the late path behaves exactly as before.
 */
function injectProvisionalRows(session: CaptureSession, array: HostCustomizeRow[], callback: unknown, thisArg: unknown): void {
	// One injection per build, and a menu built twice already received its rows.
	if (session.early !== undefined) return;
	if (Object.hasOwn(array, CAPTURE_INJECTED)) return;

	session.injecting = true;
	const state = captureState();
	let sectionPreview: SharedSectionsPatch | undefined;
	let cardStyle: CardStyleLineExtension | undefined;
	try {
		// The host's own `Card style` line first: its values are the host's own rows for this build, so the
		// plan below never moves them and the package's own switch line is already withdrawn.
		cardStyle = extendCardStyleLineReversibly(array);
		// The host's `Sections` rows are patched BEFORE the host's own `map` reads this array, so the list it
		// previews already names the shell API's sections. Undone with everything else.
		sectionPreview = patchSharedSections(array);
		const build = planMenu(array, { theme: session.theme, configHome: getConfigHome() });
		const plan = planPlacement(array, build);
		if (plan.rows.length === 0) {
			// Nothing to contribute: the array goes back exactly as it was, the splice included.
			undoSharedSections(sectionPreview);
			cardStyle.restore();
			return;
		}
		if (!provesPlannedRows(callback, thisArg, plan.planned, plan.rows)) {
			// The host's own `map` would meet a row it cannot derive a page for. Nothing is written, and the
			// late path handles this array exactly as it would have on its own.
			undoSharedSections(sectionPreview);
			cardStyle.restore();
			return;
		}
		const original = [...array];
		// A page anchored to a host page must exist in this array BEFORE the host's page map reads it,
		// so its rows go in at that slot while everything else keeps the tail append. The shape is
		// built first and preflighted, so an array that refuses the write is left exactly as it was.
		const insertedRows = new Set<HostCustomizeRow>();
		for (const insert of plan.earlyInserts) for (const row of insert.rows) insertedRows.add(row);
		const tailRows = plan.rows.filter((row) => !insertedRows.has(row));
		const shape = [...original];
		shape.push(...tailRows);
		for (const insert of [...plan.earlyInserts].sort((left, right) => right.index - left.index)) {
			shape.splice(insert.index, 0, ...insert.rows);
		}
		if (plannedArrayWriteProblem(array, shape) !== undefined) {
			undoSharedSections(sectionPreview);
			cardStyle.restore();
			return;
		}
		array.push(...tailRows);
		for (const insert of [...plan.earlyInserts].sort((left, right) => right.index - left.index)) {
			array.splice(insert.index, 0, ...insert.rows);
		}
		markInjected(array);
		session.early = {
			array,
			original,
			rows: plan.rows,
			tailRows,
			inserts: plan.earlyInserts,
			shape,
			plan,
			...(sectionPreview === undefined ? {} : { sectionPreview }),
			...(cardStyle === undefined ? {} : { cardStyle }),
			failures: build.failures,
		};
		state.lastFailures = [...build.failures];
	} catch {
		// The contract isolates a provider's own failure, so reaching this means the array refused the
		// edit. Nothing of the provisional step stays behind.
		undoSharedSections(sectionPreview);
		cardStyle?.restore();
	} finally {
		session.injecting = false;
	}
}

/**
 * The proof that qualifies an array for the early injection.
 *
 * The host's own mapper is run exactly as `Array.prototype.map` would run it — same `this`, element,
 * index and array, and nothing else — over:
 *
 * 1. the array's own elements, each required to derive that element's `category ?? "Settings"` (the
 *    view's page derivation, `lib/visual-customize-view.ts:387`);
 * 2. two synthetic rows the host never had, required to derive `"Settings"` for the one with no category
 *    and its own unique page for the one naming the sentinel. This is what a mapper that merely echoes
 *    what it is given, or ignores it, can never do;
 * 3. never a throw: a mapper that throws on any of those rows is simply not proven, so the host's own
 *    call keeps its own behaviour and nothing is mutated.
 *
 * Nothing here mutates, runs a provider, or forwards anything to the host.
 */
function provesCategoryMap(array: readonly HostCustomizeRow[], callback: unknown, thisArg: unknown): boolean {
	if (typeof callback !== "function") return false;
	const mapper = callback as CategoryMapper;
	try {
		for (let index = 0; index < array.length; index += 1) {
			const row = array[index];
			if (row === undefined) return false;
			if (mapper.call(thisArg, row, index, array) !== expectedCategory(row)) return false;
		}
		for (let index = 0; index < SYNTHETIC_PROOF_ROWS.length; index += 1) {
			const row = SYNTHETIC_PROOF_ROWS[index];
			if (row === undefined) return false;
			if (mapper.call(thisArg, row, index, SYNTHETIC_PROOF_ROWS) !== expectedCategory(row)) return false;
		}
		return true;
	} catch {
		return false;
	}
}

/**
 * The mapper, run over only the rows this injection adds — at the index they will have in `planned`, so a
 * mapper that throws on a shell API row (or would put one in the wrong page) never meets one in the
 * host's own `map` call. The host's own rows are already proved.
 */
function provesPlannedRows(
	callback: unknown,
	thisArg: unknown,
	planned: readonly HostCustomizeRow[],
	rows: readonly HostCustomizeRow[],
): boolean {
	if (typeof callback !== "function") return false;
	const mapper = callback as CategoryMapper;
	const inserted = new Set(rows);
	try {
		for (let index = 0; index < planned.length; index += 1) {
			const row = planned[index];
			if (row === undefined || !inserted.has(row)) continue;
			if (mapper.call(thisArg, row, index, planned) !== expectedCategory(row)) return false;
		}
		return true;
	} catch {
		return false;
	}
}

/** The page the view would derive for a row: `row.category ?? "Settings"`. */
function expectedCategory(row: HostCustomizeRow): string {
	return row.category ?? HOST_DEFAULT_CATEGORY;
}

/**
 * Row-like means: an array of at least three objects that each expose a callable `action`.
 * Deliberately allocation-free and `map`-free, because it runs while `Array.prototype.map` is patched.
 */
function isRowLikeArray(value: unknown): value is HostCustomizeRow[] {
	if (!Array.isArray(value) || value.length < MIN_ROW_ARRAY_LENGTH) return false;
	for (const element of value) {
		if (element === null || typeof element !== "object") return false;
		const action = (element as { action?: unknown }).action;
		if (typeof action !== "function") return false;
	}
	return true;
}

function invalidate(component: HostCustomResult): void {
	if (component === null || typeof component !== "object") return;
	const invalidateFn = (component as HostComponent).invalidate;
	if (typeof invalidateFn === "function") invalidateFn.call(component);
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
	if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
	return typeof (value as { then?: unknown }).then === "function";
}

// ---------------------------------------------------------------------------------------------
// Building the rows: the contract decides the order, this backend decides the merge
// ---------------------------------------------------------------------------------------------

/**
 * Every page this build contributes to and every row it contributes, in the contract's order.
 *
 * The page list is a snapshot taken here: a page registered while a provider runs is not in this build
 * and is in the next one, because the capture cannot re-walk its own groups safely mid-build. The
 * contract re-reads the registry for each page it builds, so a provider registered mid-build on a page
 * this snapshot already names is drawn by the page build of that same menu.
 */
function planMenu(host: readonly HostCustomizeRow[], ctx: RowContext): MenuBuild {
	const providers = snapshotProviders();
	// The page list is READ before any provider runs, so a page registered from inside a provider's
	// `rows(ctx)` is in the next build and never halfway through this one.
	const resolvedPages = resolvePages();
	const hostCategories = pagesOf(host);
	const pages: PlannedPage[] = [];
	const failures: RowProviderFailure[] = [];

	for (const name of hostPageOrder(providers, hostCategories)) {
		const pageProviders = providers.filter((provider) => "host" in provider.page && provider.page.host === name);
		const build = buildRows({ host: name }, ctx);
		failures.push(...build.failures);
		pages.push(plannedPage(name, pageProviders, build, true));
	}

	for (const page of resolvedPages) {
		const pageProviders = providers.filter((provider) => drawsIntoOwnedPage(provider, page.owner, page.id));
		const build = buildRows({ owner: page.owner, id: page.id }, ctx);
		failures.push(...build.failures);
		// No host row of this page exists yet, so the contract's order is the whole order: there is no
		// boundary to split at and no pre-feature tail to preserve.
		pages.push(plannedPage(page.title, pageProviders, build, false, page.hostAnchor));
	}

	return { pages, hostCategories, failures };
}

/**
 * One page of this build. A page the host already builds is split at the boundary the contract cannot
 * see — the host's own rows of that page — while a page the contract owns keeps the contract's order.
 */
function plannedPage(
	category: string,
	pageProviders: readonly BridgeRowProvider[],
	build: RowBuild,
	splitAroundHostRows: boolean,
	hostAnchor?: string,
): PlannedPage {
	const sides = splitAroundHostRows ? classifyProviders(pageProviders, build.refused) : new Map<string, BlockSide>();
	const start: HostCustomizeRow[] = [];
	const end: HostCustomizeRow[] = [];
	const tail: HostCustomizeRow[] = [];
	for (const staged of stagedRows(category, pageProviders, build, sides)) {
		if (staged.side === "start") start.push(staged.row);
		else if (staged.side === "tail") tail.push(staged.row);
		else end.push(staged.row);
	}
	return {
		category,
		start,
		end,
		tail,
		landings: landingsOf(category, pageProviders, build),
		...(hostAnchor === undefined ? {} : { hostAnchor }),
	};
}

/** True when this provider draws into that owned page, by the same reference the contract resolves. */
function drawsIntoOwnedPage(provider: BridgeRowProvider, owner: string, id: string): boolean {
	const page = provider.page;
	if ("own" in page) return provider.owner === owner && page.own.id === id;
	if ("join" in page) return page.join.owner === owner && page.join.id === id;
	return false;
}

/** The page names a provider joins, in the order the host already builds them, then by name. */
function hostPageOrder(providers: readonly BridgeRowProvider[], hostCategories: readonly string[]): string[] {
	const joined = new Set<string>();
	for (const provider of providers) {
		if ("host" in provider.page) joined.add(provider.page.host);
	}
	const known = hostCategories.filter((category) => joined.has(category));
	const unknown = [...joined].filter((category) => !known.includes(category)).sort(compareCodeUnits);
	return [...known, ...unknown];
}

/** The pages the host's own array shows, in first-appearance order. */
function pagesOf(host: readonly HostCustomizeRow[]): string[] {
	const pages: string[] = [];
	for (const row of host) {
		const category = row.category ?? HOST_DEFAULT_CATEGORY;
		if (!pages.includes(category)) pages.push(category);
	}
	return pages;
}

/**
 * Which side of the host's own rows each provider's block belongs on.
 *
 * `start` sits before the page's first host row and every other placement after its last one, which is
 * the one boundary only the array can see. A follower keeps the side of its anchor, and a block that
 * named neither `placement` nor `order` keeps the pre-feature tail append together with the blocks that
 * follow it. Nothing here re-orders anything: the order inside each side is the contract's, and a
 * placement the contract refused is never re-resolved here.
 */
function classifyProviders(pageProviders: readonly BridgeRowProvider[], refused: readonly RefusedEntry[]): Map<string, BlockSide> {
	const byId = new Map<string, BridgeRowProvider>();
	for (const provider of pageProviders) byId.set(provider.id, provider);
	const refusedIds = new Set(refused.filter((entry) => entry.code === "invalid-placement").map((entry) => entry.key));

	const sideOf = (start: string): BlockSide => {
		const seen = new Set<string>();
		let current = byId.get(start);
		while (current !== undefined && !seen.has(current.id)) {
			// The contract already refused this placement, so its own decision is the answer.
			if (refusedIds.has(current.id)) return "end";
			const placement = current.placement;
			if (placement === undefined) return current.order === undefined ? "tail" : "end";
			if (placement === "start") return "start";
			if (placement === "end") return "end";
			seen.add(current.id);
			current = byId.get(placement.after);
		}
		// A cycle, or an anchor on another page: both already decided by the contract as `end`.
		return "end";
	};

	const sides = new Map<string, BlockSide>();
	for (const provider of pageProviders) sides.set(provider.id, sideOf(provider.id));
	return sides;
}

/** One buffered row with the side of the host's own rows it belongs on. */
interface SidedRow {
	readonly row: HostCustomizeRow;
	readonly side: BlockSide;
}

/**
 * One page's built rows rendered as the host understands them, with the row-name rule applied where the
 * bridge owns it: a refused row simply does not exist and is recorded verbatim (`./row-names.ts`).
 */
function stagedRows(
	category: string,
	pageProviders: readonly BridgeRowProvider[],
	build: RowBuild,
	sides: ReadonlyMap<string, BlockSide>,
): SidedRow[] {
	const reserved = new Set<string>();
	for (const provider of pageProviders) {
		// This build is the new evidence for this registration, so a record from a previous build does not
		// outlive the row it described.
		clearRowNameRejections("rows", provider.id);
		if (rejectReservedCategory(provider.id, category)) reserved.add(provider.id);
	}

	const staged: SidedRow[] = [];
	for (const entry of build.rows) {
		if (reserved.has(entry.provider)) continue;
		const side = sides.get(entry.provider) ?? "end";
		if (entry.kind === "choice") {
			// The line name stands where a setting line's name goes, so it is checked once per line.
			if (rejectRowName("rows", entry.provider, "line name", entry.setting)) continue;
			for (const value of entry.values) {
				if (rejectRowName("rows", entry.provider, "row label", value.label)) continue;
				staged.push({ row: choiceHostRow(category, entry.setting, value), side });
			}
			continue;
		}
		if (rejectRowName("rows", entry.provider, "row label", entry.label)) continue;
		staged.push({ row: buttonHostRow(category, entry), side });
	}
	return staged;
}

/** A host row for a button: the label, the preview the renderer needs, and an action it can call. */
function buttonHostRow(category: string, entry: BuiltButtonRow): HostCustomizeRow {
	return {
		category,
		label: entry.label,
		preview: entry.preview,
		...(entry.keyhint === undefined ? {} : { keyhint: entry.keyhint }),
		action:
			entry.requiresReload === true
				? reloadingAction(entry.label, entry.action ?? noopRowAction)
				: (entry.action ?? noopRowAction),
	};
}

/**
 * A host row for one value of a setting line. The view coalesces consecutive rows sharing
 * `choice.setting` into one line (`lib/visual-customize-view.ts:396-404`), which is why one value is one
 * row here.
 *
 * `applyOnMove` is made EXPLICIT here, never left to the host's default. The host steps the cursor and
 * runs `rows[next].action()` while `choice.applyOnMove !== false` (`:552-566`), so a provider row that
 * omits the field would change its value the moment ←/→ touches it. The original staged every choice
 * with `confirmOnEnter` for exactly that reason (`odd-worktree/lib/shell-api/rows.ts:186-198`); the
 * extraction dropped it, and the menu applied on the move again. One behaviour for every value this
 * package contributes: the cursor moves, Enter applies. A provider that genuinely wants live application
 * still writes `applyOnMove: true` and keeps the host's rule.
 */
function choiceHostRow(category: string, setting: string, value: BuiltValue): HostCustomizeRow {
	return {
		category,
		label: value.label,
		preview: value.preview,
		choice: {
			setting,
			value: value.value,
			current: value.current,
			...(value.hint === undefined ? {} : { hint: value.hint }),
			applyOnMove: value.applyOnMove ?? false,
		},
		// The renderer requires an action on every row (`lib/visual-customize-view.ts:123`). A value the
		// plugin marked pressable keeps its own, so pressing the switch reaches the plugin; only a value
		// that declared no action falls back to the no-op the host demands. A change that needs a restart
		// gets the reminder wrapped around it; a value that applies on the move needs none.
		action:
			value.requiresReload === true && value.applyOnMove !== true
				? reloadingAction(`${setting} ${value.value}`, value.action ?? noopRowAction, value.current)
				: (value.action ?? noopRowAction),
	};
}

/**
 * The one reminder a row that needs a restart asks for: what changed, then what the user must do. The
 * text is fixed on purpose — a provider that asked for the reminder gets the same sentence the host's
 * users already recognise, and there is no second template language to validate.
 */
function reloadReminder(what: string): string {
	return `${what} · run /reload and start a new session to apply`;
}

/**
 * Show one reminder through the host's own `notify` seam (`ctx.ui.notify(message, level)`).
 *
 * A host with no `notify` (or one whose `notify` throws) shows nothing and loses nothing: a reminder is
 * not a reason to break the row the user just pressed. The reminder is NOT routed through
 * `recordNotice`, because that channel de-duplicates one message for the life of the process, while the
 * same switch changed twice is two changes and deserves two reminders.
 */
function notifyReload(what: string): void {
	const ui = captureState().ui;
	if (ui === null || typeof ui !== "object") return;
	let notify: unknown;
	try {
		notify = (ui as { notify?: unknown }).notify;
	} catch {
		return;
	}
	if (typeof notify !== "function") return;
	try {
		// `this` matters: Pi's notify is a method on the UI context.
		(notify as (message: string, level?: "info") => void).call(ui, reloadReminder(what), "info");
	} catch {
		// A broken notify must not turn a successful change into a failed one.
	}
}

/** Read a value's `current()` without letting a provider's throw reach the host. */
function appliedNow(current: () => boolean): boolean {
	try {
		return current() === true;
	} catch {
		return false;
	}
}

/**
 * Wrap a row's action so a change that needs a restart reminds the user exactly once.
 *
 * `current` is the value's own answer to "is this value in force now". Before the action it is
 * normally `false`; after it, `true` means the change landed (so remind) while `false` means nothing
 * changed (so stay silent). A button row has no value to compare, so its action running IS the change.
 * A synchronous throw, or a rejected async action, propagates exactly as before and reminds nothing,
 * because nothing landed.
 */
function reloadingAction(
	what: string,
	action: () => void | Promise<void>,
	current?: () => boolean,
): () => void | Promise<void> {
	return () => {
		const before = current === undefined ? false : appliedNow(current);
		const settled = (): void => {
			if (current !== undefined && (before || !appliedNow(current))) return;
			notifyReload(what);
		};
		const result = action();
		if (isThenable(result)) return Promise.resolve(result).then(settled);
		settled();
		return result;
	};
}

/** The action the renderer requires when a row has none of its own. */
const noopRowAction = (): void => {};

/**
 * What each block of one page asked for and where it lands, in the contract's block order. A block that
 * produced no row has no landing: where nothing landed is not a fact worth a record.
 */
function landingsOf(category: string, pageProviders: readonly BridgeRowProvider[], build: RowBuild): PendingLanding[] {
	const landings: PendingLanding[] = [];
	const seen = new Set<string>();
	for (const entry of build.rows) {
		if (seen.has(entry.provider)) continue;
		seen.add(entry.provider);
		const provider = pageProviders.find((candidate) => candidate.id === entry.provider);
		const requested = placementText(provider?.placement);
		const refused = refusalOf(build, entry.provider);
		if (refused === undefined) {
			landings.push({ owner: entry.owner, providerId: entry.provider, page: category, requested, landed: requested });
		} else {
			landings.push({ owner: entry.owner, providerId: entry.provider, page: category, requested, landed: "end", reason: refused });
		}
	}
	return landings;
}

/** The contract's own reason for a placement it could not honour, verbatim. */
function refusalOf(build: RowBuild, providerId: string): string | undefined {
	return build.refused.find((entry) => entry.code === "invalid-placement" && entry.key === providerId)?.detail;
}

/** A placement as a person reads it: `start`, `end`, `after "loon.top"`. */
function placementText(placement: RowPlacement | undefined): string {
	if (placement === undefined) return "end";
	if (placement === "start" || placement === "end") return placement;
	return `after ${JSON.stringify(placement.after)}`;
}

/**
 * The complete array this build produces, and the landing each block really gets.
 *
 * A page the host builds keeps its own rows in place and receives the block's start side before its
 * first row and the rest after its last one. A page the host does not build (an owned or joined page)
 * has no boundary inside the array, so its rows are appended after the host's own pages, in the
 * contract's page order — a title is never used to anchor one page to another (decision L12).
 *
 * The one exception is a page that named a HOST page with `after: { host }`: the host derives its
 * page list from the first appearance of each category, so that page's rows go right after the
 * anchor page's last host row and are also recorded as an early insert. A host that does not build
 * the anchor leaves the page at the end, and the landing names the anchor that could not be honoured.
 */
function planPlacement(host: readonly HostCustomizeRow[], build: MenuBuild): MenuPlan {
	const spans = new Map<string, { first: number; last: number }>();
	for (let index = 0; index < host.length; index += 1) {
		const row = host[index];
		if (row === undefined) continue;
		const category = row.category ?? HOST_DEFAULT_CATEGORY;
		const span = spans.get(category);
		if (span === undefined) spans.set(category, { first: index, last: index });
		else span.last = index;
	}

	const before = new Map<number, HostCustomizeRow[]>();
	const after = new Map<number, HostCustomizeRow[]>();
	const inserted = new Map<number, HostCustomizeRow[]>();
	const added: HostCustomizeRow[] = [];
	const newPages: HostCustomizeRow[] = [];
	const tail: HostCustomizeRow[] = [];
	const landings: RowPlacementLandingRecord[] = [];

	for (const page of build.pages) {
		for (const row of page.start) added.push(row);
		for (const row of page.end) added.push(row);
	}
	for (const page of build.pages) {
		for (const row of page.tail) added.push(row);
	}

	for (const page of build.pages) {
		const span = spans.get(page.category);
		if (span === undefined) {
			const anchor = page.hostAnchor;
			const anchorSpan = anchor === undefined ? undefined : spans.get(anchor);
			const pageRows = [...page.start, ...page.end];
			if (anchor !== undefined && anchorSpan !== undefined) {
				// Right after the anchor page's LAST host row, which is also where the host's first
				// appearance of the next category begins: the page opens between the two.
				appendAt(after, anchorSpan.last, pageRows);
				appendAt(inserted, anchorSpan.last + 1, pageRows);
				landings.push(...pageLandingRecords(page, pageAnchorText(anchor), pageAnchorText(anchor)));
				continue;
			}
			newPages.push(...pageRows);
			if (anchor === undefined) landings.push(...landingsOfMissingPage(page));
			else landings.push(...pageLandingRecords(page, pageAnchorText(anchor), "end", unknownHostPageReason(anchor)));
			continue;
		}
		if (page.start.length > 0) appendAt(before, span.first, page.start);
		if (page.end.length > 0) appendAt(after, span.last, page.end);
		landings.push(...page.landings.map(asLandingRecord));
	}
	for (const page of build.pages) {
		for (const row of page.tail) tail.push(row);
	}

	const planned: HostCustomizeRow[] = [];
	for (let index = 0; index < host.length; index += 1) {
		const row = host[index];
		if (row === undefined) continue;
		const beforeRows = before.get(index);
		if (beforeRows !== undefined) planned.push(...beforeRows);
		planned.push(row);
		const afterRows = after.get(index);
		if (afterRows !== undefined) planned.push(...afterRows);
	}
	planned.push(...newPages, ...tail);

	const earlyInserts: EarlyInsert[] = [...inserted.entries()]
		.sort((left, right) => left[0] - right[0])
		.map(([index, rows]) => ({ index, rows }));
	return { rows: added, planned, hostCategories: build.hostCategories, landings, earlyInserts };
}

function appendAt(target: Map<number, HostCustomizeRow[]>, index: number, rows: readonly HostCustomizeRow[]): void {
	const existing = target.get(index);
	if (existing === undefined) target.set(index, [...rows]);
	else existing.push(...rows);
}

/** A page the host does not build has no row to sit before or after, so every block really lands at the end. */
function landingsOfMissingPage(page: PlannedPage): RowPlacementLandingRecord[] {
	const reason = `the host did not build the page ${JSON.stringify(page.category)}, so this block landed at the end`;
	return page.landings.map((landing) =>
		landing.landed === "end" ? asLandingRecord(landing) : asLandingRecord({ ...landing, landed: "end", reason }),
	);
}

function asLandingRecord(landing: PendingLanding): RowPlacementLandingRecord {
	return {
		owner: landing.owner,
		providerId: landing.providerId,
		page: landing.page,
		requested: landing.requested,
		landed: landing.landed,
		...(landing.reason === undefined ? {} : { reason: landing.reason }),
	};
}

/** A host page anchor as a person reads it: `after "Sections"`. */
function pageAnchorText(anchor: string): string {
	return `after ${JSON.stringify(anchor)}`;
}

/** The reason a page with a host anchor stays at the end: the host builds no page of that name. */
function unknownHostPageReason(anchor: string): string {
	return `${pageAnchorText(anchor)} is not a page the host builds, so this page landed at the end`;
}

/**
 * The landing of every block on a page that asked to follow a host page. The page placement is the
 * fact a reader needs here, so it replaces the row placement the block recorded: the anchor is what
 * decides whether the page opens where its owner asked, and `landed` says where it really opened.
 */
function pageLandingRecords(
	page: PlannedPage,
	requested: string,
	landed: string,
	reason?: string,
): RowPlacementLandingRecord[] {
	return page.landings.map((landing) => ({
		owner: landing.owner,
		providerId: landing.providerId,
		page: landing.page,
		requested,
		landed,
		...(reason === undefined ? {} : { reason }),
	}));
}

/**
 * The landings to report when the planned write could not be made: every block that would have moved
 * stays at the end, with why. A block the contract ALREADY fell back to `end` keeps its exact reason.
 */
function landingsAfterSkippedMove(
	landings: readonly RowPlacementLandingRecord[],
	problem: string,
): RowPlacementLandingRecord[] {
	return landings.map((landing) =>
		landing.landed === "end" ? landing : { ...landing, landed: "end", reason: `the block stayed at the end because ${problem}` },
	);
}

/**
 * Why writing `planned` into `array` would be refused, checked BEFORE any mutation: a non-writable index
 * makes `splice` overwrite an earlier row and then throw, which leaves a half-applied menu. The caller
 * skips the move and reports the landing instead.
 */
function plannedArrayWriteProblem(array: readonly HostCustomizeRow[], planned: readonly HostCustomizeRow[]): string | undefined {
	try {
		const length = Object.getOwnPropertyDescriptor(array, "length");
		if (length !== undefined && length.writable === false) return "the host array's length is read-only";
		const extensible = Object.isExtensible(array);
		for (let index = 0; index < planned.length; index += 1) {
			const descriptor = Object.getOwnPropertyDescriptor(array, String(index));
			if (descriptor !== undefined) {
				if (descriptor.writable === false) return `the host array's index ${index} is read-only`;
			} else if (!extensible) {
				return "the host array is not extensible";
			}
		}
		for (let index = planned.length; index < array.length; index += 1) {
			const descriptor = Object.getOwnPropertyDescriptor(array, String(index));
			if (descriptor !== undefined && descriptor.configurable === false) {
				return `the host array's index ${index} cannot be removed`;
			}
		}
		return undefined;
	} catch {
		return "the host array could not be inspected";
	}
}

/** Apply a plan in one in-place write, or change nothing and return why it could not be done. */
function applyRowPlacementPlan(array: HostCustomizeRow[], planned: readonly HostCustomizeRow[]): string | undefined {
	const problem = plannedArrayWriteProblem(array, planned);
	if (problem !== undefined) return problem;
	try {
		array.splice(0, array.length, ...planned);
		return undefined;
	} catch {
		return "the host array refused the planned write";
	}
}
