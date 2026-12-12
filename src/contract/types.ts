// The v2 shell api contract's public types. Nothing here has runtime behaviour,
// so the entry can re-export them all without pulling a module in.

/** Removes the registration that returned it. Idempotent: a second call changes nothing. */
export type Disposer = () => void;

/** Why an owner string was refused. Every value names one rule, so a report is actionable. */
export type OwnerIssueCode =
	| "owner-not-a-string"
	| "owner-empty"
	| "owner-too-long"
	| "owner-path-separator"
	| "owner-traversal"
	| "owner-characters"
	| "owner-separator-edge";

/** One failed owner rule: the code a host can switch on and the detail a maintainer reads. */
export interface OwnerIssue {
	readonly code: OwnerIssueCode;
	readonly detail: string;
}

/**
 * Why a registration was refused. `invalid-owner` and `invalid-id` come from the
 * keyed registry, `invalid-name` from a visible-name claim: a registration whose
 * name cannot be read is not stored, because nothing could print it.
 */
export type RefusalCode = "invalid-owner" | "invalid-id" | "invalid-name";

/** One entry the owner re-registered under a key that was already his. */
export interface ReplacedEntry {
	readonly surface: string;
	/** The key inside the surface: an `(owner, id)` id, or a visible name on a named surface. */
	readonly key: string;
}

/** One registration that did not happen, with the rule that refused it. */
export interface RefusedEntry {
	readonly surface: string;
	readonly key: string;
	readonly code: RefusalCode;
	readonly detail: string;
}

/**
 * Two owners producing the same visible name on one surface. `keeper` renders
 * the plain name; `claimant` renders `display`, which carries his owner. Both
 * owners' reports carry the same record: a keeper needs to see that his plain
 * name now collides, and naming the other owner is information, not that
 * owner's entries.
 */
export interface NameConflict {
	readonly surface: string;
	readonly name: string;
	readonly keeper: string;
	readonly claimant: string;
	readonly display: string;
}

/**
 * One owner's diagnostics. `accepted` counts every successful registration per
 * surface (a replacement counts too, and is listed in `replaced`); the report is
 * a frozen snapshot, so a host that paints it cannot edit what the next read sees.
 */
export interface OwnerReport {
	readonly owner: string;
	readonly accepted: Readonly<Record<string, number>>;
	readonly replaced: readonly ReplacedEntry[];
	readonly refused: readonly RefusedEntry[];
	readonly nameConflicts: readonly NameConflict[];
}

/** One stored registration as its owner sees it: the owner, the id and the value. */
export interface RegistryEntry {
	readonly owner: string;
	readonly id: string;
	readonly value: unknown;
}

/** One visible name claimed on a surface, resolved against every other claim on that surface. */
export interface ResolvedName {
	readonly name: string;
	readonly owner: string;
	readonly display: string;
}

/** What a plugin declares once. The library never infers either field. */
export interface ShellApiInput {
	readonly owner: string;
	readonly contract: number;
}

/**
 * The handle a plugin keeps. It carries the declared identity and the read
 * side of the diagnostics; the surfaces it also offers are added by the
 * capability tasks on top of this shape.
 */
export interface ShellApi {
	readonly owner: string;
	readonly contract: number;
	report(): OwnerReport;
}

/**
 * A registration whose visible name is claimed too. `surface` is the keyed
 * surface the entry lives on (`sections`), `nameSurface` the named surface the
 * visible text is claimed on (`section.title`), so the two never share a key space.
 */
export interface NamedRegistration {
	readonly surface: string;
	readonly nameSurface: string;
	readonly owner: string;
	readonly id: string;
	readonly name: string;
	readonly value: unknown;
}
