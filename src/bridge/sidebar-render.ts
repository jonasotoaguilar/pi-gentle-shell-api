// Section rendering: the shell API's half of the rail surface, contributed through the rail backend's
// `setRailContributor` extension point (`./sidebar.ts`).
//
// ## The host draws the frame, we supply the header and the rows
//
// A section must look like `AGENTS` / `CHANGES` / `STATS`, and those are drawn by the host's own card
// frame — so the shell API never draws a box. It contributes two things per frame: the part's rows,
// and the card groups over them. The group shape mirrors
// `lib/shell-sidebar-layout.ts:392-410`: a group's `start` is the row that carries the card heading
// (`▾ TITLE`, plus the count right-aligned) and `end` is one past the last body row, both indices into
// the part's `render(width)` output. That is the contract this module fills; the host slices the group
// into its own card and calls `headerParts(lines[start])` on it.
//
// ## The header and the rows are the host's own drawing
//
// The header comes from `./section-panel.ts`'s `renderSectionHeader` — caret from the section's own
// collapse state, uppercase title, the right-aligned `meta`, the host's hover role — and a
// structured row from `renderSectionRow`, composed the way the host's own `AGENTS` rows are composed
// (`lib/agents-widget.ts:399-412`). Both use the host's builders when a host publishes them and the
// byte-identical local port otherwise; the diagnostics report says which.
//
// ## A plain string row is untouched
//
// `lines()` may return a string or a `SectionRow`. A string keeps the exact bytes the author wrote —
// no indent, no padding, no styling — so no existing plugin's card changes appearance. Only a
// structured row gets the panel treatment, because only a structured row asked for it.
//
// ## What the CONTRACT owns, and this module does not repeat
//
// The v2 contract renders sections (`renderSections`): it orders them, resolves the two visible names
// through the name policy, decides visibility through its seam (the shared store), validates every
// body row, isolates a throwing `lines()`/`meta()`, and reports the failure on the descriptor. This
// module therefore PAINTS what the contract rendered and never re-validates a body: a bad row arrives
// as an empty body plus a `failure`, and hiding a section means the contract did not build it at all.
//
// ## Identity: the pair, never the visible text (S4, S5)
//
// Two owners may register sections with the same title, and the contract resolves that by printing
// `<title> · <owner>` for the one that does not own the plain name. Nothing here is keyed by a title or
// a bare id: the hover key, the collapse flag and the mouse targets all use
// `JSON.stringify([owner, id])`, so two owners' sections can never highlight, fold or click each
// other's rows.
//
// ## Placement
//
// The contract resolves an anchor into a `SectionPlacement`; this module turns that into the pair
// (rail part, side) the backend renders. The rule is the backend's own: a part that is not painted —
// absent from the map, hidden by the host, or empty in the previous frame — cannot anchor anything, so
// an anchor on it falls forward to the next painted part, and "the end" is the last painted part.
//
// ## Interaction
//
// The host's own click model is POSITIONAL: it maps a pointer event into the part's frame and calls
// the part's `handleMouse` (`lib/shell-sidebar-layout.ts:250-262`), so this module records which of
// its own rows is the header and which are clickable, and answers only those events. A row without
// `onClick` is inert: it never highlights and never answers. The header toggles the section; the
// collapse flag lives in the bridge's store, like visibility (`./visibility.ts`), and the frame is
// requested synchronously (`./repaint.ts`).
//
// ## What a section costs
//
// The contract reads `lines(ctx)` and `meta(ctx)` once per render, so a plugin's content is honest
// without a redraw API. A hidden section is not built at all (the contract decides that through its
// visibility seam). A COLLAPSED one is a paint decision of this module: its heading is drawn and its
// body rows are dropped from the frame — but the contract still reads its `lines()`, because
// `renderSections` builds every VISIBLE section and has no "do not build" seam. Restoring the
// original's "folding costs no drawing work" rule therefore needs a contract seam
// (`src/contract/sections.ts`, `readSection`), not a change here. A throwing function, or a return
// that is not the documented shape, costs that section's body or caption, is recorded here for the
// diagnostics record and leaves every other section and every native card rendering.
//
// This module is internal: `./index.ts` does not re-export it.

import { RAIL_PARTS } from "../contract/sections.ts";
import type {
	RailPart,
	RenderedSection,
	SectionContext,
	SectionLine,
	SectionPlacement,
} from "../contract/types.ts";
import { snapshotSections } from "./bus.ts";
import { requestSurfaceRepaint } from "./repaint.ts";
import {
	clipSectionRow,
	getPanelReport,
	getSectionTheme,
	getSectionThemeName,
	hostColumns,
	renderSectionHeader,
	renderSectionRow,
	type PanelTheme,
} from "./section-panel.ts";
import { claimSectionHover, releaseSectionHover } from "./section-pointer.ts";
import {
	setRailContributor,
	type RailContribution,
	type RailContributor,
	type RailContributorContext,
	type RailContributionPosition,
	type RailMouseResult,
	type RailPartContribution,
	type RailRowRange,
} from "./sidebar.ts";
import { getSectionCollapsed, isSectionCollapsed, setSectionCollapsed } from "./visibility.ts";

/**
 * The owner the package's own rail contribution registers under. One fixed string, because this is
 * the package's plumbing: a plugin that used it would replace a working renderer instead of adding
 * one, and the backend keys contributors by owner (`./sidebar.ts`'s `setRailContributor`).
 */
export const SECTION_RAIL_OWNER = "gentle-shell-api";

/** Rows a section body may occupy before the rest is elided. */
export const MAX_SECTION_BODY_ROWS = 8;

/** The row that marks an elided body; it always fits a sane rail width. */
const ELISION = (hidden: number): string => `… +${hidden} more`;

/** A section whose `lines()`, `meta()` or `onClick` misbehaved in the most recent frame. */
export interface SectionRenderFailure {
	owner: string;
	id: string;
	phase: "meta" | "lines" | "onClick";
	message: string;
}

/**
 * One physical row of the last contribution, so a pointer event can be mapped to what the user sees.
 * `y` in a part's mouse event counts the PART's rows; `row` counts this contribution's, which is why
 * the backend hands over the offset (`RailContributionPosition`).
 */
export interface SectionRowHit {
	/** Index within the contribution (not the part's frame). */
	row: number;
	owner: string;
	id: string;
	kind: "header" | "body";
	/** The hover identity, for a row that can be highlighted; absent for an inert row. */
	key?: string;
	/** What a click on this row does; absent for an inert row. */
	activate?: () => void;
}

/** Where the most recent render stood on width: what it was given, and its widest row. */
interface SectionFrame {
	width: number;
	/** The widest row any part produced at this width, measured the way the host measures. */
	widest: number;
}

/** The rows this contributor drew for ONE part, at the width they were drawn at. */
interface SectionPartRanges {
	width: number;
	/** One block per side of the part's own rows, so a pointer event can be mapped to what it hit. */
	blocks: SectionBlock[];
}

/** One block of contributed rows: the rows this contributor drew on one side of one part. */
interface SectionBlock {
	side: "before" | "after";
	hits: SectionRowHit[];
}

/** Where one section's card lands: the rail part it draws in, and which side of that part's rows. */
interface Landing {
	part: RailPart;
	side: "before" | "after";
}

interface SectionRenderState {
	/** What the most recent pass failed on, so the diagnostics record reports the latest frame. */
	lastFailures: SectionRenderFailure[];
	/** The most recent pass's width and its widest row. */
	frame?: SectionFrame;
	/**
	 * The rows of the most recent contribution of EACH part, for pointer hit-testing. Replaced
	 * wholesale when that part renders, so a part rendered twice inside one pass cannot double count
	 * and a part that lost every section loses its ranges — while a part re-rendered on its own, which
	 * is what the host's memo does, leaves every other part's ranges alone.
	 */
	partRanges?: Map<RailPart, SectionPartRanges>;
	/** The hovered row's key, or absent when the pointer is not on one of ours. */
	hovered?: string;
	/**
	 * The paint index of the part rendered last. The layout renders the parts in paint order, so a
	 * part at or before the previous index means a NEW pass began — which is how one report of
	 * failures survives across the four parts of the same pass.
	 */
	lastPartIndex?: number;
}

/** Process-global, like every other piece of bridge state: two evaluated copies must agree. */
const SECTION_RENDER_STATE: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/section-render");

function renderStateHost(): Record<symbol, SectionRenderState | undefined> {
	// SAFETY: only `sectionRenderState()` writes this slot, and it validates the shape before use, so
	// a foreign or partial value is replaced rather than trusted.
	return globalThis as unknown as Record<symbol, SectionRenderState | undefined>;
}

function sectionRenderState(): SectionRenderState {
	const host = renderStateHost();
	const existing = host[SECTION_RENDER_STATE];
	if (existing !== undefined && Array.isArray(existing.lastFailures)) return existing;
	const created: SectionRenderState = { lastFailures: [] };
	host[SECTION_RENDER_STATE] = created;
	return created;
}

/** Sections that failed in the most recent pass, for the diagnostics record. */
export function getSectionFailures(): SectionRenderFailure[] {
	return sectionRenderState().lastFailures.map((failure) => ({ ...failure }));
}

/**
 * The width the last frame was handed and the widest row the shell API produced at it, both in the
 * host's own columns. `undefined` until a frame contributed rows, so a report of a session whose rail
 * never painted stays exactly as it was.
 */
export interface SectionFrameWidth {
	/** The width the host handed this part. */
	given: number;
	/** The widest contributed row, as the host measures it; always `<= given`. */
	widest: number;
}

/** The last render's given width and the widest line the shell API produced, host-measured. */
export function getSectionFrameWidth(): SectionFrameWidth | undefined {
	const frame = sectionRenderState().frame;
	if (frame === undefined) return undefined;
	return { given: frame.width, widest: frame.widest };
}

/** Test-only seam; drops the last frame, the per-part ranges and the hover too. */
export function resetSectionFailuresForTests(): void {
	const state = sectionRenderState();
	state.lastFailures = [];
	delete state.frame;
	delete state.partRanges;
	delete state.hovered;
	delete state.lastPartIndex;
}

/** The one identity a section is keyed by: the pair, encoded like the contract's own registry key. */
function identityOf(section: { readonly owner: string; readonly id: string }): string {
	return JSON.stringify([section.owner, section.id]);
}

/** The pair as a person reads it, for a cause sentence. */
function identityText(section: { readonly owner: string; readonly id: string }): string {
	return `${section.owner}/${section.id}`;
}

/**
 * Build one part's contribution: its cards, in the order the contract rendered them, split into the
 * block ABOVE the host's own rows and the block below them.
 *
 * The placements are recomputed per part from the render and the painted parts, so no frame state can
 * make one part disagree with another: the same registrations and the same painted set always produce
 * the same rows in the same place.
 */
export function buildSectionContribution(
	width: number,
	ctx: SectionContext,
	rail: RailContributorContext,
): RailPartContribution | undefined {
	// A part rendered at zero width has no room for a heading or a body row. Contributing nothing
	// keeps the host's own shape untouched instead of returning a row wider than the width.
	if (!Number.isFinite(width) || width < 1) return undefined;

	const state = sectionRenderState();
	const frame = beginPartFrame(state, rail.part, width);
	const rendered = snapshotSections(ctx);
	recordRenderFailures(state, rendered);

	const landings = resolveLandings(rendered, rail.painted);
	const collapsed = getSectionCollapsed();
	const theme = getSectionTheme();

	const blocks: SectionBlock[] = [];
	const contribution: RailPartContribution = {};
	for (const side of ["before", "after"] as const) {
		const sections = rendered.filter((section) => {
			if (!section.visible) return false;
			const landing = landings.get(identityOf(section));
			return landing !== undefined && landing.part === rail.part && landing.side === side;
		});
		if (sections.length === 0) continue;
		const built = buildBlock(sections, { width, theme, hovered: state.hovered, collapsed, frameState: frame });
		if (built === undefined) continue;
		blocks.push({ side, hits: built.hits });
		contribution[side] = built.contribution;
	}

	// This part's ranges are REPLACED, never merged: a part re-rendered inside the same pass must not
	// be counted twice, a part that lost every section must lose its row ranges too, and a part
	// re-rendered on its own must leave every other part's ranges untouched.
	partRanges(state).set(rail.part, { width, blocks });
	if (contribution.before === undefined && contribution.after === undefined) return undefined;
	return contribution;
}

/** The per-part row ranges, created on first use. */
function partRanges(state: SectionRenderState): Map<RailPart, SectionPartRanges> {
	const existing = state.partRanges;
	if (existing !== undefined) return existing;
	const created = new Map<RailPart, SectionPartRanges>();
	state.partRanges = created;
	return created;
}

/**
 * Start (or continue) one part's place in the pass. The layout renders the parts in paint order, so a
 * part whose index is not after the previous one belongs to a NEW pass: that is where the failure
 * list restarts, once per pass instead of once per part. The row ranges are NOT part of that reset —
 * they are recorded per part and replaced only when that part renders.
 */
function beginPartFrame(state: SectionRenderState, part: RailPart, width: number): SectionFrame {
	const index = RAIL_PARTS.indexOf(part);
	const frame = state.frame;
	const newPass =
		frame === undefined ||
		frame.width !== width ||
		state.lastPartIndex === undefined ||
		index <= state.lastPartIndex;
	if (newPass) {
		// Failures describe the pass, not history: a section that stops throwing stops being reported.
		state.lastFailures = [];
		state.frame = { width, widest: 0 };
	}
	state.lastPartIndex = index;
	// SAFETY: every branch above leaves a frame in place.
	return state.frame as SectionFrame;
}

/**
 * Record the failures the CONTRACT reported for this render: it already isolated a throwing
 * `lines()`/`meta()` and left an empty body or caption behind, so nothing here needs a `try`. Hidden
 * sections are not reported — the contract did not build them, so they had no chance to fail.
 */
function recordRenderFailures(state: SectionRenderState, rendered: readonly RenderedSection[]): void {
	for (const section of rendered) {
		const failure = section.failure;
		if (failure === undefined || !section.visible) continue;
		const known = state.lastFailures.some(
			(entry) => entry.owner === section.owner && entry.id === section.id && entry.phase === failure.phase,
		);
		if (known) continue;
		state.lastFailures.push({
			owner: section.owner,
			id: section.id,
			phase: failure.phase,
			message: failure.detail,
		});
	}
}

/** One block of sections: their rows, their card groups and the pointer map over them. */
function buildBlock(
	sections: readonly RenderedSection[],
	frame: {
		width: number;
		theme: PanelTheme | undefined;
		hovered: string | undefined;
		collapsed: ReturnType<typeof getSectionCollapsed>;
		frameState: SectionFrame;
	},
): { contribution: RailContribution; hits: SectionRowHit[] } | undefined {
	const lines: string[] = [];
	const hits: SectionRowHit[] = [];
	const groups: Array<{ start: number; end: number }> = [];

	for (const section of sections) {
		const collapsed = isSectionCollapsed(frame.collapsed, section);
		const identity = identityOf(section);
		const start = lines.length;
		const headerKey = `${identity}#header`;
		lines.push(
			renderSectionHeader(frame.theme, frame.width, {
				title: section.title,
				...(section.meta === undefined ? {} : { count: section.meta }),
				open: !collapsed,
				hovered: frame.hovered === headerKey,
			}),
		);
		hits.push({
			row: start,
			owner: section.owner,
			id: section.id,
			kind: "header",
			key: headerKey,
			activate: () => toggleSectionCollapsed(section),
		});

		// A collapsed section builds no body at all — folding must not cost the work of drawing — while
		// its HEADING is still drawn, because that is the control that unfolds it.
		const body = collapsed ? [] : capBody(section.lines);
		body.forEach((entry, index) => {
			const row = lines.length;
			if (typeof entry === "string") {
				// Byte-identical: a plain row is the author's text, clipped to the width and nothing else —
				// no indent, no padding, no styling, no hit target.
				lines.push(clipSectionRow(entry, frame.width));
				hits.push({ row, owner: section.owner, id: section.id, kind: "body" });
				return;
			}
			const key = entry.onClick === undefined ? undefined : `${identity}#${index}`;
			lines.push(
				renderSectionRow(frame.theme, frame.width, entry, key !== undefined && frame.hovered === key),
			);
			hits.push({
				row,
				owner: section.owner,
				id: section.id,
				kind: "body",
				...(key === undefined ? {} : { key }),
				...(entry.onClick === undefined ? {} : { activate: entry.onClick }),
			});
		});
		groups.push({ start, end: lines.length });
	}

	if (lines.length === 0) return undefined;
	// The pass's widest row, measured the way the host measures.
	for (const line of lines) frame.frameState.widest = Math.max(frame.frameState.widest, hostColumns(line));
	return { contribution: { lines, groups }, hits };
}

/** Keep the body inside the row budget, marking the elision visibly. */
function capBody(rows: readonly SectionLine[]): readonly SectionLine[] {
	if (rows.length <= MAX_SECTION_BODY_ROWS) return rows;
	const kept = rows.slice(0, MAX_SECTION_BODY_ROWS - 1);
	// The marker occupies one of the budgeted rows and says how many are not shown. It is a plain
	// string, so it is drawn exactly as the author's own plain rows are.
	return [...kept, ELISION(rows.length - kept.length)];
}

// ---------------------------------------------------------------------------------------------
// Placement: the contract's anchor, resolved onto the part the rail really paints
// ---------------------------------------------------------------------------------------------

/**
 * Where every rendered section's card lands, in the order the contract rendered it.
 *
 * Pure: it reads the placements the contract resolved and the parts the host really paints, and
 * nothing else. A part that is not painted cannot anchor a card, so an anchor on it falls forward to
 * the next painted part, and "the end" is after the last painted part.
 */
function resolveLandings(
	sections: readonly RenderedSection[],
	painted: readonly RailPart[],
): Map<string, Landing> {
	const paintedParts = RAIL_PARTS.filter((part) => painted.includes(part));
	const byIdentity = new Map<string, RenderedSection>();
	for (const section of sections) byIdentity.set(identityOf(section), section);

	const landings = new Map<string, Landing>();
	const resolving = new Set<string>();

	const landingOf = (section: RenderedSection): Landing => {
		const key = identityOf(section);
		const known = landings.get(key);
		if (known !== undefined) return known;
		// A chain that leads back into itself is not a placement; the contract already resolves cycles
		// inside its own anchor graph (they fall back to the end), so this only guards a foreign shape.
		if (resolving.has(key)) return endLanding(paintedParts);
		resolving.add(key);
		const landing = landingOfPlacement(section.placement, paintedParts, byIdentity, resolving, landingOf);
		resolving.delete(key);
		landings.set(key, landing);
		return landing;
	};

	for (const section of sections) landingOf(section);
	return landings;
}

/** One placement, resolved. A section anchor lands where the section it names lands. */
function landingOfPlacement(
	placement: SectionPlacement | undefined,
	paintedParts: readonly RailPart[],
	byIdentity: ReadonlyMap<string, RenderedSection>,
	resolving: ReadonlySet<string>,
	landingOf: (section: RenderedSection) => Landing,
): Landing {
	if (placement === "start") {
		const first = paintedParts[0];
		// Before the first painted native part; with nothing painted there is no frame to sit above.
		return first === undefined ? endLanding(paintedParts) : { part: first, side: "before" };
	}
	if (placement === undefined || placement === "end") return endLanding(paintedParts);
	const anchor = placement.after;
	if (typeof anchor === "string") return landingOfPart(anchor, paintedParts);
	const target = byIdentity.get(JSON.stringify([anchor.owner, anchor.id]));
	if (target === undefined || resolving.has(identityOf(target))) return endLanding(paintedParts);
	return landingOf(target);
}

/** A native part: after its own rows when it is painted, else before the next painted one. */
function landingOfPart(part: RailPart, paintedParts: readonly RailPart[]): Landing {
	if (paintedParts.includes(part)) return { part, side: "after" };
	const at = RAIL_PARTS.indexOf(part);
	const next = paintedParts.find((candidate) => RAIL_PARTS.indexOf(candidate) > at);
	return next === undefined ? endLanding(paintedParts) : { part: next, side: "before" };
}

/** After every painted part, which is the footer when the footer paints, and the last one when it does not. */
function endLanding(paintedParts: readonly RailPart[]): Landing {
	const last = paintedParts.at(-1);
	return last === undefined ? { part: "footer", side: "after" } : { part: last, side: "after" };
}

/** The context a section is read with: the theme's NAME and the room the part has. */
function sectionContext(width: number): SectionContext {
	return { theme: getSectionThemeName(), width };
}

/**
 * The contributor the rail calls once per frame. It hands a section the same context every frame —
 * the theme's name Pi handed the widget factory (so a section paints with the host's own roles) and
 * the width the part was given — so a section never has to derive either.
 */
export const sectionRailContributor: RailContributor = {
	render: (width, rail) => buildSectionContribution(width, sectionContext(width), rail),
	// The layout re-renders a part only when its digest moves, so the built rows are what the
	// signature is made of. The last rendered width stands in for the upcoming one: the host digests a
	// part BEFORE rendering it, and a signature only has to be stable and sensitive.
	digest: (rail) => sectionRailDigest(sectionContext(sectionRenderState().frame?.width ?? 0), rail),
	handleMouse: (event, position) => handleSectionMouse(event, position),
};

/**
 * A cheap signature of everything a frame would draw: the sections, where each lands, their header
 * counts, their collapse flags, their rows, their recorded failure and the hover state. Two frames
 * that would draw the same rows have the same signature, so a change anywhere in it — a `meta` that
 * moved, a collapse, a hover, a section that started failing — reaches the host's memo as a new digest
 * and repaints.
 */
export function sectionRailDigest(ctx: SectionContext, rail: RailContributorContext): string {
	const collapsedMap = getSectionCollapsed();
	const state = sectionRenderState();
	const rendered = snapshotSections(ctx);
	const landings = resolveLandings(rendered, rail.painted);
	const sections: unknown[] = [];
	for (const section of rendered) {
		const landing = landings.get(identityOf(section)) ?? endLanding(rail.painted);
		// Where the card goes is part of what the frame draws: a new anchor or a native part that stops
		// being painted has to reach the host's memo as a new signature, or the rows never move.
		const slot = [section.owner, section.id, landing.part, landing.side];
		if (!section.visible) {
			sections.push([...slot, false]);
			continue;
		}
		const collapsed = isSectionCollapsed(collapsedMap, section);
		const body = collapsed ? [] : capBody(section.lines);
		sections.push([
			...slot,
			section.title,
			section.meta ?? null,
			collapsed,
			body.map(rowSignature),
			section.failure?.phase ?? null,
		]);
	}
	const panel = getPanelReport();
	return JSON.stringify([
		sections,
		rail.part,
		rail.painted,
		state.hovered ?? null,
		panel.source,
		themeSignature(),
	]);
}

/** One body row, flattened into a comparable string for the digest. */
function rowSignature(row: SectionLine): string {
	if (typeof row === "string") return `s:${row}`;
	return `r:${JSON.stringify([row.label, row.meta ?? "", row.glyph ?? "", row.tone ?? ""])}:${
		row.onClick === undefined ? "inert" : "acts"
	}`;
}

/**
 * What the current theme paints with. Pi hands extensions ONE live theme proxy, so identity never
 * changes on a theme switch; how the roles paint does. The host's memo keys on the same idea
 * (`lib/shell-sidebar-layout.ts:123-134`), which is why a themed row repaints when the theme changes.
 */
function themeSignature(): string {
	const theme = getSectionTheme();
	if (theme === undefined) return "no-theme";
	const roles = ["accent", "dim", "error", "muted", "success", "text", "warning"];
	try {
		return roles.map((role) => theme.fg(role, ".")).join("");
	} catch {
		return "theme-throws";
	}
}

/**
 * Answer a pointer event the host mapped into the part's frame. Only our own rows answer, and only
 * where they act: the header always does (it folds the section), a body row only when it carries
 * `onClick`.
 *
 * The position the backend hands over is the set of ROW RANGES of this part's frame, so a block may
 * sit above the host's rows as well as below them: the event is matched against the block that
 * contains it, and never against "everything after the host's rows".
 *
 * The ranges belong to ONE part and to the width that part was rendered at: the host's memo
 * re-renders a single part when its digest moves, and an event mapped at another width has no ranges
 * to be mapped onto, so both mismatches decline instead of guessing an offset.
 */
export function handleSectionMouse(
	event: unknown,
	position?: RailContributionPosition,
): RailMouseResult | undefined {
	if (position === undefined) return undefined;
	const state = sectionRenderState();
	const part = railPartNamed(position.part);
	const ranges = part === undefined ? undefined : state.partRanges?.get(part);
	if (ranges === undefined || ranges.width !== position.width) return undefined;
	const pointer = readPointer(event);
	if (pointer === undefined) return undefined;
	const block = blockAt(position, pointer.y);
	if (block === undefined) return undefined;
	const hits = ranges.blocks.find((candidate) => candidate.side === block.side)?.hits;
	if (hits === undefined) return undefined;
	const hit = hits.find((candidate) => candidate.row === pointer.y - block.start);
	if (hit === undefined) return undefined;

	if (pointer.type === "move") {
		if (hit.key === undefined) {
			// An inert row: never highlight, and let the host's own dispatch continue.
			return state.hovered === undefined ? undefined : clearHover();
		}
		if (state.hovered === hit.key) return { handled: true };
		state.hovered = hit.key;
		claimSectionHover(() => {
			clearHover();
		});
		requestSurfaceRepaint({
			cause: `section ${JSON.stringify(identityText(hit))} ${hit.kind} hover`,
			surfaces: ["rail"],
		});
		return { handled: true, render: true };
	}

	if (pointer.type === "click") {
		if (pointer.button !== "left") return undefined;
		if (hit.activate === undefined) return undefined;
		// One click, one action: the pointer stops hovering and the row's own work runs once. The drop
		// is silent — the action below asks for the frame, so a click costs one request, not two.
		dropHover();
		runActivate(hit);
		return { handled: true, render: true };
	}

	return undefined;
}

/** The painted part a position names, or `undefined` for a part the rail never wraps. */
function railPartNamed(part: string): RailPart | undefined {
	return RAIL_PARTS.find((candidate) => candidate === part);
}

/** Which of this contributor's two blocks the event's row falls in, and where that block starts. */
function blockAt(
	position: RailContributionPosition,
	y: number,
): { side: "before" | "after"; start: number } | undefined {
	const inRange = (range: RailRowRange | undefined): boolean =>
		range !== undefined && y >= range.start && y < range.end;
	if (position.before !== undefined && inRange(position.before)) {
		return { side: "before", start: position.before.start };
	}
	if (position.after !== undefined && inRange(position.after)) {
		return { side: "after", start: position.after.start };
	}
	return undefined;
}

function runActivate(hit: SectionRowHit): void {
	const activate = hit.activate;
	if (activate === undefined) return;
	try {
		activate();
	} catch (error) {
		// A plugin's `onClick` that throws must not escape into the host's pointer dispatch.
		recordFailure(hit, "onClick", error);
	}
}

/** Drop the hover state and release the shared pointer, without asking for a frame. */
function dropHover(): void {
	sectionRenderState().hovered = undefined;
	releaseSectionHover();
}

/** Drop the hover and repaint — the path the host's own "pointer left" calls. */
function clearHover(): RailMouseResult {
	const state = sectionRenderState();
	const wasHovered = state.hovered !== undefined;
	dropHover();
	if (wasHovered) requestSurfaceRepaint({ cause: "section hover cleared", surfaces: ["rail"] });
	return { handled: true, render: true };
}

/** Fold or unfold one section: persist first, then ask for the frame in the same call. */
function toggleSectionCollapsed(section: { readonly owner: string; readonly id: string }): void {
	const collapsed = isSectionCollapsed(getSectionCollapsed(), section);
	setSectionCollapsed(section.owner, section.id, !collapsed);
	requestSurfaceRepaint({
		cause: `section ${JSON.stringify(identityText(section))} → ${collapsed ? "expanded" : "collapsed"}`,
		surfaces: ["rail"],
	});
}

/**
 * The one contributor the backend holds, registered under the package's plumbing owner. Idempotent by
 * construction: the backend keeps one entry per owner, so a second arm or a second package copy never
 * doubles a card.
 */
export function installSectionRail(): void {
	setRailContributor(SECTION_RAIL_OWNER, sectionRailContributor);
}

function recordFailure(hit: SectionRowHit, phase: SectionRenderFailure["phase"], error: unknown): void {
	sectionRenderState().lastFailures.push({
		owner: hit.owner,
		id: hit.id,
		phase,
		message: error instanceof Error ? error.message : String(error),
	});
}

/** The pointer fields of a mouse event, when it has the shape the host dispatches. */
function readPointer(event: unknown): { type: string; button?: string; y: number } | undefined {
	if (typeof event !== "object" || event === null) return undefined;
	const candidate = event as { type?: unknown; button?: unknown; y?: unknown };
	if (typeof candidate.type !== "string") return undefined;
	if (typeof candidate.y !== "number" || !Number.isFinite(candidate.y)) return undefined;
	return {
		type: candidate.type,
		...(typeof candidate.button === "string" ? { button: candidate.button } : {}),
		y: candidate.y,
	};
}
