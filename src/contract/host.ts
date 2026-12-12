// The host seam: the smallest set of methods a host implements to receive what this package produces.
//
// The library is inlined into each plugin's bundle and cannot patch the host, so everything the host
// owns — the customize panel, the rail, the card and the tool/message renderers — stays behind this
// one shape. A plugin never implements it and a host never registers through it: `./adopt` delivers
// the contract box's registrations to these methods, keyed `(owner, id)`, and a host that leaves a
// method out loses only the feature it cannot paint, which its result reports out loud.
//
// Nothing here has runtime behaviour, so the contract entry re-exports every type without pulling a
// module in. `ShellHostRegistration.value` is deliberately opaque: the stored declaration is the
// contract's own internal shape, and what a host paints from is the contract's projections —
// `buildRows`, `renderSections`, `resolvePages`, `cardStyleValues`, `resolveCardStyleSelection`,
// `applyTransforms`, `toolDesignLines`, `messageDesignLines` — never a second copy of that shape.

import type { Disposer } from "./types.ts";

/**
 * The keyed surfaces a host may receive, spelled exactly as the registry stores them. The named
 * surfaces (`row.name`, `section.title`, …) are the visible-name policy's bookkeeping, never a
 * registration a host paints.
 */
export type ShellHostSurface =
	| "rows"
	| "sections"
	| "pages"
	| "card-styles"
	| "transforms"
	| "tool-designs"
	| "message-designs";

/**
 * One registration as a host receives it: the surface, the `(owner, id)` key the contract stores it
 * under, and the frozen declaration. The pair is the identity, so a host keying its own bookkeeping
 * by it can never merge two owners' work.
 */
export interface ShellHostRegistration {
	readonly surface: ShellHostSurface;
	readonly owner: string;
	readonly id: string;
	readonly value: unknown;
}

/** What a seam method may answer: a disposer that undoes the registration, or nothing. */
export type ShellHostAdoption = Disposer | void;

/**
 * The seam a host implements. Every method is optional on purpose: a host without a rail simply
 * leaves `addSection` out, and the payloads it cannot take come back as reported refusals instead of
 * a capability that silently never appears.
 *
 * `contract` is required: the plugin side declares its version (`createShellApi`) and never guesses,
 * so the host side cannot guess either. A host built against another version is refused whole.
 */
export interface ShellHost {
	/** The contract version the host speaks, checked once against the one this package implements. */
	readonly contract: number;
	/** Receive one row provider: the host builds its rows with `buildRows(page, ctx)` on every frame. */
	addRows?(registration: ShellHostRegistration): ShellHostAdoption;
	/** Receive one rail card descriptor: the host paints it, this package never draws it. */
	addSection?(registration: ShellHostRegistration): ShellHostAdoption;
	/** Receive one page an owner defined; a host's own pages are never created here. */
	addPage?(registration: ShellHostRegistration): ShellHostAdoption;
	/** Receive one card style: chrome around a card the host already measured and drew. */
	addCardStyle?(registration: ShellHostRegistration): ShellHostAdoption;
	/** Receive one transform: one step of the one ordered pass over the host's lines. */
	addTransform?(registration: ShellHostRegistration): ShellHostAdoption;
	/** Receive one tool design, which answers for the card line of the tool it claims. */
	addToolDesign?(registration: ShellHostRegistration): ShellHostAdoption;
	/** Receive one message design, which answers for the custom type it claims. */
	addMessageDesign?(registration: ShellHostRegistration): ShellHostAdoption;
}

/**
 * Why a payload never reached the host. Every value names one rule, so a host can switch on the code
 * and a maintainer can read the detail:
 *
 * - `incompatible-contract` — the host, or a payload in the old box, declares a contract version this
 *   package does not implement;
 * - `invalid-host` — there is no host object, or its own version could not be read;
 * - `invalid-payload` — the box holds something the contract cannot read as a registration;
 * - `no-seam` — the host implements no method for that surface (a throwing property read included);
 * - `seam-threw` — the host's method threw for that one payload, and the rest still went through.
 */
export type HostRefusalCode = "incompatible-contract" | "invalid-host" | "invalid-payload" | "no-seam" | "seam-threw";

/** One payload that did not reach the host, and the rule that stopped it. */
export interface HostRefusal {
	/** The surface it was registered on, `host` for a refusal about the host itself, or `contributions` for the old box. */
	readonly surface: ShellHostSurface | "host" | "contributions";
	/** The owner, empty when the payload could not name one. */
	readonly owner: string;
	/** The id, or the old box's key. Empty for a refusal about the host itself. */
	readonly id: string;
	readonly code: HostRefusalCode;
	readonly detail: string;
}

/** One registration that did reach the host, so a report can count what was delivered. */
export interface AdoptedRegistration {
	readonly surface: ShellHostSurface;
	readonly owner: string;
	readonly id: string;
}

/** What one `adopt()` did: what was delivered, what could not be, and how to undo the delivery. */
export interface AdoptResult {
	readonly adopted: readonly AdoptedRegistration[];
	readonly unsupported: readonly HostRefusal[];
	/** Undo every registration the host accepted and detach it; idempotent, and a throwing disposer is swallowed. */
	dispose(): void;
}
