// The per-owner store: one JSON file per owner under the shell api's config home.
//
// The original shell api took the file name from a `pluginId` the caller passed
// to `createStore`, so two plugins that picked the same id shared one file and
// overwrote each other's keys in silence. Here the owner is declared once, with
// `createShellApi`, and the file is derived from it: the handle hands a plugin this surface as
// `shell.store`, so no second party can name another owner's file. The owner is re-validated against
// the same rule, because a raw owner handed straight to this module must not escape the directory
// either.
//
// Document shape:
//
// ```json
// { "schemaVersion": 1, "values": { "theme": "dark" } }
// ```
//
// `values` is an envelope, so an owner's key can never collide with
// `schemaVersion`.
//
// A file this module cannot use (invalid JSON, another `schemaVersion`, a
// `values` that is not an object) is reported through `problems()` and reads
// fall back to the caller's default: a broken preference file must cost the
// owner his preferences, never his shell. Reads go to the file on every call, so
// there is no cache a second surface or a second process could miss; a write is
// last-writer-wins between processes, which is what the original did with no
// lock file either, and what this module keeps.

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { isRecord } from "./input.ts";
import { assertOwner } from "./owner.ts";

/** The document schema, an integer so a later shape change can migrate. */
const SCHEMA_VERSION = 1;

/** The env var the original shell api resolved its config home from. */
export const CONFIG_HOME_ENV = "GENTLE_PI_CONFIG_HOME";

/** The directory the shell api owns inside the config home: one file per owner. */
export const STORE_DIRECTORY = "gentle-shell";

/**
 * What the config home is resolved from. Every field is injectable so a caller (and a test) can name
 * the environment it means, and the bridge reuses this one rule instead of carrying a second one.
 */
export interface ConfigHomeInput {
	/** The directory itself. Wins over the environment so a host can hand its own value down. */
	readonly configHome?: string;
	/** Environment to read {@link CONFIG_HOME_ENV} from. Defaults to the live process. */
	readonly env?: Readonly<Record<string, string | undefined>>;
	/** Home directory the default is built from. Defaults to the live user's home. */
	readonly homeDir?: string;
}

/** Why one access to an owner's file could not be honoured. */
export type StoreProblemKind =
	| "invalid-json"
	| "not-an-object"
	| "unsupported-schema-version"
	| "unreadable"
	| "not-serialisable"
	| "write-failed";

/** One failure, as the diagnostics a host paints read it. */
export interface StoreProblem {
	readonly kind: StoreProblemKind;
	/** The key a refused write named; absent for a problem with the file itself. */
	readonly key?: string;
	readonly detail: string;
}

/** Where the config home comes from when the caller names one, for a test or for a host. */
export interface StoreSurfaceOptions {
	/** Resolved config home; wins over `GENTLE_PI_CONFIG_HOME` so the caller can name the directory. */
	readonly configHome?: string;
}

/**
 * One owner's file. Every accessor reads and writes that file only, and nothing
 * here takes an owner name: another owner's keys are not addressable through this
 * handle, by construction.
 */
export interface StoreSurface {
	readonly owner: string;
	/** The resolved file, returned so tests and diagnostics can name what was read. */
	readonly path: string;
	/** The stored value, or `fallback` when the key is absent or the file is unusable. */
	get<T>(key: string, fallback: T): T;
	/** Persist one key atomically. A value that cannot be serialised is refused and reported. */
	set(key: string, value: unknown): void;
	/** Every problem since the last successful write, one record per kind and key, in report order. */
	problems(): readonly StoreProblem[];
}

/**
 * The store for one owner. The owner is checked before any filesystem access, so
 * a hostile string is refused instead of resolving a path outside the directory,
 * and the returned handle carries the owner it was created for.
 */
export function createStoreSurface(owner: string, options: StoreSurfaceOptions = {}): StoreSurface {
	assertOwner(owner);
	const path = storePath(owner, resolveConfigHome({ configHome: options.configHome }));
	// Only diagnostics live in memory: no file content is cached, so a write this
	// process did not make is still visible on the next read.
	const problems: StoreProblem[] = [];

	return {
		owner,
		path,
		get<T>(key: string, fallback: T): T {
			const read = readValues(path);
			if (read.problem !== undefined) {
				record(problems, read.problem);
				return fallback;
			}
			// `Object.hasOwn`, so a key such as `toString` reads as absent instead of inherited.
			return Object.hasOwn(read.values, key) ? (read.values[key] as T) : fallback;
		},
		set(key: string, value: unknown): void {
			// Serialise before touching the disk, so a refused value cannot truncate the file.
			if (!isSerialisable(value)) {
				record(problems, {
					kind: "not-serialisable",
					key,
					detail: "the value does not survive JSON.stringify, so it could not be stored",
				});
				return;
			}
			const read = readValues(path);
			// Only a usable schema-1 document contributes its values. Re-labelling a payload this
			// module could not interpret as schema 1 would be a lie about its format, and a read of
			// that payload already reported why it was not served.
			const document = {
				schemaVersion: SCHEMA_VERSION,
				values: { ...(read.usable ? read.values : {}), [key]: value },
			};
			try {
				writeAtomically(path, `${JSON.stringify(document, null, 2)}\n`);
			} catch (error) {
				record(problems, { kind: "write-failed", key, detail: describe(error) });
				return;
			}
			// The file is usable again, so every recorded problem describes a state that is gone.
			problems.length = 0;
		},
		problems: () => Object.freeze(problems.map((problem) => ({ ...problem }))),
	};
}

/** Counter for the temporary file name only: it keeps two writes in one process apart, and caches nothing. */
let temporaryCounter = 0;

function writeAtomically(path: string, contents: string): void {
	mkdirSync(dirname(path), { recursive: true });
	const temporary = `${path}.${process.pid}.${temporaryCounter++}.tmp`;
	try {
		writeFileSync(temporary, contents, "utf8");
		// Same directory, so the rename stays on one filesystem and is atomic: a reader sees either
		// the old document or the new one, never a half-written file.
		renameSync(temporary, path);
	} catch (error) {
		try {
			unlinkSync(temporary);
		} catch {
			// Already renamed, or never created: nothing to clean up.
		}
		throw error;
	}
}

interface ReadResult {
	readonly values: Record<string, unknown>;
	/** Only a usable `schemaVersion: 1` document hands its values to a write. */
	readonly usable: boolean;
	readonly problem?: StoreProblem;
}

function readValues(path: string): ReadResult {
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch (error) {
		// No file yet is the ordinary first run, not a problem: the store starts empty.
		if (isNotFound(error)) return { values: {}, usable: false };
		return { values: {}, usable: false, problem: { kind: "unreadable", detail: describe(error) } };
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		return { values: {}, usable: false, problem: { kind: "invalid-json", detail: describe(error) } };
	}
	if (!isRecord(parsed)) {
		return { values: {}, usable: false, problem: { kind: "not-an-object", detail: "the document is not a JSON object" } };
	}
	if (parsed.schemaVersion !== SCHEMA_VERSION) {
		return {
			values: {},
			usable: false,
			problem: {
				kind: "unsupported-schema-version",
				detail: `schemaVersion is ${String(parsed.schemaVersion)}, expected ${SCHEMA_VERSION}`,
			},
		};
	}
	if (!isRecord(parsed.values)) {
		return {
			values: {},
			usable: false,
			problem: { kind: "not-an-object", detail: "schemaVersion is 1 but values is not an object" },
		};
	}
	return { values: parsed.values, usable: true };
}

/** One record per kind and key, replaced in place, so repeated reads or the same refusal do not pile up. */
function record(problems: StoreProblem[], problem: StoreProblem): void {
	const index = problems.findIndex((existing) => existing.kind === problem.kind && existing.key === problem.key);
	if (index === -1) problems.push(problem);
	else problems[index] = problem;
}

function isSerialisable(value: unknown): boolean {
	try {
		// A cycle throws here, and a function serialises to `undefined`: neither is a value this
		// store can hand back to its owner unchanged.
		return JSON.stringify(value) !== undefined;
	} catch {
		return false;
	}
}

/**
 * The config home: the injectable option first, then the env var the original shell api read, then
 * the host's default. Only the empty string counts as unset, so a value is used as given.
 */
export function resolveConfigHome(input: ConfigHomeInput = {}): string {
	if (input.configHome !== undefined && input.configHome.length > 0) return input.configHome;
	const fromEnvironment = (input.env ?? process.env)[CONFIG_HOME_ENV];
	if (fromEnvironment !== undefined && fromEnvironment.length > 0) return fromEnvironment;
	return join(input.homeDir ?? homedir(), ".pi", "gentle-ai");
}

/** The directory this package owns inside a resolved config home: one file per owner. */
export function storeDirectory(configHome: string): string {
	return resolve(configHome, STORE_DIRECTORY);
}

function storePath(owner: string, configHome: string): string {
	const directory = storeDirectory(configHome);
	const path = join(directory, `${owner}.json`);
	// Defence in depth over `assertOwner`: the owner is one path segment, so his file is a direct
	// child of the directory even if that rule ever changes.
	if (dirname(path) !== directory) {
		throw new Error(
			`invalid shell api owner ${JSON.stringify(owner)}: it does not resolve to one file in ${directory}`,
		);
	}
	return path;
}

function isNotFound(error: unknown): boolean {
	return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
