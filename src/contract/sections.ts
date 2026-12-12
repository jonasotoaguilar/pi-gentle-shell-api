// T5 / S2, S5: a section is a descriptor the host renders, not a component the plugin ships.
//
// `0.1.1` asked the plugin for a ready rail component (`sidebar: { key, bottom, rail: { render } }`),
// so a plugin could not say "after agents": the host owned the order and the plugin owned the whole
// drawing. Here the plugin declares a DESCRIPTOR — a title, a placement, and two functions the host
// calls once per render — and the host paints it. That is what makes `placement: { after: "agents" }`
// expressible at all.
//
// Three things live here. Registration validates what can be checked without a render and refuses
// only what can never work. `renderSections(ctx)` is a pure read: it calls each `lines(ctx)` and
// `meta(ctx)` once, resolves the two visible names and the visibility decision, orders the cards, and
// writes nothing back. And the two texts a human reads — the `title` heading and the `rowLabel` toggle
// — are visible names, so they go through the name policy (`./names.ts`) on their own surfaces and a
// collision is reported on both owners' reports instead of printing the same words twice.

import { describeValue, isRecord, isText, readField, readFunction } from "./input.ts";
import { claimName, displayName, release } from "./names.ts";
import { compareCodeUnits, compareOrdered, sortableOrder } from "./order.ts";
import { checkOwner } from "./owner.ts";
import { ID_RULE, entriesOf, installEntry, noop, readId, recordRefusal } from "./registry.ts";
import type {
	Disposer,
	RailPart,
	RefusedEntry,
	RenderedSection,
	SectionContext,
	SectionFailure,
	SectionInput,
	SectionLine,
	SectionPlacement,
	SectionRow,
	SectionTone,
	SectionVisibilityOverride,
} from "./types.ts";

/** The keyed surface sections live on, and the three named surfaces their texts are claimed on. */
const SECTION_SURFACE = "sections";
const SECTION_TITLE_SURFACE = "section.title";
const SECTION_ROW_LABEL_SURFACE = "section.rowLabel";
const SECTION_NAME_SURFACE = "section.name";

/** The parts the host paints itself, in paint order. A section may sit next to one of them. */
export const RAIL_PARTS: readonly RailPart[] = Object.freeze(["todo", "jobs", "agents", "footer"]);

/** The semantic roles a row may paint with: the host's own roles, never a colour. */
export const SECTION_TONES: readonly SectionTone[] = Object.freeze([
	"text",
	"muted",
	"dim",
	"accent",
	"success",
	"error",
	"warning",
]);

/**
 * The two slot keys that are not a painted part. A section key is `JSON.stringify([owner, id])`, so
 * it always starts with `["` and a slot key can never be mistaken for one.
 */
const START = "\u0000start";
const END = "\u0000end";

/** One painted part as a slot key. `footer` is never one: `"end"` already means after every part. */
function partSlot(part: RailPart): string {
	return `\u0000part:${part}`;
}

/** The parts drawn before the end slot, so a section anchored after them keeps its place. */
const PARTS_BEFORE_END: readonly RailPart[] = Object.freeze(RAIL_PARTS.filter((part) => part !== "footer"));

const LINES_RULE = "`lines` must be a function the host calls once per render";
const META_RULE = "`meta` must be a function returning a string or undefined";
const TITLE_RULE = "`title` must be a non-empty string: it is the heading a human reads";
const NAME_RULE = "`name` must be a non-empty string: it is the plugin's INTEGRATIONS line";
const DEFAULT_VISIBLE_RULE =
	'`defaultVisible` must be a boolean; it is the state a section starts in, and anything else cannot be one';
const PLACEMENT_RULE =
	'placement must be "start", "end", or { after: a painted part ("todo", "jobs", "agents", "footer") or { owner, id } }';

/** A row label is at most this many words: a name, not a sentence. */
const MAX_ROW_LABEL_WORDS = 3;

/**
 * The characters that make a label read as a structure rather than a name: arrows, the colon, the
 * dot, the pipes and the bracket family. A label carrying one is refused, never rewritten, so the
 * author can find and fix the text he wrote.
 */
const ROW_LABEL_MARKS: readonly string[] = Object.freeze([
	"→",
	"←",
	"↑",
	"↓",
	":",
	".",
	"|",
	"/",
	"\\",
	"[",
	"]",
	"(",
	")",
	"{",
	"}",
]);

const ROW_LABEL_RULE = "a row label is one to three plain words with no arrow, colon, dot, pipe, slash or bracket";

/** A title with no words at all still needs a toggle text; this is the section one. */
const SECTION_LABEL_FALLBACK = "section";

/** The derivations the original applied, kept identical so a migrated plugin reads the same. */
const APOSTROPHES = /['’]/gu;
const ACRONYM_BREAK = /(\p{Lu}+)(\p{Lu}\p{Ll})/gu;
const CAMEL_BREAK = /(\p{Ll}|\p{N})(\p{Lu})/gu;
const NON_WORD = /[^\p{L}\p{N}]+/gu;

/** One stored section: its owner's declaration, frozen so a later mutation cannot move a render. */
interface StoredSection {
	readonly owner: string;
	readonly id: string;
	readonly title: string;
	readonly name?: string;
	readonly rowLabel?: string;
	readonly defaultVisible?: boolean;
	readonly order?: number;
	readonly placement?: SectionPlacement;
	lines(ctx: SectionContext): readonly SectionLine[];
	meta?(ctx: SectionContext): string | undefined;
}

/** One section whose `placement` could not be honoured, and why. */
interface SectionLandingIssue {
	readonly section: StoredSection;
	readonly detail: string;
}

interface SectionPlan {
	/** Every section in draw order, hidden ones included: visibility never moves a sibling. */
	readonly ordered: readonly StoredSection[];
	/** Where each section landed, resolved to a slot a host can honour. */
	readonly placements: ReadonlyMap<string, SectionPlacement>;
	/** Every section that landed somewhere other than where it asked to sit. */
	readonly issues: readonly SectionLandingIssue[];
}

/**
 * Register a section, or replace the one this owner already declared under the same id. The registry
 * key is `(owner, id)`, so a replacement keeps the position the registration earned and the names
 * the old declaration claimed are released, so a renamed section cannot leave a phantom collision.
 */
export function registerSection(owner: string, input: SectionInput): Disposer {
	const ownerIssue = checkOwner(owner);
	if (ownerIssue !== undefined) {
		recordRefusal(owner, SECTION_SURFACE, String(readField(input, "id")), "invalid-owner", ownerIssue.detail);
		return noop;
	}
	const id = readId(readField(input, "id"));
	if (id === undefined) {
		recordRefusal(owner, SECTION_SURFACE, String(readField(input, "id")), "invalid-id", ID_RULE);
		return noop;
	}
	const lines = readFunction<(ctx: SectionContext) => readonly SectionLine[]>(readField(input, "lines"));
	if (lines === undefined) {
		recordRefusal(owner, SECTION_SURFACE, id, "invalid-provider", LINES_RULE);
		return noop;
	}
	const title = readField(input, "title");
	if (!isText(title)) {
		recordRefusal(owner, SECTION_SURFACE, id, "invalid-name", TITLE_RULE);
		return noop;
	}
	// Both remaining visible names refuse the registration when they cannot be one: a toggle the user
	// cannot read and a plugin line nobody can name are worse than a section that never appears.
	const name = readField(input, "name");
	if (name !== undefined && !isText(name)) {
		recordRefusal(owner, SECTION_SURFACE, id, "invalid-name", NAME_RULE);
		return noop;
	}
	const rowLabel = readField(input, "rowLabel");
	if (rowLabel !== undefined) {
		const problem = rowLabelProblem(rowLabel);
		if (problem !== undefined) {
			recordRefusal(owner, SECTION_SURFACE, id, "invalid-name", problem);
			return noop;
		}
	}
	// A `defaultVisible` that is not a boolean cannot be a state, so it is ignored: the section keeps
	// the default it would have had, and the report says what it asked for.
	const rawDefaultVisible = readField(input, "defaultVisible");
	const defaultVisible = typeof rawDefaultVisible === "boolean" ? rawDefaultVisible : undefined;
	if (rawDefaultVisible !== undefined && defaultVisible === undefined) {
		recordRefusal(owner, SECTION_SURFACE, id, "invalid-default-visible", `${describeValue(rawDefaultVisible)}; ${DEFAULT_VISIBLE_RULE}`);
	}
	// A placement the contract cannot honour falls back to the end, like a malformed one: losing a
	// working card over a slot costs the user a feature, so the report is where the problem goes.
	const placementCheck = checkSectionPlacement(readField(input, "placement"));
	if ("problem" in placementCheck) {
		recordRefusal(owner, SECTION_SURFACE, id, "invalid-placement", placementCheck.problem);
	}
	const placement = "problem" in placementCheck ? undefined : placementCheck.placement;
	const rawMeta = readField(input, "meta");
	const meta = readFunction<(ctx: SectionContext) => string | undefined>(rawMeta);
	if (rawMeta !== undefined && meta === undefined) {
		recordRefusal(owner, SECTION_SURFACE, id, "invalid-provider", META_RULE);
		return noop;
	}
	const order = sortableOrder(readField(input, "order"));

	const stored: StoredSection = Object.freeze({
		owner,
		id,
		title,
		...(isText(name) ? { name } : {}),
		...(isText(rowLabel) ? { rowLabel } : {}),
		...(defaultVisible === undefined ? {} : { defaultVisible }),
		...(order === undefined ? {} : { order }),
		...(placement === undefined ? {} : { placement }),
		lines,
		...(meta === undefined ? {} : { meta }),
	});

	const previous = sectionOf(owner, id);
	const disposeEntry = installEntry(SECTION_SURFACE, owner, id, stored);
	claimName(SECTION_TITLE_SURFACE, owner, title);
	if (isText(name)) claimName(SECTION_NAME_SURFACE, owner, name);
	if (isText(rowLabel)) claimName(SECTION_ROW_LABEL_SURFACE, owner, rowLabel);
	// The claims are counted per owner, so releasing the previous declaration's names after claiming
	// the new ones leaves a shared name claimed exactly once.
	if (previous !== undefined && previous !== stored) releaseSectionNames(previous);

	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		// A replacement already released these names; releasing them again would take the claim away
		// from the registration that replaced it.
		if (sectionOf(owner, id) === stored) releaseSectionNames(stored);
		disposeEntry();
	};
}

/**
 * Every section a host may paint, in draw order. A pure read of the registry: each `lines(ctx)` and
 * `meta(ctx)` runs once here and never at registration, so a plugin's live state is honest on every
 * frame, and nothing this function reads is written back.
 */
export function renderSections(ctx: SectionContext): readonly RenderedSection[] {
	const plan = sectionPlan();
	const labels = assignRowLabels(plan.ordered);
	const rendered = plan.ordered.map((section) => {
		const key = sectionKeyOf(section);
		// The stored value is read once per render: a frame must not see two different answers.
		const visible = isVisible(section);
		// Hiding is a user choice, not a request to compute something nobody paints: a hidden section
		// is not built, and it still keeps its slot so it never moves its siblings.
		const built = visible ? readSection(section, ctx) : { lines: [], meta: undefined, failure: undefined };
		return Object.freeze({
			owner: section.owner,
			id: section.id,
			title: displayName(SECTION_TITLE_SURFACE, section.owner, section.title) ?? section.title,
			rowLabel: labels.get(key) ?? derivedRowLabel(section.title),
			placement: plan.placements.get(key) ?? "end",
			visible,
			lines: Object.freeze(built.lines),
			...(built.meta === undefined ? {} : { meta: built.meta }),
			...(section.order === undefined ? {} : { order: section.order }),
			...(built.failure === undefined ? {} : { failure: built.failure }),
		});
	});
	return Object.freeze(rendered);
}

/**
 * The sections this owner placed somewhere their anchor could not be honoured, derived from the live
 * state: a section anchored to a target that registers later stops being reported, so the report
 * never claims a problem that is already gone.
 */
export function sectionIssuesOf(owner: string): readonly RefusedEntry[] {
	return sectionPlan()
		.issues.filter((issue) => issue.section.owner === owner)
		.map((issue) =>
			Object.freeze({
				surface: SECTION_SURFACE,
				key: issue.section.id,
				code: "invalid-placement" as const,
				detail: issue.detail,
			}),
		);
}

/**
 * One seam for the visibility a store keeps. The contract has no store yet (it is the next task), so
 * the render reads every override through this function, whose default answers "no override" and
 * therefore leaves `defaultVisible` in charge. A store implements it once and changes nothing here.
 */
export function setSectionVisibilityOverride(read: SectionVisibilityOverride | undefined): void {
	seamState().readOverride = read;
}

/** Process-wide, versioned slot: a second evaluation of this module must read the same seam. */
const SECTION_SEAM = Symbol.for("gentle-pi.shell-api/v2/sections");

interface SectionSeamState {
	readOverride?: SectionVisibilityOverride;
}

type SymbolHolder = { [key: symbol]: unknown };

function seamState(): SectionSeamState {
	const holder = globalThis as unknown as SymbolHolder;
	const current = holder[SECTION_SEAM];
	if (isSeamState(current)) return current;
	const created: SectionSeamState = {};
	holder[SECTION_SEAM] = created;
	return created;
}

/** A value left on the slot by another copy counts only when it can hold a seam. */
function isSeamState(value: unknown): value is SectionSeamState {
	return isRecord(value);
}

/** `defaultVisible` is the initial state; a stored override, when one exists, wins. */
function isVisible(section: StoredSection): boolean {
	// The seam is re-read and re-checked: a value another copy left there must not be called unless it
	// is still the function a store installs.
	const read = seamState().readOverride;
	const override = typeof read === "function" ? read(section.owner, section.id) : undefined;
	if (typeof override === "boolean") return override;
	return section.defaultVisible !== false;
}

/** One rendered section's content, or the failure that cost it its body or its caption. */
interface SectionContent {
	readonly lines: readonly SectionLine[];
	readonly meta?: string;
	readonly failure?: SectionFailure;
}

/**
 * Build one section's body and caption. Each is isolated: a `meta` that throws drops the caption, a
 * `lines` that throws drops the body, and neither can break the render of any other section. The body
 * is read first because it is the bigger loss, so a section that fails both reports the body.
 */
function readSection(section: StoredSection, ctx: SectionContext): SectionContent {
	const body = readBody(section, ctx);
	const meta = readMeta(section, ctx);
	const failure = body.failure ?? meta.failure;
	return {
		lines: body.lines,
		...(meta.text === undefined ? {} : { meta: meta.text }),
		...(failure === undefined ? {} : { failure }),
	};
}

function readBody(section: StoredSection, ctx: SectionContext): { readonly lines: readonly SectionLine[]; readonly failure?: SectionFailure } {
	let produced: unknown;
	try {
		produced = section.lines(ctx);
	} catch (error) {
		return { lines: [], failure: failureOf("lines", errorMessage(error)) };
	}
	if (!Array.isArray(produced)) {
		return { lines: [], failure: failureOf("lines", "`lines(ctx)` must return an array of rows") };
	}
	const rows: readonly unknown[] = produced;
	const lines: SectionLine[] = [];
	for (const [index, candidate] of rows.entries()) {
		const check = checkLine(candidate);
		// A coerced row would show garbage as if the plugin had meant it, so one bad entry fails the
		// body instead of being drawn or silently dropped.
		if ("problem" in check) return { lines: [], failure: failureOf("lines", `row ${index}: ${check.problem}`) };
		lines.push(check.line);
	}
	return { lines };
}

function failureOf(phase: SectionFailure["phase"], detail: string): SectionFailure {
	// The descriptor already carries the owner and the id, so the record names the rule that failed
	// instead of repeating the identity a host reads next to it.
	return Object.freeze({ phase, detail });
}

/** The caption is trimmed, and a blank one is absent: the host has nothing to right-align. */
function readMeta(section: StoredSection, ctx: SectionContext): { readonly text?: string; readonly failure?: SectionFailure } {
	if (section.meta === undefined) return {};
	let produced: unknown;
	try {
		produced = section.meta(ctx);
	} catch (error) {
		return { failure: failureOf("meta", errorMessage(error)) };
	}
	if (produced === undefined) return {};
	if (typeof produced !== "string") {
		return { failure: failureOf("meta", "`meta(ctx)` must return a string or undefined") };
	}
	const text = produced.trim();
	return text === "" ? {} : { text };
}

/** One body entry, validated: a plain string kept byte-identical, or a row the host can paint. */
function checkLine(value: unknown): { readonly line: SectionLine } | { readonly problem: string } {
	if (typeof value === "string") return { line: value };
	if (!isRecord(value)) return { problem: "a body row must be a string or a { label } object" };
	const label = value["label"];
	if (typeof label !== "string") return { problem: "a section row's label must be a string" };
	const meta = value["meta"];
	if (meta !== undefined && typeof meta !== "string") return { problem: "a section row's meta must be a string" };
	const glyph = value["glyph"];
	if (glyph !== undefined && typeof glyph !== "string") return { problem: "a section row's glyph must be a string" };
	const onClick = value["onClick"];
	if (onClick !== undefined && typeof onClick !== "function") return { problem: "a section row's onClick must be a function" };
	const tone = value["tone"];
	if (tone !== undefined && !isTone(tone)) {
		return { problem: `a section row's tone must be one of ${SECTION_TONES.join(", ")} (a semantic role, never a colour)` };
	}
	const click = readFunction<() => void>(onClick);
	const row: SectionRow = Object.freeze({
		label,
		...(typeof meta === "string" ? { meta } : {}),
		...(typeof glyph === "string" ? { glyph } : {}),
		...(isTone(tone) ? { tone } : {}),
		// The host owns the hover slot, so a row without a click keeps no property that could claim it.
		...(click === undefined ? {} : { onClick: click }),
	});
	return { line: row };
}

function isTone(value: unknown): value is SectionTone {
	return SECTION_TONES.some((tone) => tone === value);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * The label every section's `Sections` toggle reads, assigned over the whole render in draw order.
 * A derived label is never claimed at registration (it does not exist yet), so the assignment is what
 * makes two of them unique: the first keeps the text and the rest take the lowest free ordinal, which
 * depends on the resolved order and on nothing else — never on module evaluation order.
 */
function assignRowLabels(ordered: readonly StoredSection[]): ReadonlyMap<string, string> {
	const taken = new Set<string>();
	const labels = new Map<string, string>();
	for (const section of ordered) {
		labels.set(sectionKeyOf(section), uniqueLabel(preferredLabel(section), taken));
	}
	return labels;
}

/** The author's own label through the name policy, or the title made readable. */
function preferredLabel(section: StoredSection): string {
	if (section.rowLabel === undefined) return derivedRowLabel(section.title);
	return displayName(SECTION_ROW_LABEL_SURFACE, section.owner, section.rowLabel) ?? section.rowLabel;
}

function uniqueLabel(base: string, taken: Set<string>): string {
	let label = base;
	let ordinal = 2;
	while (taken.has(label)) label = withOrdinal(base, ordinal++);
	taken.add(label);
	return label;
}

/** `music 2`, still inside the word limit: the ordinal replaces the last word of a full label. */
function withOrdinal(base: string, ordinal: number): string {
	const words = base.split(" ");
	const kept = words.length >= MAX_ROW_LABEL_WORDS ? words.slice(0, MAX_ROW_LABEL_WORDS - 1) : words;
	return `${kept.join(" ")} ${ordinal}`;
}

/**
 * The readable form of a title: lowercase words joined by single spaces, with every non-word
 * character — a dot above all — turned into a word break, clamped to the row-name word limit. The
 * derivation is the same one the original applied, so a migrated plugin reads the same toggle text.
 */
function derivedRowLabel(text: string): string {
	const words = text
		.replace(APOSTROPHES, "")
		.replace(ACRONYM_BREAK, "$1 $2")
		.replace(CAMEL_BREAK, "$1 $2")
		.replace(NON_WORD, " ")
		.trim()
		.toLowerCase();
	const clamped = words
		.split(" ")
		.filter((word) => word !== "")
		.slice(0, MAX_ROW_LABEL_WORDS)
		.join(" ");
	return clamped === "" ? SECTION_LABEL_FALLBACK : clamped;
}

/** What is wrong with this toggle text, or `undefined` when a user can read it as a name. */
function rowLabelProblem(value: unknown): string | undefined {
	if (!isText(value) || value.trim() === "") return "a row label must be a non-empty string";
	for (const mark of ROW_LABEL_MARKS) {
		if (value.includes(mark)) return `it contains ${JSON.stringify(mark)}; ${ROW_LABEL_RULE}`;
	}
	const words = value.trim().split(/\s+/u);
	if (words.length > MAX_ROW_LABEL_WORDS) return `it has ${words.length} words; ${ROW_LABEL_RULE}`;
	return undefined;
}

/**
 * Resolve the rail: anchors first, then the `(order, owner, id)` order inside each slot, then
 * emission from every slot in paint order so a card that names an anchor is drawn right after it.
 * An anchor that cannot be honoured is reported and the card lands at the end; nothing here throws,
 * because a card in the wrong slot is a smaller loss than a rail that never renders.
 */
function sectionPlan(): SectionPlan {
	const sections = sectionRecords();
	const byKey = new Map<string, StoredSection>();
	for (const section of sections) byKey.set(sectionKeyOf(section), section);

	const anchors = new Map<string, string>();
	const issues: SectionLandingIssue[] = [];
	for (const section of sections) {
		const key = sectionKeyOf(section);
		const placement = section.placement;
		if (placement === undefined || placement === "end") {
			anchors.set(key, END);
			continue;
		}
		if (placement === "start") {
			anchors.set(key, START);
			continue;
		}
		const anchor = placement.after;
		if (typeof anchor === "string") {
			// `footer` IS the end slot: `"end"` means after every painted part, and footer is the last.
			anchors.set(key, anchor === "footer" ? END : partSlot(anchor));
			continue;
		}
		const target = sectionKeyOf(anchor);
		if (!byKey.has(target)) {
			issues.push({
				section,
				detail: `after ${JSON.stringify(`${anchor.owner}/${anchor.id}`)} is not a registered section or a painted part, so this section landed at the end`,
			});
			anchors.set(key, END);
			continue;
		}
		anchors.set(key, target);
	}

	// A section cannot sit after itself. Its members fall back to the end instead of being left out
	// of the rail, and the report says why.
	for (const key of cycleMembers(sections, anchors)) {
		const section = byKey.get(key);
		if (section === undefined) continue;
		anchors.set(key, END);
		issues.push({ section, detail: "the section would sit after itself: a placement cycle falls back to the end" });
	}

	const groups = new Map<string, StoredSection[]>();
	for (const section of sections) {
		const groupKey = anchors.get(sectionKeyOf(section)) ?? END;
		const group = groups.get(groupKey);
		if (group === undefined) groups.set(groupKey, [section]);
		else group.push(section);
	}
	for (const group of groups.values()) group.sort(compareOrdered);

	const ordered: StoredSection[] = [];
	const emitted = new Set<string>();
	const visitedGroups = new Set<string>();
	const emit = (groupKey: string): void => {
		if (visitedGroups.has(groupKey)) return;
		visitedGroups.add(groupKey);
		for (const section of groups.get(groupKey) ?? []) {
			const key = sectionKeyOf(section);
			if (emitted.has(key)) continue;
			emitted.add(key);
			ordered.push(section);
			emit(key);
		}
	};
	emit(START);
	for (const part of PARTS_BEFORE_END) emit(partSlot(part));
	emit(END);
	// Every chain ends in a slot because cycles are gone; this keeps a future anchor shape from
	// silently dropping a card, which is the one failure a collision model cannot have.
	for (const groupKey of [...groups.keys()].sort(compareCodeUnits)) emit(groupKey);

	const placements = new Map<string, SectionPlacement>();
	for (const section of ordered) {
		placements.set(sectionKeyOf(section), placementOf(anchors.get(sectionKeyOf(section)) ?? END, byKey));
	}
	return { ordered, placements, issues };
}

/** The slot one section landed in, as the descriptor states it. */
function placementOf(slot: string, byKey: ReadonlyMap<string, StoredSection>): SectionPlacement {
	if (slot === START) return "start";
	if (slot === END) return "end";
	const part = RAIL_PARTS.find((candidate) => partSlot(candidate) === slot);
	if (part !== undefined) return Object.freeze({ after: part });
	const target = byKey.get(slot);
	if (target === undefined) return "end";
	return Object.freeze({ after: Object.freeze({ owner: target.owner, id: target.id }) });
}

/** The sections that are part of an anchor cycle: A after B after A, or A after itself. */
function cycleMembers(sections: readonly StoredSection[], anchors: ReadonlyMap<string, string>): string[] {
	const settled = new Set<string>();
	const members: string[] = [];
	for (const section of sections) {
		const chain: string[] = [];
		let current: string | undefined = sectionKeyOf(section);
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

/** One section identity as a string, so an anchor and a registered section are compared one way. */
function sectionKeyOf(reference: { readonly owner: string; readonly id: string }): string {
	return JSON.stringify([reference.owner, reference.id]);
}

/** Every stored section, read without copying the registry into a second source of truth. */
function sectionRecords(): StoredSection[] {
	const sections: StoredSection[] = [];
	for (const entry of entriesOf(SECTION_SURFACE)) {
		if (isStoredSection(entry.value)) sections.push(entry.value);
	}
	return sections;
}

function sectionOf(owner: string, id: string): StoredSection | undefined {
	const entry = entriesOf(SECTION_SURFACE).find((candidate) => candidate.owner === owner && candidate.id === id);
	return entry !== undefined && isStoredSection(entry.value) ? entry.value : undefined;
}

function isStoredSection(value: unknown): value is StoredSection {
	if (!isRecord(value)) return false;
	return isText(value["owner"]) && isText(value["id"]) && typeof value["title"] === "string" && typeof value["lines"] === "function";
}

/** Release every visible name one declaration claimed, so a replacement leaves no phantom collision. */
function releaseSectionNames(section: StoredSection): void {
	release(section.owner, SECTION_TITLE_SURFACE, section.title);
	if (section.name !== undefined) release(section.owner, SECTION_NAME_SURFACE, section.name);
	if (section.rowLabel !== undefined) release(section.owner, SECTION_ROW_LABEL_SURFACE, section.rowLabel);
}

/**
 * What a `placement` means: the placement the contract can honour, or the reason it cannot. Read as
 * a result rather than a boolean, so a caller never has to assert the type of a value it just
 * validated, and so the fallback rule is stated once.
 */
type SectionPlacementCheck =
	| { readonly placement: SectionPlacement | undefined }
	| { readonly problem: string };

function checkSectionPlacement(value: unknown): SectionPlacementCheck {
	if (value === undefined || value === "start" || value === "end") return { placement: value };
	if (!isRecord(value)) return { problem: `it is ${describeValue(value)}; ${PLACEMENT_RULE}` };
	const keys = Object.keys(value);
	if (keys.length !== 1 || keys[0] !== "after") {
		return { problem: `an object placement carries exactly one field, \`after\`; ${PLACEMENT_RULE}` };
	}
	const after = value["after"];
	if (isText(after)) {
		const part = RAIL_PARTS.find((candidate) => candidate === after);
		if (part !== undefined) return { placement: Object.freeze({ after: part }) };
	}
	if (isRecord(after) && isText(after["owner"]) && isText(after["id"])) {
		return { placement: Object.freeze({ after: Object.freeze({ owner: after["owner"], id: after["id"] }) }) };
	}
	return { problem: `after is ${describeValue(after)}; ${PLACEMENT_RULE}` };
}
