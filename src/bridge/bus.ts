// The bridge bus: an ADAPTER over the v2 contract registry, plus the state only the host side keeps.
//
// The v2 registry is `src/contract/registry.ts` (one `Symbol.for` slot, `(owner, id)` keys). The
// oracle's `lib/shell-api/bus.ts` WAS that registry, so this module does not copy it: it exposes the
// names the later bridge units import, implemented on top of the contract. Names the contract already
// owns are deliberately absent rather than wrapped twice:
//
// | oracle name                                  | v2 home                                             |
// | -------------------------------------------- | --------------------------------------------------- |
// | `registerRows`, `registerSection`,            | the contract's surfaces — a plugin registers through |
// | `registerCardStyle`, `registerTransform`      | `createShellApi({ owner })`                          |
// | `assertRegistrationId` (a throw)              | the contract refuses and RECORDS instead of throwing |
// | `snapshotProviders`                           | here, as a projection of the rows surface            |
// | `snapshotSections`                            | `renderSections(ctx)`, re-exported here              |
// | `snapshotCardStyles`                          | here, a projection of the card-styles surface        |
// | `snapshotTransforms`                          | here, a projection of the transforms surface         |
// | `resolveSectionPlacements`                    | the contract resolves placements inside its render   |
// | `resolveRowPlacements`, `rowPlacementLandingText`, `getRowPlacementRejections` | the contract's `buildRows` orders blocks and reports every refused placement in `RowBuild.refused` |
// | `recordObservedHostCategories`, `recordRowPlacementLandings` | here, on a `Symbol.for` slot (host-side state) |
// | `RAIL_PARTS`                                  | `src/contract/sections.ts`                           |
//
// Stable surface for the later units (T15-T24): `SHELL_API_ROWS_OWNER`,
// `registerShellApiRows`, `snapshotProviders`, `BridgeRowProvider`, `snapshotOwners`,
// `BridgeOwner`, `BridgeOwnerName`, `snapshotSections`, `snapshotCardStyles`, `snapshotTransforms`,
// `recordObservedHostCategories`, `getObservedHostCategories`, `recordRowPlacementLandings`,
// `getRowPlacementLandings`, `RowPlacementLandingRecord`, `resetBridgeBusStateForTests`.
//
// The package's OWN rows (the `Sections` line, the card-style line, a design line) are registered under
// `SHELL_API_ROWS_OWNER`, never a plugin's owner: the identity is what keeps them replaceable by the
// package alone.

import { isRecord, isText, readFunction, readField } from "../contract/input.ts";
import { resolveNames } from "../contract/names.ts";
import { compareCodeUnits, compareOrdered } from "../contract/order.ts";
import { entriesOf, shellRegistry } from "../contract/registry.ts";
import { registerRows } from "../contract/rows.ts";
import { renderSections } from "../contract/sections.ts";
import { reportOf } from "../contract/shell.ts";
import type {
	CardStyle,
	CardStyleContext,
	CardStyleLineContext,
	Disposer,
	OwnerReport,
	RenderedSection,
	Row,
	RowContext,
	RowPage,
	RowPlacement,
	RowProviderInput,
	SectionContext,
	Transform,
} from "../contract/types.ts";

/**
 * The owner the package's own rows register under. One fixed string, because these rows are the
 * package's plumbing: a plugin that used it would replace a working line instead of adding one.
 */
export const SHELL_API_ROWS_OWNER = "gentle-shell-api";

/** The surface keys the contract stores each registration on. */
const ROWS_SURFACE = "rows";
const CARD_STYLE_SURFACE = "card-styles";
const TRANSFORM_SURFACE = "transforms";

/** One provider as the host side reads it: the declaration plus the identity every build needs. */
export interface BridgeRowProvider {
	readonly owner: string;
	readonly id: string;
	readonly name?: string;
	readonly page: RowPage;
	readonly order?: number;
	readonly placement?: RowPlacement;
	rows(ctx: RowContext): readonly Row[];
}

/**
 * Register one of the package's own row providers. Same store and same rules as a plugin's, without
 * asking the caller for an owner it does not choose.
 */
export function registerShellApiRows(input: RowProviderInput): Disposer {
	return registerRows(SHELL_API_ROWS_OWNER, input);
}

/**
 * Every registered provider, in the contract's one order — `(order, owner, id)`, never load order —
 * as a stable copy. A value the registry holds that is not a provider shape is skipped rather than
 * trusted: the slot is shared with every evaluated copy of the package.
 */
export function snapshotProviders(): readonly BridgeRowProvider[] {
	const providers: BridgeRowProvider[] = [];
	for (const entry of entriesOf(ROWS_SURFACE)) {
		const provider = readProvider(entry.value);
		if (provider !== undefined) providers.push(provider);
	}
	return providers.sort(compareOrdered);
}

/**
 * The contract's NAMED surfaces that carry a plugin's INTEGRATIONS line name. The literals are spelled
 * here because those modules keep them private (`src/contract/rows.ts`, `sections.ts`,
 * `card-styles.ts`, `transforms.ts`), and the line is the host's reader of exactly those claims.
 */
const OWNER_NAME_SURFACES: readonly string[] = ["row.name", "section.name", "card-style.name", "transform.name"];

/** The visible name an owner declared for its INTEGRATIONS line, and where it declared it. */
export interface BridgeOwnerName {
	/** The text exactly as the owner wrote it; the one disambiguator is applied by the line, not here. */
	readonly name: string;
	/** The named surface that declared it, for diagnostics: `row.name`, `section.name`, … */
	readonly surface: string;
}

/** One owner as the host side reads it: its declared line name and its live diagnostics. */
export interface BridgeOwner {
	readonly owner: string;
	/** The name the owner declared, or absent when it declared none and the host derives one. */
	readonly name?: BridgeOwnerName;
	/** The contract's own report: accepted, replaced, refused and name conflicts. */
	readonly report: OwnerReport;
}

/**
 * Every owner this process has heard from, sorted by owner (code units, never a locale), so a footer
 * cannot depend on which plugin Pi loaded first. An owner is discovered from the contract's own
 * mutation log, which records a refusal as well as an acceptance: a plugin whose only registration was
 * refused is still one line, and it is the one that must be told why.
 */
export function snapshotOwners(): readonly BridgeOwner[] {
	const owners: BridgeOwner[] = [];
	for (const owner of ownerNames()) {
		const name = declaredNameOf(owner);
		owners.push({ owner, ...(name === undefined ? {} : { name }), report: reportOf(owner) });
	}
	return owners.sort((left, right) => compareCodeUnits(left.owner, right.owner));
}

/** The owner strings the registry has a log for; anything that is not a string is not an owner. */
function ownerNames(): string[] {
	const names: string[] = [];
	for (const owner of shellRegistry().logs.keys()) {
		if (typeof owner === "string") names.push(owner);
	}
	return names;
}

/**
 * The name one owner declared, or `undefined` when it declared none. An owner may name itself on any
 * named surface, and may even declare two different names; the first by code unit wins EVERY time, so
 * two reads of one registry agree and a reload that reorders registrations cannot rename the row.
 */
function declaredNameOf(owner: string): BridgeOwnerName | undefined {
	const claims: BridgeOwnerName[] = [];
	for (const surface of OWNER_NAME_SURFACES) {
		for (const claim of resolveNames(surface)) {
			if (claim.owner === owner) claims.push({ name: claim.name, surface });
		}
	}
	if (claims.length === 0) return undefined;
	return claims.sort(
		(left, right) => compareCodeUnits(left.name, right.name) || compareCodeUnits(left.surface, right.surface),
	)[0];
}

/** Every section a host may paint, in draw order, with its labels and body already resolved. */
export function snapshotSections(ctx: SectionContext): readonly RenderedSection[] {
	return renderSections(ctx);
}

/** Every registered card style, in `(order, owner, id)` order, as a stable copy. */
export function snapshotCardStyles(): readonly CardStyle[] {
	const styles: CardStyle[] = [];
	for (const entry of entriesOf(CARD_STYLE_SURFACE)) {
		const style = readCardStyle(entry.value);
		if (style !== undefined) styles.push(style);
	}
	return styles.sort(compareOrdered);
}

/** Every registered transform, in `(order, owner, id)` order, as a stable copy. */
export function snapshotTransforms(): readonly Transform[] {
	const transforms: Transform[] = [];
	for (const entry of entriesOf(TRANSFORM_SURFACE)) {
		const transform = readTransform(entry.value);
		if (transform !== undefined) transforms.push(transform);
	}
	return transforms.sort(compareOrdered);
}

// ---------------------------------------------------------------------------------------------
// Host-side observation state
// ---------------------------------------------------------------------------------------------

/**
 * Where one provider block REALLY landed in the last menu build, not where it asked to sit. This is
 * the host's own observation: the contract decides the order and reports what it refused, while the
 * build that inserts rows into the host's array records what the user saw.
 */
export interface RowPlacementLandingRecord {
	owner: string;
	providerId: string;
	/** The page the block landed in. */
	page: string;
	/** The request as a person reads it: `start`, `end`, `after "acme.news"`. */
	requested: string;
	/** The real landing: `start`, `end`, `after "acme.news"`. */
	landed: string;
	/** Why it is not where it asked to be; absent when the request was honoured. */
	reason?: string;
}

interface BridgeBusState {
	/** The host's own page names as the last build observed them. */
	observedHostCategories?: readonly string[];
	/** The ACTUAL landing each provider got in the last build. */
	rowPlacementLandings: readonly RowPlacementLandingRecord[];
}

/** Process-wide, versioned slot: a second evaluated copy must read the same observations. */
const BRIDGE_BUS_KEY: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/bus");

function bridgeBusHost(): Record<symbol, BridgeBusState | undefined> {
	return globalThis as unknown as Record<symbol, BridgeBusState | undefined>;
}

function bridgeBusState(): BridgeBusState {
	const host = bridgeBusHost();
	const existing = host[BRIDGE_BUS_KEY];
	if (existing !== undefined && Array.isArray(existing.rowPlacementLandings)) return existing;
	const created: BridgeBusState = { rowPlacementLandings: [] };
	host[BRIDGE_BUS_KEY] = created;
	return created;
}

/** Record the host's own page names as this build observed them. */
export function recordObservedHostCategories(categories: readonly string[]): void {
	bridgeBusState().observedHostCategories = categories.filter((entry): entry is string => typeof entry === "string");
}

/** The host's page names from the last build, or `undefined` when no build has observed any. A copy. */
export function getObservedHostCategories(): string[] | undefined {
	const observed = bridgeBusState().observedHostCategories;
	return observed === undefined ? undefined : [...observed];
}

/** Record the ACTUAL landings of one build, so a report never repeats a skipped plan. */
export function recordRowPlacementLandings(landings: readonly RowPlacementLandingRecord[]): void {
	bridgeBusState().rowPlacementLandings = landings.map((landing) => ({ ...landing }));
}

/** The landings of the last build. A fresh copy. */
export function getRowPlacementLandings(): RowPlacementLandingRecord[] {
	return bridgeBusState().rowPlacementLandings.map((landing) => ({ ...landing }));
}

/** Test-only seam: forget the observations, never the contract's registrations. */
export function resetBridgeBusStateForTests(): void {
	delete bridgeBusHost()[BRIDGE_BUS_KEY];
}

// ---------------------------------------------------------------------------------------------
// Reading a stored registration defensively
// ---------------------------------------------------------------------------------------------

function readProvider(value: unknown): BridgeRowProvider | undefined {
	if (!isRecord(value)) return undefined;
	if (!isText(value["owner"]) || !isText(value["id"])) return undefined;
	const rows = readFunction<(ctx: RowContext) => readonly Row[]>(value["rows"]);
	const page = readPage(value["page"]);
	if (rows === undefined || page === undefined) return undefined;
	const order = readField(value, "order");
	const placement = readPlacement(value["placement"]);
	const name = value["name"];
	return {
		owner: value["owner"],
		id: value["id"],
		...(isText(name) ? { name } : {}),
		page,
		...(typeof order === "number" && Number.isFinite(order) ? { order } : {}),
		...(placement === undefined ? {} : { placement }),
		rows,
	};
}

/** The page reference a registration declared, or `undefined` when the value is not one. */
function readPage(value: unknown): RowPage | undefined {
	if (!isRecord(value)) return undefined;
	const keys = Object.keys(value);
	if (keys.length !== 1) return undefined;
	const own = value["own"];
	if (isRecord(own) && isText(own["id"]) && isText(own["title"])) {
		return { own: { id: own["id"], title: own["title"] } };
	}
	const join = value["join"];
	if (isRecord(join) && isText(join["owner"]) && isText(join["id"])) {
		return { join: { owner: join["owner"], id: join["id"] } };
	}
	const host = value["host"];
	if (isText(host)) return { host };
	return undefined;
}

function readPlacement(value: unknown): RowPlacement | undefined {
	if (value === "start" || value === "end") return value;
	if (!isRecord(value)) return undefined;
	const after = value["after"];
	return isText(after) ? { after } : undefined;
}

function readCardStyle(value: unknown): CardStyle | undefined {
	if (!isRecord(value)) return undefined;
	const owner = value["owner"];
	const id = value["id"];
	const label = value["label"];
	const frame = readFrame(value["frame"]);
	if (!isText(owner) || !isText(id) || !isText(label) || frame === undefined) return undefined;
	const rowLabel = value["rowLabel"];
	const name = value["name"];
	const order = value["order"];
	return {
		owner,
		id,
		label,
		...(isText(rowLabel) ? { rowLabel } : {}),
		...(isText(name) ? { name } : {}),
		...(typeof order === "number" && Number.isFinite(order) ? { order } : {}),
		frame,
	};
}

/**
 * The frame callbacks a style declared, in the contract's own terms: EACH ONE IS OPTIONAL ON ITS OWN.
 *
 * A `line`-only style is a style (`CardStyleFrame`), so requiring all three here would drop a value the
 * contract still lists on the style line — the value would be unreachable and unselectable. What is
 * NOT weakened is a declared callback that is not a function: the slot is shared with every evaluated
 * copy of the package, so a value the contract would have refused is dropped here instead of trusted.
 * A frame declaring none of the three paints nothing and is not a style either.
 */
function readFrame(value: unknown): CardStyle["frame"] | undefined {
	if (!isRecord(value)) return undefined;
	const top = readPhase<CardStyleContext>(value, "top");
	const line = readPhase<CardStyleLineContext>(value, "line");
	const bottom = readPhase<CardStyleContext>(value, "bottom");
	if (top === false || line === false || bottom === false) return undefined;
	if (top === undefined && line === undefined && bottom === undefined) return undefined;
	return {
		...(top === undefined ? {} : { top }),
		...(line === undefined ? {} : { line }),
		...(bottom === undefined ? {} : { bottom }),
	};
}

/**
 * One frame phase: the declared callback, `undefined` when nothing was declared, or `false` when
 * something was declared that cannot be called.
 */
function readPhase<Ctx>(source: Record<string, unknown>, phase: string): ((ctx: Ctx) => string) | false | undefined {
	const declared = source[phase];
	if (declared === undefined) return undefined;
	return readFunction<(ctx: Ctx) => string>(declared) ?? false;
}

function readTransform(value: unknown): Transform | undefined {
	if (!isRecord(value)) return undefined;
	const owner = value["owner"];
	const id = value["id"];
	const transform = readFunction<Transform["transform"]>(value["transform"]);
	if (!isText(owner) || !isText(id) || transform === undefined) return undefined;
	const name = value["name"];
	const order = value["order"];
	return {
		owner,
		id,
		...(isText(name) ? { name } : {}),
		...(typeof order === "number" && Number.isFinite(order) ? { order } : {}),
		transform,
	};
}
