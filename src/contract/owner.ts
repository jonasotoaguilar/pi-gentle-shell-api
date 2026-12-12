// The owner string: the plugin's declared identity, validated once here.
//
// The same string names the owner's store file and his report, so it may not
// carry a path separator, a traversal or a character that would need escaping.
// The rule is defined once and reused, so the store (T6) and the registry cannot
// disagree about what a valid owner is.

import type { OwnerIssue } from "./types.ts";

/** Longest owner accepted: the store file name and the report key grow with it. */
export const MAX_OWNER_LENGTH = 64;

const OWNER_CHARACTERS = /^[a-z0-9._-]+$/;
const SEPARATORS = [".", "-", "_"];

/**
 * The first rule the owner breaks, or `undefined` when it is valid. The checks
 * run from the most specific to the most general, so a path separator is
 * reported as one instead of as a forbidden character.
 */
export function checkOwner(owner: unknown): OwnerIssue | undefined {
	if (typeof owner !== "string") return { code: "owner-not-a-string", detail: "the owner must be a string" };
	if (owner.length === 0) return { code: "owner-empty", detail: "the owner must not be empty" };
	if (owner.length > MAX_OWNER_LENGTH) {
		return { code: "owner-too-long", detail: `the owner is ${owner.length} characters and the limit is ${MAX_OWNER_LENGTH}` };
	}
	if (owner.includes("/") || owner.includes("\\")) {
		return { code: "owner-path-separator", detail: "the owner must not contain a path separator, so it can never address another owner's file" };
	}
	if (owner.includes("..")) return { code: "owner-traversal", detail: "the owner must not contain '..'" };
	if (!OWNER_CHARACTERS.test(owner)) {
		return { code: "owner-characters", detail: "the owner may contain only lowercase letters, digits, '.', '-' and '_'" };
	}
	for (const separator of SEPARATORS) {
		if (owner.startsWith(separator) || owner.endsWith(separator)) {
			return { code: "owner-separator-edge", detail: "the owner must not start or end with a separator" };
		}
	}
	return undefined;
}

/** Refuse an invalid owner by throwing: `createShellApi` has nothing to register against. */
export function assertOwner(owner: unknown): asserts owner is string {
	const issue = checkOwner(owner);
	if (issue !== undefined) {
		throw new Error(`invalid shell api owner ${JSON.stringify(String(owner))}: ${issue.detail} (${issue.code})`);
	}
}
