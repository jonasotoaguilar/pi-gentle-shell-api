// T4 / S2, S5: a row provider is a function called once per build, on a page it names explicitly.
//
// Three things live here. Registration checks what can be checked without a build (the page reference,
// the provider function, the placement shape) and refuses only what can never work. `buildRows` is a
// pure read of the registry: it calls each provider once, validates every row, orders the blocks and
// coalesces settings, and writes nothing back — so two builds of one state are equal. And the page the
// rows land in is always explicit: `own`, `join { owner, id }` or `host`. A join is resolved from the
// live page list on every build, which is why a joiner registered before its target starts drawing as
// soon as the target registers, with no re-registration.

import { describeValue, isRecord, isText, readField, readFunction } from "./input.ts";
import { registerNamed } from "./names.ts";
import { compareCodeUnits, compareOrdered, sortableOrder } from "./order.ts";
import { checkOwner } from "./owner.ts";
import { checkCategoryPlacement, declarePage, pageExists } from "./pages.ts";
import { ID_RULE, entriesOf, installEntry, noop, readId, recordRefusal } from "./registry.ts";
import type {
	BuiltRow,
	BuiltValue,
	CategoryPlacement,
	Disposer,
	LabelDuplicate,
	PageReference,
	RefusalCode,
	RefusedEntry,
	Row,
	RowBuild,
	RowChoice,
	RowContext,
	RowPlacement,
	RowPreview,
	RowProviderFailure,
	RowProviderInput,
	RowPage,
} from "./types.ts";

/** The keyed surface row providers live on, and the named surface their INTEGRATIONS line is on. */
const ROW_SURFACE = "rows";
const ROW_NAME_SURFACE = "row.name";

const START = "\u0000start";
const END = "\u0000end";

const ROW_PLACEMENT_RULE = 'placement must be "start", "end", or { after: "<row provider id>" }';

/** One stored provider: its owner's declaration, frozen so a later mutation cannot move the build. */
interface StoredProvider {
	readonly owner: string;
	readonly id: string;
	readonly page: RowPage;
	readonly order?: number;
	readonly placement?: RowPlacement;
	rows(ctx: RowContext): readonly Row[];
}

/** One provider's contribution to a build, before the blocks are ordered. */
interface ProviderBlock {
	readonly provider: StoredProvider;
	readonly rows: readonly BuiltRow[];
}

/** A setting line under construction: its values are appended while the block is staged. */
interface ChoiceDraft {
	readonly kind: "choice";
	readonly owner: string;
	readonly provider: string;
	readonly setting: string;
	readonly values: BuiltValue[];
}

/** What a row provider's registration refuses, or the fields the contract can honour. */
type RowPageCheck = { readonly page: RowPage } | { readonly problem: string };
type RowPlacementCheck = { readonly placement: RowPlacement | undefined } | { readonly problem: string };
type ChoiceCheck = { readonly choice: RowChoice } | { readonly problem: string };
type RowCheck =
	| {
			readonly label: string;
			readonly preview: () => RowPreview;
			readonly choice?: RowChoice;
			readonly keyhint?: string;
			readonly action?: () => void | Promise<void>;
			readonly requiresReload?: boolean;
		}
	| { readonly problem: string };

/**
 * Register a row provider and return the disposer that removes it. When the provider declares its own
 * page, that page is reference-counted per declaring provider: a replacement that declares it keeps it,
 * and it is removed with the last provider declaring it. A page declared with `pages.define` keeps the
 * position and title its owner gave it and is never removed by a provider's disposer.
 */
export function registerRows(owner: string, input: RowProviderInput): Disposer {
	const ownerIssue = checkOwner(owner);
	if (ownerIssue !== undefined) {
		recordRefusal(owner, ROW_SURFACE, String(readField(input, "id")), "invalid-owner", ownerIssue.detail);
		return noop;
	}
	const id = readId(readField(input, "id"));
	if (id === undefined) {
		recordRefusal(owner, ROW_SURFACE, String(readField(input, "id")), "invalid-id", ID_RULE);
		return noop;
	}
	const provider = readFunction<(ctx: RowContext) => readonly Row[]>(readField(input, "rows"));
	if (provider === undefined) {
		recordRefusal(owner, ROW_SURFACE, id, "invalid-provider", "`rows` must be a function the shell calls once per build");
		return noop;
	}
	const pageCheck = checkRowPage(readField(input, "page"));
	if ("problem" in pageCheck) {
		recordRefusal(owner, ROW_SURFACE, id, "invalid-page", pageCheck.problem);
		return noop;
	}
	const placementCheck = checkRowPlacement(readField(input, "placement"));
	if ("problem" in placementCheck) {
		recordRefusal(owner, ROW_SURFACE, id, "invalid-placement", placementCheck.problem);
	}
	const categoryPlacement = checkCategoryPlacement(readField(input, "categoryPlacement"));
	const order = sortableOrder(readField(input, "order"));
	const page = pageCheck.page;
	const placement = "problem" in placementCheck ? undefined : placementCheck.placement;

	const stored: StoredProvider = Object.freeze({
		owner,
		id,
		page,
		...(order === undefined ? {} : { order }),
		...(placement === undefined ? {} : { placement }),
		rows: provider,
	});

	const name = readField(input, "name");
	const disposeEntry =
		name === undefined
			? installEntry(ROW_SURFACE, owner, id, stored)
			: registerNamed({
					surface: ROW_SURFACE,
					nameSurface: ROW_NAME_SURFACE,
					owner,
					id,
					name: typeof name === "string" ? name : "",
					value: stored,
				});
	// A refused line name stores nothing, and it must not leave the page it would have declared behind.
	if (providerOf(owner, id) !== stored) return disposeEntry;

	const disposePage = declareOwnPage(owner, id, page, categoryPlacement);
	return () => {
		disposeEntry();
		disposePage();
	};
}

/**
 * The rows of one page, in final draw order. Pure: it reads the registry, calls each provider exactly
 * once, and returns everything it could not honour in the result instead of writing it back.
 */
export function buildRows(pageRef: PageReference, ctx: RowContext): RowBuild {
	const page: PageReference =
		"host" in pageRef ? Object.freeze({ host: pageRef.host }) : Object.freeze({ owner: pageRef.owner, id: pageRef.id });
	const refused: RefusedEntry[] = [];
	const failures: RowProviderFailure[] = [];
	const blocks: ProviderBlock[] = [];

	for (const provider of providersFor(page)) {
		const produced = produceRows(provider, ctx);
		if ("failure" in produced) {
			failures.push(produced.failure);
			// The block still exists, so a follower of a failing provider lands where that provider
			// would have been instead of at the end of the page.
			blocks.push({ provider, rows: [] });
			continue;
		}
		blocks.push({ provider, rows: buildBlock(provider, produced.rows, refused) });
	}

	const ordered = orderBlocks(blocks, refused);
	const rows: readonly BuiltRow[] = Object.freeze(ordered.flatMap((block) => block.rows));
	return Object.freeze({
		page,
		rows,
		refused: Object.freeze(refused),
		failures: Object.freeze(failures),
		duplicates: Object.freeze(labelDuplicates(page, rows)),
	});
}

/**
 * The joins this owner made that currently resolve to nothing, derived from the live page list: the
 * rows are drawn nowhere until the target registers, and the report says so instead of guessing a page.
 */
export function rowIssuesOf(owner: string): readonly RefusedEntry[] {
	const issues: RefusedEntry[] = [];
	for (const provider of providerRecords()) {
		if (provider.owner !== owner) continue;
		if (!("join" in provider.page)) continue;
		const join = provider.page.join;
		if (pageExists(join.owner, join.id)) continue;
		issues.push(
			Object.freeze({
				surface: ROW_SURFACE,
				key: provider.id,
				code: "unresolved-join" as const,
				detail: `join ${JSON.stringify(`${join.owner}/${join.id}`)} is not a registered page, so these rows are drawn nowhere`,
			}),
		);
	}
	return issues;
}

/**
 * Declare the page this provider owns when nobody declared it yet, and never overwrite a richer one.
 * The declaration is counted per provider, so disposing one of two providers pointing at the same
 * page leaves it standing for the other one.
 */
function declareOwnPage(
	owner: string,
	providerId: string,
	page: RowPage,
	category: ReturnType<typeof checkCategoryPlacement>,
): Disposer {
	const own = "own" in page ? page.own : undefined;
	const placement: CategoryPlacement | undefined = "problem" in category ? undefined : category.placement;
	if (own === undefined) {
		if (placement !== undefined || "problem" in category) {
			recordRefusal(
				owner,
				ROW_SURFACE,
				providerId,
				"invalid-category-placement",
				"problem" in category
					? category.problem
					: "a page this owner does not define keeps the position its owner gave it, so the request is ignored",
			);
		}
		return noop;
	}
	if (pageExists(owner, own.id)) {
		if (placement !== undefined || "problem" in category) {
			recordRefusal(
				owner,
				ROW_SURFACE,
				providerId,
				"invalid-category-placement",
				"problem" in category ? category.problem : "this owner already declared the page, so the position it declared stands",
			);
		}
		// The page exists, so this provider adds one reference to it instead of defining its title again:
		// the last reference removes it, and an explicitly defined page is not counted at all.
		return declarePage(owner, { id: own.id, title: own.title });
	}
	return declarePage(owner, { id: own.id, title: own.title, ...(placement === undefined ? {} : { categoryPlacement: placement }) });
}

/** Every provider that draws into this page, in the one order the contract has: `(order, owner, id)`. */
function providersFor(page: PageReference): StoredProvider[] {
	return providerRecords()
		.filter((provider) => drawsInto(provider, page))
		.sort(compareOrdered);
}

function drawsInto(provider: StoredProvider, page: PageReference): boolean {
	const declared = provider.page;
	if ("host" in page) return "host" in declared && declared.host === page.host;
	if ("host" in declared) return false;
	// An `own` provider declares its page, so its own reference is what it draws into even if a page
	// entry was replaced away: a disposer of a replaced registration must never hide live rows.
	if ("own" in declared) return provider.owner === page.owner && declared.own.id === page.id;
	// A join is a reference to a page somebody else declared, so it resolves only while that page exists.
	if (!pageExists(page.owner, page.id)) return false;
	return declared.join.owner === page.owner && declared.join.id === page.id;
}

/** One provider call, isolated: a throw drops exactly its own rows and is reported. */
function produceRows(
	provider: StoredProvider,
	ctx: RowContext,
): { readonly rows: readonly unknown[] } | { readonly failure: RowProviderFailure } {
	try {
		const produced: unknown = provider.rows(ctx);
		if (!Array.isArray(produced)) {
			return { failure: failureOf(provider, "`rows(ctx)` must return an array of rows") };
		}
		const rows: readonly unknown[] = produced;
		return { rows };
	} catch (error) {
		return { failure: failureOf(provider, error instanceof Error ? error.message : String(error)) };
	}
}

function failureOf(provider: StoredProvider, detail: string): RowProviderFailure {
	return Object.freeze({ owner: provider.owner, provider: provider.id, detail });
}

/**
 * Turn one provider's rows into entries: each row is validated, a hidden row is skipped, and a choice
 * row joins the previous entry when it belongs to the same owner and setting. A value already on that
 * entry is refused, because two values reading the same on one switch is unusable.
 */
function buildBlock(provider: StoredProvider, produced: readonly unknown[], refused: RefusedEntry[]): BuiltRow[] {
	const built: BuiltRow[] = [];
	let openChoice: ChoiceDraft | undefined;
	produced.forEach((candidate, index) => {
		const check = checkRow(candidate);
		if ("problem" in check) {
			refused.push(refusal(provider, "invalid-row", `row ${index}: ${check.problem}`));
			return;
		}
		if (!isVisible(candidate)) return;
		const choice = check.choice;
		if (choice === undefined) {
			openChoice = undefined;
			built.push(Object.freeze({
				kind: "row",
				owner: provider.owner,
				provider: provider.id,
				label: check.label,
				preview: check.preview,
				...(check.keyhint === undefined ? {} : { keyhint: check.keyhint }),
				...(check.requiresReload === undefined ? {} : { requiresReload: check.requiresReload }),
				...(check.action === undefined ? {} : { action: check.action }),
			}));
			return;
		}
		if (openChoice !== undefined && openChoice.setting === choice.setting) {
			if (openChoice.values.some((value) => value.value === choice.value)) {
				refused.push(
					refusal(provider, "duplicate-value", `the value ${JSON.stringify(choice.value)} is already on the setting ${JSON.stringify(choice.setting)}`),
				);
				return;
			}
			openChoice.values.push(builtValue(provider.owner, check.label, check.preview, choice, check.action, check.requiresReload));
			return;
		}
		const draft: ChoiceDraft = {
			kind: "choice",
			owner: provider.owner,
			provider: provider.id,
			setting: choice.setting,
			values: [builtValue(provider.owner, check.label, check.preview, choice, check.action, check.requiresReload)],
		};
		openChoice = draft;
		built.push(draft);
	});
	// A setting line is finished here, so it becomes a frozen snapshot like every other entry of a
	// build: a host that paints it cannot edit what the next reader sees.
	return built.map((entry) =>
		entry.kind === "choice" ? Object.freeze({ ...entry, values: Object.freeze([...entry.values]) }) : entry,
	);
}

/** Validate one row and read the fields the build needs; the field that failed is what a report names. */
function checkRow(value: unknown): RowCheck {
	if (!isRecord(value)) return { problem: "a row must be an object" };
	const label = labelText(value["label"]);
	if (label === undefined) return { problem: "`label` must be a non-empty string, or a function returning one" };
	const preview = readFunction<() => RowPreview>(value["preview"]);
	if (preview === undefined) return { problem: "`preview` must be a function returning { title, sample }" };
	const rawChoice = value["choice"];
	let choice: RowChoice | undefined;
	if (rawChoice !== undefined) {
		const check = checkChoice(rawChoice);
		if ("problem" in check) return { problem: check.problem };
		choice = check.choice;
	}
	const rawVisible = value["visible"];
	if (rawVisible !== undefined && typeof rawVisible !== "function") return { problem: "`visible` must be a function returning a boolean" };
	const rawKeyhint = value["keyhint"];
	if (rawKeyhint !== undefined && typeof rawKeyhint !== "string") return { problem: "`keyhint` must be a string" };
	const rawAction = value["action"];
	if (rawAction !== undefined && typeof rawAction !== "function") return { problem: "`action` must be a function" };
	const rawRequiresReload = value["requiresReload"];
	if (rawRequiresReload !== undefined && typeof rawRequiresReload !== "boolean") {
		return { problem: "`requiresReload` must be a boolean" };
	}
	const keyhint = typeof rawKeyhint === "string" ? rawKeyhint : undefined;
	const action = readFunction<() => void | Promise<void>>(rawAction);
	return {
		label,
		preview,
		...(choice === undefined ? {} : { choice }),
		...(keyhint === undefined ? {} : { keyhint }),
		...(action === undefined ? {} : { action }),
		...(rawRequiresReload === true ? { requiresReload: true } : {}),
	};
}

function checkChoice(value: unknown): ChoiceCheck {
	if (!isRecord(value)) return { problem: "`choice` must be an object with `setting`, `value` and `current`" };
	const setting = value["setting"];
	if (!isText(setting)) return { problem: "`choice.setting` must be a non-empty string" };
	const choiceValue = value["value"];
	if (!isText(choiceValue)) return { problem: "`choice.value` must be a non-empty string" };
	const current = readFunction<() => boolean>(value["current"]);
	if (current === undefined) return { problem: "`choice.current` must be a function returning a boolean" };
	const hint = value["hint"];
	if (hint !== undefined && typeof hint !== "string") return { problem: "`choice.hint` must be a string" };
	const applyOnMove = value["applyOnMove"];
	if (applyOnMove !== undefined && typeof applyOnMove !== "boolean") return { problem: "`choice.applyOnMove` must be a boolean" };
	return {
		choice: Object.freeze({
			setting,
			value: choiceValue,
			current,
			...(hint === undefined ? {} : { hint }),
			...(applyOnMove === undefined ? {} : { applyOnMove }),
		}),
	};
}

function builtValue(
	owner: string,
	label: string,
	preview: () => RowPreview,
	choice: RowChoice,
	action: (() => void | Promise<void>) | undefined,
	requiresReload: boolean | undefined,
): BuiltValue {
	return Object.freeze({
		owner,
		label,
		value: choice.value,
		preview,
		current: choice.current,
		...(choice.hint === undefined ? {} : { hint: choice.hint }),
		...(choice.applyOnMove === undefined ? {} : { applyOnMove: choice.applyOnMove }),
		...(requiresReload === undefined ? {} : { requiresReload }),
		// A value the plugin marked pressable keeps its press: the host draws the same row for a sided
		// switch and has nowhere else to learn what pressing it means.
		...(action === undefined ? {} : { action }),
	});
}

/**
 * The row's visible text. A label function is evaluated once per build, so a name that throws or
 * returns something a host cannot print is refused instead of reaching the renderer.
 */
function labelText(label: unknown): string | undefined {
	if (isText(label)) return label;
	if (typeof label !== "function") return undefined;
	try {
		const shown: unknown = Reflect.apply(label, undefined, []);
		return isText(shown) ? shown : undefined;
	} catch {
		return undefined;
	}
}

/** `visible()` is asked once per build; a throw fails closed, so one broken row cannot break the page. */
function isVisible(row: unknown): boolean {
	const visible = readField(row, "visible");
	if (typeof visible !== "function") return true;
	try {
		return Reflect.apply(visible, undefined, []) !== false;
	} catch {
		return false;
	}
}

/**
 * Place each block inside the page: `start` first, a follower right after its anchor, and everything
 * else at the end, all ties broken by `(order, owner, id)`. An anchor that cannot be honoured is
 * reported and the block lands at the end — refusing a provider over a placement costs the user its
 * rows, which is worse than a block in the wrong slot.
 */
function orderBlocks(blocks: readonly ProviderBlock[], refused: RefusedEntry[]): ProviderBlock[] {
	if (blocks.length === 0) return [];
	const byKey = new Map<string, ProviderBlock>();
	const byProviderId = new Map<string, ProviderBlock[]>();
	for (const block of blocks) {
		byKey.set(blockKeyOf(block), block);
		const sameId = byProviderId.get(block.provider.id);
		if (sameId === undefined) byProviderId.set(block.provider.id, [block]);
		else sameId.push(block);
	}

	const anchors = new Map<string, string>();
	for (const block of blocks) {
		const key = blockKeyOf(block);
		const placement = block.provider.placement;
		if (placement === undefined || placement === "end") {
			anchors.set(key, END);
			continue;
		}
		if (placement === "start") {
			anchors.set(key, START);
			continue;
		}
		const candidates = byProviderId.get(placement.after) ?? [];
		const target = candidates.length === 1 ? candidates[0] : undefined;
		if (target === undefined) {
			refused.push(
				refusal(
					block.provider,
					"invalid-placement",
					candidates.length === 0
						? `after ${JSON.stringify(placement.after)} is not a row provider on this page, so this block landed at the end`
						: `after ${JSON.stringify(placement.after)} names more than one provider on this page, so this block landed at the end`,
				),
			);
			anchors.set(key, END);
			continue;
		}
		anchors.set(key, blockKeyOf(target));
	}

	// A block cannot sit after itself: its members go to the end, which is reported instead of losing
	// the rows that asked for the impossible slot.
	for (const key of cycleMembers(blocks, anchors)) {
		const block = byKey.get(key);
		if (block === undefined) continue;
		anchors.set(key, END);
		refused.push(
			refusal(block.provider, "invalid-placement", "the block would sit after itself: a placement cycle falls back to the end"),
		);
	}

	const groups = new Map<string, ProviderBlock[]>();
	for (const block of blocks) {
		const groupKey = anchors.get(blockKeyOf(block)) ?? END;
		const group = groups.get(groupKey);
		if (group === undefined) groups.set(groupKey, [block]);
		else group.push(block);
	}
	for (const group of groups.values()) group.sort((left, right) => compareOrdered(left.provider, right.provider));

	const ordered: ProviderBlock[] = [];
	const emittedBlocks = new Set<string>();
	const visitedGroups = new Set<string>();
	const emit = (groupKey: string): void => {
		if (visitedGroups.has(groupKey)) return;
		visitedGroups.add(groupKey);
		for (const block of groups.get(groupKey) ?? []) {
			const key = blockKeyOf(block);
			if (emittedBlocks.has(key)) continue;
			emittedBlocks.add(key);
			ordered.push(block);
			emit(key);
		}
	};
	emit(START);
	emit(END);
	// Every chain ends in the end group because cycles are gone; this keeps a future anchor shape from
	// silently dropping a block, which is the one failure a collision model cannot have.
	for (const groupKey of [...groups.keys()].sort(compareCodeUnits)) emit(groupKey);
	return ordered;
}

/** The blocks that are part of a placement cycle: A after B after A, or A after itself. */
function cycleMembers(blocks: readonly ProviderBlock[], anchors: ReadonlyMap<string, string>): string[] {
	const settled = new Set<string>();
	const members: string[] = [];
	for (const block of blocks) {
		const chain: string[] = [];
		let current: string | undefined = blockKeyOf(block);
		while (current !== undefined && !settled.has(current)) {
			const repeat = chain.indexOf(current);
			if (repeat !== -1) {
				members.push(...chain.slice(repeat));
				break;
			}
			chain.push(current);
			const anchor = anchors.get(current);
			current = anchor === undefined || anchor === START || anchor === END ? undefined : anchor;
		}
		for (const key of chain) settled.add(key);
	}
	return members;
}

/**
 * The labels two owners both print on this page. Both rows stay — a label is UI text and identity is
 * `(owner, id)` — so naming both owners is the only thing that keeps the duplication from being silent.
 */
function labelDuplicates(page: PageReference, rows: readonly BuiltRow[]): LabelDuplicate[] {
	const ownersByLabel = new Map<string, Set<string>>();
	const claim = (label: string, owner: string): void => {
		const owners = ownersByLabel.get(label);
		if (owners === undefined) ownersByLabel.set(label, new Set([owner]));
		else owners.add(owner);
	};
	for (const row of rows) {
		if (row.kind === "row") claim(row.label, row.owner);
		else for (const value of row.values) claim(value.label, row.owner);
	}
	const duplicates: LabelDuplicate[] = [];
	for (const label of [...ownersByLabel.keys()].sort(compareCodeUnits)) {
		const owners = ownersByLabel.get(label);
		if (owners === undefined || owners.size < 2) continue;
		duplicates.push(Object.freeze({ page, label, owners: Object.freeze([...owners].sort(compareCodeUnits)) }));
	}
	return duplicates;
}

function refusal(provider: StoredProvider, code: RefusalCode, detail: string): RefusedEntry {
	return Object.freeze({ surface: ROW_SURFACE, key: provider.id, code, detail });
}

function blockKeyOf(block: ProviderBlock): string {
	return JSON.stringify([block.provider.owner, block.provider.id]);
}

/** Every stored provider, read without copying the registry into a second source of truth. */
function providerRecords(): StoredProvider[] {
	const providers: StoredProvider[] = [];
	for (const entry of entriesOf(ROW_SURFACE)) {
		if (isStoredProvider(entry.value)) providers.push(entry.value);
	}
	return providers;
}

function providerOf(owner: string, id: string): StoredProvider | undefined {
	const entry = entriesOf(ROW_SURFACE).find((candidate) => candidate.owner === owner && candidate.id === id);
	return entry !== undefined && isStoredProvider(entry.value) ? entry.value : undefined;
}

function isStoredProvider(value: unknown): value is StoredProvider {
	if (!isRecord(value)) return false;
	return isText(value["owner"]) && isText(value["id"]) && typeof value["rows"] === "function" && isRowPage(value["page"]);
}

/** The page reference a registration declares, or the reason it cannot be one. */
function checkRowPage(value: unknown): RowPageCheck {
	if (!isRecord(value)) return { problem: `page must be { own: { id, title } }, { join: { owner, id } } or { host: name }; it is ${describeValue(value)}` };
	const keys = Object.keys(value);
	if (keys.length !== 1) return { problem: "page carries exactly one of `own`, `join` or `host`" };
	const own = value["own"];
	if (own !== undefined) {
		if (!isRecord(own) || !isText(own["id"])) return { problem: "page.own must carry `id`, a non-empty string" };
		if (!isText(own["title"])) return { problem: "page.own must carry `title`, the non-empty page heading" };
		return { page: Object.freeze({ own: Object.freeze({ id: own["id"], title: own["title"] }) }) };
	}
	const join = value["join"];
	if (join !== undefined) {
		if (!isRecord(join) || !isText(join["owner"])) return { problem: "page.join must carry `owner`, the owner that defined the page" };
		if (!isText(join["id"])) return { problem: "page.join must carry `id`, the page id its owner registered" };
		return { page: Object.freeze({ join: Object.freeze({ owner: join["owner"], id: join["id"] }) }) };
	}
	const host = value["host"];
	if (isText(host)) return { page: Object.freeze({ host }) };
	return { problem: "page.host must be the name of a page the host declares" };
}

function isRowPage(value: unknown): value is RowPage {
	const check = checkRowPage(value);
	return !("problem" in check);
}

/** What is wrong with one row `placement`, or the placement the contract can honour. */
function checkRowPlacement(value: unknown): RowPlacementCheck {
	if (value === undefined || value === "start" || value === "end") return { placement: value };
	if (!isRecord(value)) return { problem: `it is ${describeValue(value)}; ${ROW_PLACEMENT_RULE}` };
	const keys = Object.keys(value);
	if (keys.length !== 1 || keys[0] !== "after") {
		return { problem: `an object placement carries exactly one field, \`after\`; ${ROW_PLACEMENT_RULE}` };
	}
	const after = value["after"];
	if (!isText(after)) return { problem: `after is ${describeValue(after)}; ${ROW_PLACEMENT_RULE}` };
	return { placement: Object.freeze({ after }) };
}
