// The package's host entry (`./adopt`): attach a host to the contract box.
//
// A host calls `adopt(host)` once and receives, per keyed surface, the `(owner, id)` registrations
// the contract box already holds, through the matching `ShellHost` method. What the host installs is
// its business; this entry only delivers and reports.
//
// Three rules hold here, and each one is a refusal turned into a value:
//
// 1. Nothing throws. A host that declares another contract version, a host that is not an object, a
//    seam read whose property getter throws, a seam that throws for one payload and a box that holds
//    something the contract cannot read are all entries in `AdoptResult.unsupported`, each with one
//    code. A host's mistake must never surface inside a plugin, and a plugin's must never surface
//    inside a host.
// 2. Nothing is guessed. The host declares `contract` and this package compares it with the version
//    it implements; an older or newer host is refused whole instead of half-working.
// 3. No box is replaced. The v2 registry is read through `entriesOf`, never rebuilt. The v1 box
//    (`gentle-pi.contributions/v1`) may have been filled by a foreign copy with nothing but the
//    symbol and a plain `Map`, so it is read through its own adoption path — the `Map` stays, gains
//    the first-wins wrapper, and stays readable — and its payloads are reported, because a v2 seam
//    receives registrations and a v1 contribution is not one.
//
// `adopt()` is a snapshot: it delivers what the box holds at call time. A host that wants a later
// registration calls it again, keeping what it already took. Nothing here is stored on module scope:
// the one attached host lives on `SHELL_HOST`, read at use time, because every inlined copy of this
// package must meet the same host.

import type {
	AdoptedRegistration,
	AdoptResult,
	HostRefusal,
	HostRefusalCode,
	ShellHost,
	ShellHostAdoption,
	ShellHostRegistration,
	ShellHostSurface,
} from "./contract/host.ts";
import { describeValue, isRecord } from "./contract/input.ts";
import { CONTRACT_VERSION, entriesOf } from "./contract/registry.ts";
import { CONTRACT_VERSION as V1_CONTRACT_VERSION, CONTRIBUTIONS } from "./slot.ts";
import { readContributionReport, readContributions } from "./reader.ts";

export type {
	AdoptedRegistration,
	AdoptResult,
	HostRefusal,
	HostRefusalCode,
	ShellHost,
	ShellHostAdoption,
	ShellHostRegistration,
	ShellHostSurface,
} from "./contract/host.ts";

/** Process-wide, versioned key the attached host lives on, reached with `Symbol.for`, not an import. */
export const SHELL_HOST: symbol = Symbol.for("gentle-pi.shell-api/v2/host");

type SymbolHolder = { [key: symbol]: unknown };

/** One seam method of the host, as this entry calls it: the host is the receiver. */
type SeamMethod = (this: ShellHost, registration: ShellHostRegistration) => ShellHostAdoption;

type HostSeamMethod = Exclude<keyof ShellHost, "contract">;

/** Every keyed surface, and the seam method that receives it. The order is the report's order. */
const SEAMS: ReadonlyArray<readonly [ShellHostSurface, HostSeamMethod]> = [
	["rows", "addRows"],
	["sections", "addSection"],
	["pages", "addPage"],
	["card-styles", "addCardStyle"],
	["transforms", "addTransform"],
	["tool-designs", "addToolDesign"],
	["message-designs", "addMessageDesign"],
];

/**
 * Deliver what the contract box holds to a host, and report every payload that could not reach it.
 * The result is a frozen snapshot with a disposer; a second `adopt()` delivers again, because a
 * registration made after the first call has never been seen by the host.
 */
export function adopt(host: ShellHost): AdoptResult {
	const adopted: AdoptedRegistration[] = [];
	const unsupported: HostRefusal[] = [];
	const disposers: Array<() => void> = [];

	const hostIssue = checkHost(host);
	if (hostIssue !== undefined) {
		unsupported.push(hostIssue);
		return resultOf(adopted, unsupported, disposers, host, false);
	}
	attach(host);
	for (const [surface, method] of SEAMS) deliver(host, surface, method, adopted, unsupported, disposers);
	reportLegacyBox(unsupported);
	return resultOf(adopted, unsupported, disposers, host, true);
}

/** The host attached to the contract box, if one is attached and still reads as a host. */
export function getShellHost(): ShellHost | undefined {
	const current = (globalThis as unknown as SymbolHolder)[SHELL_HOST];
	return isRecord(current) ? (current as unknown as ShellHost) : undefined;
}

/** The first rule the host itself breaks, or `undefined` when this package can speak to it. */
function checkHost(host: ShellHost): HostRefusal | undefined {
	if (typeof host !== "object" || host === null) {
		return refusal("host", "", "", "invalid-host", `a host is an object carrying a contract version; this is ${describeValue(host)}`);
	}
	let contract: unknown;
	try {
		contract = host.contract;
	} catch (error) {
		return refusal("host", "", "", "invalid-host", `reading the host's contract version threw: ${message(error)}`);
	}
	if (contract === undefined) {
		return refusal("host", "", "", "invalid-host", `the host declares no contract version, and this package never guesses one; it implements ${CONTRACT_VERSION}`);
	}
	if (contract !== CONTRACT_VERSION) {
		return refusal(
			"host",
			"",
			"",
			"incompatible-contract",
			`the host speaks contract ${String(contract)} and this package implements ${CONTRACT_VERSION}`,
		);
	}
	return undefined;
}

/** Hand one surface's registrations to the host, one payload at a time, and record each outcome. */
function deliver(
	host: ShellHost,
	surface: ShellHostSurface,
	method: HostSeamMethod,
	adopted: AdoptedRegistration[],
	unsupported: HostRefusal[],
	disposers: Array<() => void>,
): void {
	const entries = entriesOf(surface);
	if (entries.length === 0) return;
	const seam = readSeam(host, method);
	for (const entry of entries) {
		if (!isRecord(entry.value)) {
			unsupported.push(
				refusal(
					surface,
					entry.owner,
					entry.id,
					"invalid-payload",
					`the box holds ${describeValue(entry.value)} for this key; a host receives the object the contract stores`,
				),
			);
			continue;
		}
		if (seam.method === undefined) {
			unsupported.push(refusal(surface, entry.owner, entry.id, "no-seam", `the host implements no ${method}()${seam.detail}`));
			continue;
		}
		const registration: ShellHostRegistration = Object.freeze({ surface, owner: entry.owner, id: entry.id, value: entry.value });
		try {
			const disposer = seam.method.call(host, registration);
			if (typeof disposer === "function") disposers.push(disposer);
		} catch (error) {
			unsupported.push(refusal(surface, entry.owner, entry.id, "seam-threw", `${method}() threw for this registration: ${message(error)}`));
			continue;
		}
		adopted.push({ surface, owner: entry.owner, id: entry.id });
	}
}

/**
 * One seam method, read defensively. A host is a trust boundary: a property that is not a function is
 * absent, and a property whose getter throws is absent too — reported as `no-seam` with the reason,
 * never thrown at a host or at a plugin.
 */
function readSeam(host: ShellHost, method: HostSeamMethod): { method?: SeamMethod; detail: string } {
	try {
		const candidate = host[method];
		if (typeof candidate === "function") return { method: candidate as SeamMethod, detail: "" };
	} catch {
		return { detail: ", and reading it threw" };
	}
	return { detail: "" };
}

/**
 * Report the v1 contribution box, without replacing it. A box nobody filled is not created, so a
 * process that never ran a v1 plugin gains nothing from adopting; a box a foreign copy installed as a
 * plain `Map` is adopted by the reader's own path and stays the very same `Map`.
 */
function reportLegacyBox(unsupported: HostRefusal[]): void {
	const existing = (globalThis as unknown as SymbolHolder)[CONTRIBUTIONS];
	if (existing === undefined) return;
	if (!(existing instanceof Map)) {
		unsupported.push(refusal("contributions", "", "", "invalid-payload", `the v1 box holds ${describeValue(existing)}, not a Map; it is left untouched`));
		return;
	}
	const contributions = readContributions();
	const report = readContributionReport();
	// One report per box key: an entry the reader refused is answered by its own code, and an entry it
	// could read is a v1 contribution, which is exactly what this seam cannot deliver.
	const reported = new Set<string>();
	for (const issue of report.skipped) {
		reported.add(issue.id);
		unsupported.push(
			refusal(
				"contributions",
				ownerOf(issue.id),
				issue.id,
				issue.code === "incompatible-contract" ? "incompatible-contract" : "invalid-payload",
				`${issue.code}: ${issue.detail}`,
			),
		);
	}
	for (const entry of contributions) {
		if (reported.has(entry.id)) continue;
		unsupported.push(
			refusal(
				"contributions",
				entry.owner,
				entry.id,
				"incompatible-contract",
				`the v1 box declares contract ${V1_CONTRACT_VERSION} and a host seam receives contract ${CONTRACT_VERSION} registrations; migrate the plugin to createShellApi({ owner })`,
			),
		);
	}
}

/** The owner a v1 key carries (`<owner>.<name>`), or empty when the key cannot name one. */
function ownerOf(key: string): string {
	const separator = key.indexOf(".");
	return separator > 0 ? key.slice(0, separator) : "";
}

function attach(host: ShellHost): void {
	(globalThis as unknown as SymbolHolder)[SHELL_HOST] = host;
}

/** Detach this host, never a host that replaced it. */
function detach(host: ShellHost): void {
	const holder = globalThis as unknown as SymbolHolder;
	if (holder[SHELL_HOST] === host) delete holder[SHELL_HOST];
}

function resultOf(
	adopted: AdoptedRegistration[],
	unsupported: HostRefusal[],
	disposers: Array<() => void>,
	host: ShellHost,
	attached: boolean,
): AdoptResult {
	let disposed = false;
	return Object.freeze({
		adopted: Object.freeze(adopted.map((entry) => Object.freeze(entry))),
		unsupported: Object.freeze(unsupported.map((entry) => Object.freeze(entry))),
		dispose(): void {
			if (disposed) return;
			disposed = true;
			if (attached) detach(host);
			for (const disposer of disposers.splice(0)) {
				try {
					disposer();
				} catch {
					// One broken disposer must not keep the others from running.
				}
			}
		},
	});
}

function refusal(
	surface: ShellHostSurface | "host" | "contributions",
	owner: string,
	id: string,
	code: HostRefusalCode,
	detail: string,
): HostRefusal {
	return { surface, owner, id, code, detail };
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
