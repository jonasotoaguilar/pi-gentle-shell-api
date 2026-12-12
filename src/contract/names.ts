// The visible-name policy: one rule for every name a human reads.
//
// Two owners may produce the same words on one surface. Refusing the second one
// would delete a working feature because of a string clash, and keeping both
// unchanged prints the same heading twice. The rule is therefore: keep both,
// and render the one that does not own the plain name as `<name> · <owner>`.
//
// Which owner keeps the plain name is decided over the whole claim set sorted by
// `(name, owner)`, never by who claimed first: a reload that changes module
// evaluation order must not move the suffix from one owner to the other. The
// names are compared by code unit, not with `localeCompare`, because a locale
// change must not move the suffix either.
//
// A claim is a count per owner: one owner may register several entries with the
// same visible name (he is updating his own shell, never disambiguated), so
// disposing one of them must not free the name the others still use.

import { checkOwner } from "./owner.ts";
import { installEntry, noop, recordRefusal, shellRegistry } from "./registry.ts";
import type { Disposer, NameConflict, NamedRegistration, ResolvedName } from "./types.ts";

const DISAMBIGUATOR = " · ";

/** The one disambiguator: the visible text plus the owner that claimed the name. */
export function disambiguate(name: string, owner: string): string {
	return `${name}${DISAMBIGUATOR}${owner}`;
}

/** Claim a visible name on one surface. The returned disposer releases this claim, not the name. */
export function claimName(surface: string, owner: string, name: string): Disposer {
	const ownerIssue = checkOwner(owner);
	if (ownerIssue !== undefined) {
		recordRefusal(owner, surface, name, "invalid-owner", ownerIssue.detail);
		return noop;
	}
	const nameIssue = checkName(name);
	if (nameIssue !== undefined) {
		recordRefusal(owner, surface, name, "invalid-name", nameIssue);
		return noop;
	}
	return installClaim(surface, owner, name);
}

/** Release one claim. A release with nothing to release is a no-op, so a doubled dispose is safe. */
export function release(owner: string, surface: string, name: string): void {
	releaseClaim(surface, owner, name);
}

/**
 * Every claim on a surface with its resolved display name, sorted by `(name,
 * owner)`. One row per `(surface, name, owner)`: the number of entries that
 * claim it is not a collision.
 */
export function resolveNames(surface: string): readonly ResolvedName[] {
	const claims = shellRegistry().claims.get(surface);
	if (claims === undefined) return [];
	const resolved: ResolvedName[] = [];
	for (const name of sortedKeys(claims)) {
		const owners = claims.get(name);
		if (owners === undefined) continue;
		sortedKeys(owners).forEach((owner, index) => {
			resolved.push({ name, owner, display: index === 0 ? name : disambiguate(name, owner) });
		});
	}
	return resolved;
}

/** The name this owner's claim renders as, or `undefined` when he claimed no such name. */
export function displayName(surface: string, owner: string, name: string): string | undefined {
	const claim = resolveNames(surface).find((entry) => entry.owner === owner && entry.name === name);
	return claim?.display;
}

/**
 * The conflicts the given owner is part of, derived from the live claim set.
 * Both sides see the same record: the owner that keeps the plain name needs to
 * know his name now collides, and the record names another owner, which is
 * information about the collision, not that owner's entries leaking in.
 *
 * Deriving on read is what makes the outcome order independent: a claim that
 * arrives later can still take the plain name, and both owners are reported then.
 */
export function nameConflictsOf(owner: string): readonly NameConflict[] {
	const registry = shellRegistry();
	const conflicts: NameConflict[] = [];
	for (const surface of sortedKeys(registry.claims)) {
		for (const conflict of conflictsOfSurface(surface)) {
			if (conflict.keeper === owner || conflict.claimant === owner) conflicts.push(conflict);
		}
	}
	return conflicts;
}

/** One record per disambiguated claim on a surface: the pair of owners and the resolved name. */
function conflictsOfSurface(surface: string): readonly NameConflict[] {
	const conflicts: NameConflict[] = [];
	for (const claim of resolveNames(surface)) {
		// The keeper's row is the one that renders the plain name, so it is not a conflict of its own.
		if (claim.display === claim.name) continue;
		const keeper = keeperOf(surface, claim.name);
		if (keeper === undefined) continue;
		conflicts.push({ surface, name: claim.name, keeper, claimant: claim.owner, display: claim.display });
	}
	return conflicts;
}

/**
 * Install one registration together with the visible name it claims. Both are
 * installed together and one disposer removes both, so a capability cannot free
 * the entry and leak the claim (or the other way round).
 */
export function registerNamed(registration: NamedRegistration): Disposer {
	const ownerIssue = checkOwner(registration.owner);
	if (ownerIssue !== undefined) {
		recordRefusal(registration.owner, registration.surface, registration.id, "invalid-owner", ownerIssue.detail);
		return noop;
	}
	const nameIssue = checkName(registration.name);
	if (nameIssue !== undefined) {
		recordRefusal(registration.owner, registration.surface, registration.id, "invalid-name", nameIssue);
		return noop;
	}
	const disposeEntry = installEntry(registration.surface, registration.owner, registration.id, registration.value);
	const disposeName = installClaim(registration.nameSurface, registration.owner, registration.name);
	return () => {
		disposeEntry();
		disposeName();
	};
}

/** Install an already validated claim, counting the owner's entries that claim it. */
export function installClaim(surface: string, owner: string, name: string): Disposer {
	const owners = claimOwners(surface, name);
	owners.set(owner, (owners.get(owner) ?? 0) + 1);
	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		releaseClaim(surface, owner, name);
	};
}

function checkName(name: unknown): string | undefined {
	if (typeof name !== "string" || name.length === 0) return "a visible name must be a non-empty string";
	return undefined;
}

function claimOwners(surface: string, name: string): Map<string, number> {
	const registry = shellRegistry();
	let names = registry.claims.get(surface);
	if (names === undefined) {
		names = new Map();
		registry.claims.set(surface, names);
	}
	const existing = names.get(name);
	if (existing !== undefined) return existing;
	const created = new Map<string, number>();
	names.set(name, created);
	return created;
}

function releaseClaim(surface: string, owner: string, name: string): void {
	const registry = shellRegistry();
	const names = registry.claims.get(surface);
	if (names === undefined) return;
	const owners = names.get(name);
	if (owners === undefined) return;
	const count = owners.get(owner);
	if (count === undefined) return;
	if (count > 1) {
		owners.set(owner, count - 1);
		return;
	}
	owners.delete(owner);
	if (owners.size > 0) return;
	names.delete(name);
	if (names.size === 0) registry.claims.delete(surface);
}

/** The owner that renders the plain name: the first one sorted, so the outcome never depends on claim order. */
function keeperOf(surface: string, name: string): string | undefined {
	const owners = shellRegistry().claims.get(surface)?.get(name);
	if (owners === undefined) return undefined;
	return sortedKeys(owners).at(0);
}

/** Sorted by code unit, so `localeCompare` cannot make the display name depend on the host locale. */
function sortedKeys<K, V>(map: Map<K, V>): K[] {
	return [...map.keys()].sort((left, right) => {
		const a = String(left);
		const b = String(right);
		return a < b ? -1 : a > b ? 1 : 0;
	});
}
