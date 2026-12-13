// T3 / S2, S5: a page is an owned registration, and its position is declared data.
//
// A page two plugins want must never become one shared page chosen by a string. Identity is
// `(owner, id)`, so two owners defining `customize` keep two pages, and their titles go through the
// name policy: the later one reads `<title> · <owner>` and both owners' reports name the collision.
//
// Every ordering is `(order, owner, id)` (`./order.ts`), so a reload that changes module evaluation
// order cannot move a page. `categoryPlacement` is an owned reference, never a page title, for the
// same reason a `join` is: a title is exactly the string two owners can share by accident.

import { describeValue, isRecord, isText, readField } from "./input.ts";
import { displayName, registerNamed, release } from "./names.ts";
import { compareCodeUnits, compareOrdered, sortableOrder } from "./order.ts";
import { ID_RULE, entriesOf, noop, readId, recordRefusal } from "./registry.ts";
import type {
	CategoryPlacement,
	Disposer,
	HostPageAnchor,
	PageInput,
	PageJoin,
	RefusedEntry,
	ResolvedPage,
} from "./types.ts";

/** The keyed surface page definitions live on, and the named surface their titles are claimed on. */
const PAGE_SURFACE = "pages";
const PAGE_TITLE_SURFACE = "page.title";

/** The group a page with no honoured anchor lands in: after every page that names one. */
const END = "\u0000end";

const CATEGORY_PLACEMENT_RULE =
	'categoryPlacement must be "end", { after: { owner: "<owner>", id: "<page id>" } } or ' +
	'{ after: { host: "<host page>" } }';

/** One stored page definition: the owner's own words, never another owner's. */
interface StoredPage {
	readonly owner: string;
	readonly id: string;
	readonly title: string;
	readonly order?: number;
	readonly categoryPlacement?: CategoryPlacement;
	/**
	 * Present only on a page a row provider declared with `page.own`. A page this owner `define`d has
	 * none, and that absence is the rule: only a provider-declared page follows provider lifetime.
	 */
	readonly declaration?: PageDeclaration;
}

/**
 * The live record of the row providers that declared one implicit page. It lives inside the page entry
 * because the registry is the one state the whole process shares, and it is a count of declarations
 * rather than a copy of the providers, so it can never disagree with them: each declarer's disposer
 * removes its own reference, and the page leaves with the last one.
 */
interface PageDeclaration {
	/** Row providers still declaring this page. Mutable on purpose: the page entry is frozen, its count is not. */
	count: number;
	/** The disposer of the entry that installed the page, so the last declarer can remove it. */
	remove: Disposer;
}

/** What one install produced: the entry's disposer, and the stored page unless the name policy refused it. */
interface PageInstall {
	readonly dispose: Disposer;
	readonly page: StoredPage | undefined;
}

/** One page whose `categoryPlacement` could not be honoured, and why. */
interface PageLandingIssue {
	readonly page: StoredPage;
	readonly detail: string;
}

interface PagePlan {
	/** The page list in draw order, with the titles a host prints. */
	readonly ordered: readonly ResolvedPage[];
	/** Every page that landed somewhere other than where it asked to sit. */
	readonly issues: readonly PageLandingIssue[];
}

/**
 * Define a page, or replace the one this owner already declared under the same id. The replacement
 * keeps its position (the registry key is `(owner, id)`) and releases the title it no longer claims,
 * so a renamed page cannot leave a phantom collision behind.
 */
export function definePage(owner: string, input: PageInput): Disposer {
	return installPage(owner, input, undefined).dispose;
}

/**
 * Declare the implicit page an `own` row provider points at, counting that provider as one of its
 * declarers. The page is shared by every provider of the same owner that points at it, and it is
 * removed only when the last of them is gone.
 *
 * A page this owner already declared keeps the title and position its declaration gave it, so a
 * provider never overwrites a richer declaration. The returned disposer removes this one declaration
 * and nothing a later registration declared: a stale disposer of a replaced provider therefore cannot
 * drop the page its replacement still draws into.
 */
export function declarePage(owner: string, input: PageInput): Disposer {
	const id = readId(readField(input, "id"));
	const existing = id === undefined ? undefined : pageOf(owner, id);
	if (existing !== undefined) {
		const declaration = existing.declaration;
		// An explicit `pages.define` owns its entry: this provider only draws into the page, so there is
		// no provider reference to count and none to release.
		if (declaration === undefined) return noop;
		declaration.count += 1;
		return declarationDisposer(owner, existing, declaration);
	}
	const declaration: PageDeclaration = { count: 1, remove: noop };
	const installed = installPage(owner, input, declaration);
	if (installed.page === undefined) return installed.dispose;
	declaration.remove = installed.dispose;
	return declarationDisposer(owner, installed.page, declaration);
}

/** One provider's reference to an implicit page: release it, and remove the page with the last one. */
function declarationDisposer(owner: string, page: StoredPage, declaration: PageDeclaration): Disposer {
	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		declaration.count -= 1;
		if (declaration.count > 0) return;
		// The page follows provider lifetime only while it is still the implicit page this reference was
		// counted against: a `pages.define` replaced the entry with one of its own, and an explicitly
		// defined page is never removed by a provider's disposer.
		if (pageOf(owner, page.id) !== page) return;
		declaration.remove();
	};
}

/** Install one page entry, explicit or implicit, through the boundary that owns its title claim. */
function installPage(owner: string, input: PageInput, declaration: PageDeclaration | undefined): PageInstall {
	const id = readId(readField(input, "id"));
	if (id === undefined) {
		recordRefusal(owner, PAGE_SURFACE, String(readField(input, "id")), "invalid-id", ID_RULE);
		return { dispose: noop, page: undefined };
	}
	// A title that is not text becomes the empty name the name policy refuses, so the rule for a
	// visible name is stated in one place instead of twice.
	const title = readField(input, "title");
	const name = typeof title === "string" ? title : "";
	const check = checkCategoryPlacement(readField(input, "categoryPlacement"));
	const placement = "problem" in check ? undefined : check.placement;
	const order = sortableOrder(readField(input, "order"));
	const value: StoredPage = Object.freeze({
		owner,
		id,
		title: name,
		...(order === undefined ? {} : { order }),
		...(placement === undefined ? {} : { categoryPlacement: placement }),
		...(declaration === undefined ? {} : { declaration }),
	});

	const previous = pageOf(owner, id);
	const dispose = registerNamed({ surface: PAGE_SURFACE, nameSurface: PAGE_TITLE_SURFACE, owner, id, name, value });
	// The name policy owned the title rule, so the way to tell "stored" from "refused" is the stored
	// value itself: `installEntry` stores this exact frozen object and nothing else would.
	if (pageOf(owner, id) !== value) return { dispose, page: undefined };
	if (previous !== undefined && previous !== value) release(owner, PAGE_TITLE_SURFACE, previous.title);
	if ("problem" in check) {
		recordRefusal(owner, PAGE_SURFACE, id, "invalid-category-placement", check.problem);
	}
	return { dispose, page: value };
}

/** Every page in draw order. A fresh, frozen snapshot, so a later registration cannot edit it. */
export function resolvePages(): readonly ResolvedPage[] {
	return pagePlan().ordered;
}

/**
 * The pages this owner defined that are not where their `categoryPlacement` asked to sit, derived
 * from the live page list: an anchor registers later and the record disappears, so the report never
 * claims a problem that is already gone.
 */
export function pageIssuesOf(owner: string): readonly RefusedEntry[] {
	return pagePlan().issues
		.filter((issue) => issue.page.owner === owner)
		.map((issue) =>
			Object.freeze({
				surface: PAGE_SURFACE,
				key: issue.page.id,
				code: "invalid-category-placement" as const,
				detail: issue.detail,
			}),
		);
}

/** Whether this owner defined this page, which is what a `join` resolves against. */
export function pageExists(owner: string, id: string): boolean {
	return pageOf(owner, id) !== undefined;
}

/** A page identity as one string, so a join target and a defined page are compared one way. */
function pageKeyOf(owner: string, id: string): string {
	return JSON.stringify([owner, id]);
}

/**
 * Resolve the page list: anchors first, then the `(order, owner, id)` order inside each slot, then
 * emission from the end group so a page that names an anchor is drawn right after it.
 */
function pagePlan(): PagePlan {
	const pages = pageRecords();
	const byKey = new Map<string, StoredPage>();
	for (const page of pages) byKey.set(pageKeyOf(page.owner, page.id), page);

	const anchors = new Map<string, string>();
	const issues: PageLandingIssue[] = [];
	for (const page of pages) {
		const key = pageKeyOf(page.owner, page.id);
		const placement = page.categoryPlacement;
		if (placement === undefined || placement === "end") {
			anchors.set(key, END);
			continue;
		}
		const after = placement.after;
		// A host page is not part of this registry and cannot cycle with an owned page, so the bridge
		// places it and the contract keeps the page in the end group.
		if ("host" in after) {
			anchors.set(key, END);
			continue;
		}
		const target = pageKeyOf(after.owner, after.id);
		if (!byKey.has(target)) {
			issues.push({
				page,
				detail: `after ${pageReferenceText(after)} is not a registered page, so this page landed at the end`,
			});
			anchors.set(key, END);
			continue;
		}
		anchors.set(key, target);
	}

	// A page cannot sit after itself. Its members fall back to the end instead of being left out of
	// the list, and the report says why.
	for (const key of cycleMembers(pages, anchors)) {
		const page = byKey.get(key);
		if (page === undefined) continue;
		anchors.set(key, END);
		issues.push({ page, detail: "the page would sit after itself: a categoryPlacement cycle falls back to the end" });
	}

	const groups = new Map<string, StoredPage[]>();
	for (const page of pages) {
		const groupKey = anchors.get(pageKeyOf(page.owner, page.id)) ?? END;
		const group = groups.get(groupKey);
		if (group === undefined) groups.set(groupKey, [page]);
		else group.push(page);
	}
	for (const group of groups.values()) group.sort(compareOrdered);

	const ordered: ResolvedPage[] = [];
	const emittedPages = new Set<string>();
	const visitedGroups = new Set<string>();
	const emit = (groupKey: string): void => {
		if (visitedGroups.has(groupKey)) return;
		visitedGroups.add(groupKey);
		for (const page of groups.get(groupKey) ?? []) {
			const key = pageKeyOf(page.owner, page.id);
			if (emittedPages.has(key)) continue;
			emittedPages.add(key);
			ordered.push(resolvedPage(page));
			emit(key);
		}
	};
	emit(END);
	// Every chain ends in the end group because cycles are gone; this keeps a future anchor shape
	// from silently dropping a page, which is the one failure a collision model cannot have.
	for (const groupKey of [...groups.keys()].sort(compareCodeUnits)) emit(groupKey);
	return { ordered, issues };
}

function resolvedPage(page: StoredPage): ResolvedPage {
	const placement = page.categoryPlacement;
	const hostAnchor =
		placement === undefined || placement === "end" || !("host" in placement.after)
			? undefined
			: placement.after.host;
	return Object.freeze({
		owner: page.owner,
		id: page.id,
		title: displayName(PAGE_TITLE_SURFACE, page.owner, page.title) ?? page.title,
		...(page.order === undefined ? {} : { order: page.order }),
		...(hostAnchor === undefined ? {} : { hostAnchor }),
	});
}

/** Every stored page, read without copying the registry into a second source of truth. */
function pageRecords(): StoredPage[] {
	const pages: StoredPage[] = [];
	for (const entry of entriesOf(PAGE_SURFACE)) {
		if (isStoredPage(entry.value)) pages.push(entry.value);
	}
	return pages;
}

function pageOf(owner: string, id: string): StoredPage | undefined {
	const entry = entriesOf(PAGE_SURFACE).find((candidate) => candidate.owner === owner && candidate.id === id);
	return entry !== undefined && isStoredPage(entry.value) ? entry.value : undefined;
}

function isStoredPage(value: unknown): value is StoredPage {
	if (!isRecord(value)) return false;
	return isText(value["owner"]) && isText(value["id"]) && typeof value["title"] === "string";
}

/** The pages that are part of an anchor cycle: A after B after A, or A after itself. */
function cycleMembers(pages: readonly StoredPage[], anchors: ReadonlyMap<string, string>): string[] {
	const settled = new Set<string>();
	const members: string[] = [];
	for (const page of pages) {
		const chain: string[] = [];
		let current: string | undefined = pageKeyOf(page.owner, page.id);
		while (current !== undefined && !settled.has(current)) {
			const repeat = chain.indexOf(current);
			if (repeat !== -1) {
				members.push(...chain.slice(repeat));
				break;
			}
			chain.push(current);
			const anchor = anchors.get(current);
			current = anchor === undefined || anchor === END ? undefined : anchor;
		}
		for (const key of chain) settled.add(key);
	}
	return members;
}

/**
 * What a `categoryPlacement` means: the placement the contract can honour, or the reason it cannot.
 * Read as a result rather than a boolean, so a caller never has to assert the type of a value it just
 * validated, and the shape rule is stated once for pages and for row providers.
 */
export type CategoryPlacementCheck =
	| { readonly placement: CategoryPlacement | undefined }
	| { readonly problem: string };

/** The one `categoryPlacement` rule, honoured by `pages.define` and by a provider's `page.own`. */
export function checkCategoryPlacement(value: unknown): CategoryPlacementCheck {
	if (value === undefined || value === "end") return { placement: value };
	if (!isRecord(value)) return { problem: `it is ${describeValue(value)}; ${CATEGORY_PLACEMENT_RULE}` };
	const keys = Object.keys(value);
	if (keys.length !== 1 || keys[0] !== "after") {
		return { problem: `an object categoryPlacement carries exactly one field, \`after\`; ${CATEGORY_PLACEMENT_RULE}` };
	}
	const after = value["after"];
	if (isPageJoin(after)) {
		return { placement: Object.freeze({ after: Object.freeze({ owner: after.owner, id: after.id }) }) };
	}
	if (isHostPageAnchor(after)) {
		return { placement: Object.freeze({ after: Object.freeze({ host: after.host }) }) };
	}
	return { problem: `after is ${describeValue(after)}; ${CATEGORY_PLACEMENT_RULE}` };
}

function isPageJoin(value: unknown): value is PageJoin {
	return isRecord(value) && isText(value["owner"]) && isText(value["id"]);
}

/** A host anchor is exactly one non-empty `host` field: a page name, never an owned reference. */
function isHostPageAnchor(value: unknown): value is HostPageAnchor {
	if (!isRecord(value)) return false;
	const keys = Object.keys(value);
	return keys.length === 1 && keys[0] === "host" && isText(value["host"]);
}

/** `owner/id`, the way a person reads one page reference. */
function pageReferenceText(reference: PageJoin): string {
	return JSON.stringify(`${reference.owner}/${reference.id}`);
}
