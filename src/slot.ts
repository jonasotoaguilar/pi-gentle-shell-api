// The shared contribution box: the versioned `globalThis` slot, its adoption,
// and the `set` wrapper that makes the first contribution for an id win.
//
// A host may evaluate a package copy more than once with `moduleCache: false`,
// so two evaluations never share a module instance; `globalThis[CONTRIBUTIONS]`
// is the only meeting point. The map key is the namespaced contribution id, so a
// foreign package can fill the box with nothing but the symbol and a plain
// `Map`. This module always adopts that `Map`, never replaces it.
//
// Both public entries reach the box through here (`.` through `contribute()`,
// `./reader` through the read functions). `STATE`, `stateOf` and `prepare` stay
// internal: no entry re-exports them.

import type { Contribution, ContributionReport, ContributionReporter } from "./types.ts";

/** The only version this reader accepts. Anything else is skipped, never guessed. */
export const CONTRACT_VERSION = 1;

/** Process-wide, versioned key a plugin reaches with `Symbol.for`, not with an import. */
export const CONTRIBUTIONS = Symbol.for("gentle-pi.contributions/v1");

const STATE = Symbol.for("gentle-pi.contributions/v1/state");

interface ContributionState {
	replaced: Set<string>;
	duplicates: Set<string>;
	report: ContributionReport;
	reporter: ContributionReporter | undefined;
}

type SymbolHolder = { [key: symbol]: unknown };

function emptyReport(): ContributionReport {
	return { skipped: [], replaced: [] };
}

export function stateOf(store: Map<string, Contribution>): ContributionState {
	// SAFETY: prepare() installs exactly one ContributionState under STATE before any reader runs.
	return (store as unknown as SymbolHolder)[STATE] as ContributionState;
}

/**
 * Attach replacement tracking once per process slot. Re-evaluating this module
 * finds the state already present, so a second evaluation never double-wraps
 * `set` or drops the ids a previous evaluation recorded. A set for an id that
 * already holds a contribution is refused outright: the first value stays in
 * the box, so no package can overwrite another package's contribution.
 */
function prepare(store: Map<string, Contribution>): void {
	const state: ContributionState = { replaced: new Set(), duplicates: new Set(), report: emptyReport(), reporter: undefined };
	Object.defineProperty(store, STATE, { value: state, enumerable: false, configurable: true });
	const nativeSet = store.set;
	Object.defineProperty(store, "set", {
		enumerable: false,
		configurable: true,
		value(id: string, contribution: Contribution): Map<string, Contribution> {
			if (store.has(id)) {
				state.replaced.add(id);
				// Re-setting the exact stored entry changed nothing, so it is replaced but not a conflict.
				if (store.get(id) !== contribution) state.duplicates.add(id);
				return store;
			}
			return nativeSet.call(store, id, contribution);
		},
	});
}

/**
 * The contribution box, created on demand. A plain `Map` a foreign package
 * already installed under `CONTRIBUTIONS` is adopted rather than replaced, so
 * the package only needs the symbol.
 */
export function contributionSlot(): Map<string, Contribution> {
	// SAFETY: the symbol index signature is the process-wide slot this module and plugins agree on.
	const holder = globalThis as unknown as SymbolHolder;
	const current = holder[CONTRIBUTIONS];
	const store = current instanceof Map ? (current as Map<string, Contribution>) : new Map<string, Contribution>();
	if (store !== current) holder[CONTRIBUTIONS] = store;
	if (!(STATE in store)) prepare(store);
	return store;
}
