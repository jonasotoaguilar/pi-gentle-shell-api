// The plugin's entry into the v2 contract: `createShellApi({ owner, contract })`.
//
// The owner is validated here, once, because it is the identity every later
// registration and the owner's store file are built from. The contract is
// declared by the plugin and checked against the one this package implements,
// so a plugin built against a newer contract fails at once instead of halfway
// through a render.

import { nameConflictsOf } from "./names.ts";
import { assertOwner } from "./owner.ts";
import { CONTRACT_VERSION, shellRegistry } from "./registry.ts";
import type { OwnerReport, ReplacedEntry, RefusedEntry, ShellApi, ShellApiInput } from "./types.ts";

/**
 * The handle for one plugin. Two calls with the same owner in one process return
 * two frozen handles over the one registry that lives on the versioned symbol
 * slot, so an inlined bundle evaluating this module twice still writes to the
 * same state. The handle is frozen: a plugin cannot rewrite its own identity.
 */
export function createShellApi(input: ShellApiInput): ShellApi {
	assertOwner(input.owner);
	if (input.contract !== CONTRACT_VERSION) {
		throw new Error(
			`unsupported shell api contract ${String(input.contract)}: this package implements ${CONTRACT_VERSION} (contract-mismatch)`,
		);
	}
	const owner = input.owner;
	return Object.freeze({
		owner,
		contract: CONTRACT_VERSION,
		report: (): OwnerReport => reportOf(owner),
	});
}

/**
 * One owner's diagnostics as a frozen snapshot: a host may paint it and a later
 * registration cannot rewrite what it read. No other owner's registration is
 * copied in, and the name conflicts are derived from the live claim set, so
 * both owners of a collision see the same record as soon as it exists.
 */
export function reportOf(owner: string): OwnerReport {
	const log = shellRegistry().logs.get(owner);
	const accepted: Record<string, number> = {};
	if (log !== undefined) {
		for (const [surface, count] of log.accepted) accepted[surface] = count;
	}
	const replaced: readonly ReplacedEntry[] = Object.freeze((log?.replaced ?? []).map((entry) => Object.freeze({ ...entry })));
	const refused: readonly RefusedEntry[] = Object.freeze((log?.refused ?? []).map((entry) => Object.freeze({ ...entry })));
	const nameConflicts = Object.freeze(nameConflictsOf(owner).map((conflict) => Object.freeze({ ...conflict })));
	return Object.freeze({ owner, accepted: Object.freeze(accepted), replaced, refused, nameConflicts });
}
