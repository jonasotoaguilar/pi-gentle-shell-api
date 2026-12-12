// The v2 registry: one process-wide state object, reached only through the
// versioned `Symbol.for` slot.
//
// A plugin bundle is inlined at build time, so the same package source can be
// evaluated more than once in one process. Nothing here lives on module scope:
// two evaluations meet at `SHELL_API`, adopt the state already there, and write
// into it. That is why the state is created on first use and never cached in a
// variable a later evaluation could not see.
//
// Every key inside the registry is `(owner, key)`. The pair is encoded with
// `JSON.stringify` rather than joined with a separator, because a plugin id may
// contain any character a separator could use.

import { checkOwner } from "./owner.ts";
import type { Disposer, RefusalCode, RegistryEntry, ReplacedEntry, RefusedEntry } from "./types.ts";

/** The contract this entry implements. A handle declares it; the registry never guesses. */
export const CONTRACT_VERSION = 2;

/** Process-wide, versioned key a plugin reaches with `Symbol.for`, not with an import. */
export const SHELL_API = Symbol.for("gentle-pi.shell-api/v2");

/** The disposer a refusal returns, so a plugin can dispose a registration that never happened. */
export const noop: Disposer = () => {};

/** The one id rule, quoted in every refusal so a message stands on its own. */
export const ID_RULE = "an id must be a non-empty string";

/**
 * The id as a usable key, or `undefined` when the value cannot be one. Every surface reads its id
 * through this, so `rows.register` and the keyed registry agree on what a key is; the id is half of
 * every `(owner, id)` key, so an empty one would collide with itself.
 */
export function readId(id: unknown): string | undefined {
	return typeof id === "string" && id.length > 0 ? id : undefined;
}

/**
 * One stored registration. `token` identifies the registration itself, so a
 * disposer only deletes what it installed and never a value that replaced it.
 */
interface StoredEntry {
	readonly owner: string;
	readonly id: string;
	readonly value: unknown;
	readonly token: object;
}

/** What one owner's registrations recorded, in the order the mutations happened. */
export interface MutationLog {
	readonly accepted: Map<string, number>;
	readonly replaced: ReplacedEntry[];
	readonly refused: RefusedEntry[];
}

/**
 * The shared state. Exported for the sibling modules of this entry only:
 * `index.ts` re-exports the functions, never the mutable object.
 *
 * `entries` is surface -> encoded `(owner, id)` -> entry, so a re-registration
 * keeps its position (a `Map` set on an existing key does not move it).
 * `claims` is named surface -> visible name -> owner -> how many of that owner's
 * entries claim it.
 */
export interface ShellApiRegistry {
	readonly entries: Map<string, Map<string, StoredEntry>>;
	readonly claims: Map<string, Map<string, Map<string, number>>>;
	readonly logs: Map<string, MutationLog>;
}

type SymbolHolder = { [key: symbol]: unknown };

function isRegistry(value: unknown): value is ShellApiRegistry {
	if (typeof value !== "object" || value === null) return false;
	const candidate = value as Partial<Record<keyof ShellApiRegistry, unknown>>;
	return candidate.entries instanceof Map && candidate.claims instanceof Map && candidate.logs instanceof Map;
}

/**
 * The one registry, created on demand. A value already on the slot is adopted
 * when it has the expected shape, so a second evaluation of this module (or a
 * second inlined copy) writes into the registry the first one created. A
 * foreign value under our own versioned symbol cannot be a registry, so it is
 * replaced rather than trusted.
 */
export function shellRegistry(): ShellApiRegistry {
	const holder = globalThis as unknown as SymbolHolder;
	const current = holder[SHELL_API];
	if (isRegistry(current)) return current;
	const created: ShellApiRegistry = { entries: new Map(), claims: new Map(), logs: new Map() };
	holder[SHELL_API] = created;
	return created;
}

/** One owner's log, created on first use. A refusal for an unknown owner still gets a home. */
export function mutationLog(owner: string): MutationLog {
	const registry = shellRegistry();
	const existing = registry.logs.get(owner);
	if (existing !== undefined) return existing;
	const created: MutationLog = { accepted: new Map(), replaced: [], refused: [] };
	registry.logs.set(owner, created);
	return created;
}

/** Record a registration that did not happen. Never silent: the reason lands in the owner's report. */
export function recordRefusal(owner: string, surface: string, key: string, code: RefusalCode, detail: string): void {
	mutationLog(owner).refused.push({ surface, key, code, detail });
}

/**
 * Install an already validated registration: replace in place or append, count
 * it on its surface, and report the replacement with the key that was reused.
 */
export function installEntry(surface: string, owner: string, id: string, value: unknown): Disposer {
	const registry = shellRegistry();
	const surfaceEntries = surfaceEntriesOf(registry, surface);
	const key = entryKey(owner, id);
	const log = mutationLog(owner);
	if (surfaceEntries.has(key)) log.replaced.push({ surface, key: id });
	const token = Object.freeze({});
	surfaceEntries.set(key, { owner, id, value, token });
	log.accepted.set(surface, (log.accepted.get(surface) ?? 0) + 1);
	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		const current = surfaceEntries.get(key);
		if (current !== undefined && current.token === token) surfaceEntries.delete(key);
	};
}

/**
 * Validate and install one keyed registration. An invalid owner is refused and
 * recorded under the string it asked for: another owner's report is untouched,
 * so one plugin's mistake cannot break the next plugin's shell.
 */
export function setEntry(surface: string, owner: string, id: string, value: unknown): Disposer {
	const ownerIssue = checkOwner(owner);
	if (ownerIssue !== undefined) {
		recordRefusal(owner, surface, id, "invalid-owner", ownerIssue.detail);
		return noop;
	}
	const validId = readId(id);
	if (validId === undefined) {
		recordRefusal(owner, surface, id, "invalid-id", ID_RULE);
		return noop;
	}
	return installEntry(surface, owner, validId, value);
}

/** Every entry on a surface, in registration order, as values no caller can edit. */
export function entriesOf(surface: string): readonly RegistryEntry[] {
	const stored = shellRegistry().entries.get(surface);
	if (stored === undefined) return [];
	return [...stored.values()].map((entry) => ({ owner: entry.owner, id: entry.id, value: entry.value }));
}

function surfaceEntriesOf(registry: ShellApiRegistry, surface: string): Map<string, StoredEntry> {
	const existing = registry.entries.get(surface);
	if (existing !== undefined) return existing;
	const created = new Map<string, StoredEntry>();
	registry.entries.set(surface, created);
	return created;
}

function entryKey(owner: string, id: string): string {
	return JSON.stringify([owner, id]);
}
