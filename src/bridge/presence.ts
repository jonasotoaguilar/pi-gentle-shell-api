// Runtime presence of the host this bridge feeds.
//
// The shell API exists to feed Gentle Shell's `/gentle:customize` surface, so without Gentle Shell it
// has nothing to feed. The answer is read at runtime from the command list — never from disk, because
// a path names one checkout on one machine.
//
// Host coupling, verified against upstream:
// - the command is registered by Gentle Shell:
//   `/home/jona/dev/upstream/gentle-shell/extensions/gentle-shell.ts:3303`
//   (`pi.registerCommand("gentle:customize", { … })`);
// - asking the command list is the sanctioned runtime check, and Gentle Shell asks it the same way:
//   `extensions/gentle-design.ts:137` and `extensions/gentle-guide.ts:62` (`pi.getCommands().some(…)`);
// - every extension is loaded before `session_start`, so that event is the first moment the answer is
//   real, and it is asked again on every later `session_start` so a host that appears late is picked
//   up.
//
// Three responsibilities, no more: the predicate, the process-global record, and the warning budget.
// The state sits on a `Symbol.for` slot because Pi may evaluate this source more than once in one
// process; nothing here arms or disarms anything, and nothing runs at import time.

/** The command Gentle Shell registers; its presence in `pi.getCommands()` is the runtime answer. */
export const GENTLE_SHELL_COMMAND = "gentle:customize";

/**
 * Why a host does not count as Gentle Shell. The text is user-facing (it is the tail of the record
 * and of the warning), so it names what was actually observed.
 */
export type GentleShellAbsenceReason =
	| "the host has no getCommands()"
	| "getCommands() returned no command list"
	| `getCommands() threw: ${string}`
	| `getCommands() lists no ${typeof GENTLE_SHELL_COMMAND}`;

/** The verdict, with the reason carried only when the host is missing. */
export type GentleShellPresence =
	| { present: true }
	| { present: false; reason: GentleShellAbsenceReason };

/** What one check concluded, and whether it owes the one warning for a new absence. */
export interface GentleShellCheck {
	present: boolean;
	/** Present only when missing: why the host does not count as Gentle Shell. */
	reason?: GentleShellAbsenceReason;
	/**
	 * `true` exactly for the check that STARTS an absence. The caller delivers the one warning when it
	 * is `true` and stays silent otherwise, so repeated `session_start` events cannot repeat it while a
	 * later disappearance does warn again.
	 */
	warnNow: boolean;
}

/** The record the check leaves behind. */
export interface GentleShellPresenceRecord {
	present: boolean;
	/** Present only when missing. */
	reason?: GentleShellAbsenceReason;
}

/** Process-wide, versioned slot: the answer belongs to the process, not to one module copy. */
const PRESENCE_KEY: symbol = Symbol.for("gentle-pi.shell-api/v2/presence");

interface PresenceState {
	/** `false` until the first check, so a report before any session keeps its output unchanged. */
	checked: boolean;
	present: boolean;
	reason?: GentleShellAbsenceReason;
	/** An absence warning is outstanding: one per absence, re-armed by a present check. */
	warningOutstanding: boolean;
}

function presenceHost(): Record<symbol, PresenceState | undefined> {
	return globalThis as unknown as Record<symbol, PresenceState | undefined>;
}

/** The process-global state, created on first use; a foreign value is replaced. */
function presenceState(): PresenceState {
	const host = presenceHost();
	const existing = host[PRESENCE_KEY];
	if (
		existing !== undefined &&
		typeof existing.checked === "boolean" &&
		typeof existing.present === "boolean" &&
		typeof existing.warningOutstanding === "boolean"
	) {
		return existing;
	}
	const created: PresenceState = { checked: false, present: false, warningOutstanding: false };
	host[PRESENCE_KEY] = created;
	return created;
}

/** The message of a thrown value, without trusting it to be an `Error`. */
function messageOf(error: unknown): string {
	if (error instanceof Error) return error.message;
	try {
		return String(error);
	} catch {
		return "an unprintable error";
	}
}

/** The `name` of one command entry, or `undefined` when the entry has none (or reading it throws). */
function commandName(entry: unknown): string | undefined {
	if (typeof entry !== "object" || entry === null) return undefined;
	try {
		const name = (entry as { name?: unknown }).name;
		return typeof name === "string" ? name : undefined;
	} catch {
		return undefined;
	}
}

/** The command list `pi.getCommands()` returned, or why there is none. */
function readCommands(
	pi: unknown,
): { kind: "listed"; commands: readonly unknown[] } | { kind: "absent"; reason: GentleShellAbsenceReason } {
	if (typeof pi !== "object" || pi === null) {
		return { kind: "absent", reason: "the host has no getCommands()" };
	}
	let member: unknown;
	try {
		member = (pi as { getCommands?: unknown }).getCommands;
	} catch (error) {
		// Reading the accessor is the host's code too: it is reported like a throwing call.
		return { kind: "absent", reason: `getCommands() threw: ${messageOf(error)}` };
	}
	if (typeof member !== "function") {
		return { kind: "absent", reason: "the host has no getCommands()" };
	}
	let value: unknown;
	try {
		// `this` matters: `getCommands` is a method on Pi's extension API.
		value = (member as () => unknown).call(pi);
	} catch (error) {
		return { kind: "absent", reason: `getCommands() threw: ${messageOf(error)}` };
	}
	if (!Array.isArray(value)) {
		return { kind: "absent", reason: "getCommands() returned no command list" };
	}
	return { kind: "listed", commands: value };
}

/**
 * The presence verdict for this host, right now.
 *
 * True only when `pi.getCommands()` is an array with an entry whose `name` is exactly
 * `gentle:customize`. Every other shape — no member, a non-function member, a throw, a non-array
 * result, an entry without a name, a non-string name — is MISSING. Never throws.
 */
export function gentleShellPresence(pi: unknown): GentleShellPresence {
	const read = readCommands(pi);
	if (read.kind === "absent") return { present: false, reason: read.reason };
	for (const command of read.commands) {
		if (commandName(command) === GENTLE_SHELL_COMMAND) return { present: true };
	}
	return { present: false, reason: `getCommands() lists no ${GENTLE_SHELL_COMMAND}` };
}

/** The runtime predicate. `true` only when the host advertises Gentle Shell's command. */
export function hasGentleShell(pi: unknown): boolean {
	return gentleShellPresence(pi).present;
}

/**
 * Ask the host, record the answer on the process-global slot and decide the warning budget.
 *
 * This is the function `session_start` calls. It arms nothing and notifies nothing: the caller owns
 * the UI, and `warnNow` keeps the one-warning-per-absence rule in the process, not in one copy of the
 * module or one session handler.
 */
export function checkGentleShell(pi: unknown): GentleShellCheck {
	const verdict = gentleShellPresence(pi);
	const state = presenceState();
	state.checked = true;
	state.present = verdict.present;
	// The absence is the only verdict that carries a `reason`, and testing for that member is what
	// narrows the union.
	if (!("reason" in verdict)) {
		state.reason = undefined;
		// The next absence is a NEW absence and owes its own warning.
		state.warningOutstanding = false;
		return { present: true, warnNow: false };
	}
	state.reason = verdict.reason;
	const warnNow = !state.warningOutstanding;
	state.warningOutstanding = true;
	return { present: false, reason: verdict.reason, warnNow };
}

/**
 * What the last check concluded, or `undefined` when no check has run in this process.
 *
 * `undefined` is why a process that never reached `session_start` has no presence answer: no check, no
 * record.
 */
export function getGentleShellPresence(): GentleShellPresenceRecord | undefined {
	const state = presenceState();
	if (!state.checked) return undefined;
	return state.present ? { present: true } : { present: false, reason: state.reason };
}

/** The one warning text, so the caller and the report can quote what the user was shown. */
export function missingGentleShellWarning(reason: GentleShellAbsenceReason | string): string {
	return (
		`pi-gentle-shell-api: Gentle Shell is missing (${reason}), so the sidebar sections, the ` +
		"Customize rows and the card designs are off until it is installed."
	);
}

/**
 * Deliver the one warning for a new absence through `ctx.ui.notify`.
 *
 * Returns whether the message was handed to a UI. A context without `notify` (or with one that
 * throws) is a reported `false`, never an exception inside Pi's event handler: the absence is still
 * recorded, so the answer survives even when the terminal never showed it.
 */
export function warnMissingGentleShell(ui: unknown, reason: GentleShellAbsenceReason | string): boolean {
	if (typeof ui !== "object" || ui === null) return false;
	let notify: unknown;
	try {
		notify = (ui as { notify?: unknown }).notify;
	} catch {
		return false;
	}
	if (typeof notify !== "function") return false;
	try {
		// `this` matters: Pi's notify is a method on the UI context.
		(notify as (message: string, level?: "warning") => void).call(ui, missingGentleShellWarning(reason), "warning");
		return true;
	} catch {
		return false;
	}
}

/**
 * Test-only seam: forget the process-global record and the warning budget. The bridge never calls
 * this — a presence answer is a fact about the process, not per-session state.
 */
export function resetPresenceForTests(): void {
	delete presenceHost()[PRESENCE_KEY];
}
