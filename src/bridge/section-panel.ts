// The section's panel drawing: the host's header and row builders, reached when they are reachable and
// reproduced byte for byte when they are not.
//
// ## What the host draws, and why we must draw it too
//
// A section must look like `AGENTS` / `CHANGES` / `STATS`. Those are drawn by gentle-shell's
// `lib/shell-panel.ts`:
//
// ```ts
// renderPanelHeader(theme, width, { title, count, countRole, open, hovered })
//   → fitPanelLine(`${paintHoverable(theme, open ? "▾" : "▸", hovered, "muted")} ${theme.fg(hovered ? HOVER_ROLE : "text", bold(title.toUpperCase()))}`, count && theme.fg(countRole ?? "muted", count), width)
// renderPanelRow(width, left, right) → fitPanelLine(`  ${left}`, right, width)
// paintHoverable(theme, text, hovered, idleRole) → hovered ? theme.fg(HOVER_ROLE, text) : theme.fg(idleRole, text)
// ```
//
// The theme comes from Pi: `ctx.ui.setWidget(key, (tui, theme) => Component)` is the documented
// hand-out, and gentle-shell obtains its own theme the same way. So this module captures that theme
// (`setSectionTheme`) instead of inventing a palette. Pi's theme also carries its `name`
// (`extensions/gentle-shell.ts:492`), which is what a section's `lines(ctx)`/`meta(ctx)` read: the
// contract hands a section the theme's NAME and the room it has, never the host's theme object
// (`src/contract/types.ts`).
//
// ## Why the fallback exists
//
// The host's builders are NOT reachable: gentle-shell is not a dependency of this package, and Pi
// loads each extension through its own jiti loader with `moduleCache: false`, so `lib/shell-panel.ts`
// is not importable and publishes no seam on any object this package is handed. Rather than claim
// otherwise, this module:
//
// 1. LOOKS, on every object the wiring hands it (`notePanelCandidate`), for the host's two builder
//    functions;
// 2. uses them when they are found, and reports `host` in the diagnostics record;
// 3. otherwise draws with the local port of the same algorithm (`renderSectionHeader` /
//    `renderSectionRow`), which `tests/bridge/section-panel.test.ts` compares byte for byte against
//    the host's code transcribed into the test, and reports `fallback` with what it looked for.
//
// ## What v2 does NOT re-implement
//
// A section body is validated by the CONTRACT (`src/contract/sections.ts`: a bad entry fails the body
// and is reported on the rendered descriptor), so the oracle's `checkSectionRows` has no second home
// here. A row that reaches this drawing is a `SectionRow` the contract accepted.
//
// ## Width
//
// Both sides measure the way pi-tui's `visibleWidth` models a row, because the host's card frame and
// its rail gate read the row with that model: an ANSI/CSI/OSC/APC sequence is zero columns, a TAB is
// three, and one GRAPHEME CLUSTER is charged as a whole. `hostColumns` ports that model; it is
// declared here because this unit ships before the card-style pipeline that will own the shared copy
// (`src/bridge/card-style-transform.ts`, T21) — the reason it is exported rather than kept private.
//
// This module is internal: `./index.ts` does not re-export it.

import { isRecord } from "../contract/input.ts";
import type { SectionRow, SectionTone } from "../contract/types.ts";

/** Columns a panel row is indented under its header (`lib/shell-panel.ts:25`). */
export const PANEL_ROW_INDENT = 2;

/** The single role every clickable host surface paints its own hover with (`lib/shell-hover.ts:33`). */
export const HOVER_ROLE: SectionTone = "warning";

/** The role a header's glyph and count use when they are not hovered (`lib/shell-panel.ts:69,74`). */
const HEADER_IDLE_ROLE = "muted";

/** The role a row's right-hand column uses (`lib/agents-widget.ts:95,410`). */
const ROW_META_ROLE = "dim";

/** The role a row's glyph uses when its `tone` is absent. */
const ROW_GLYPH_IDLE_ROLE = "muted";

/** The role a row's label uses when its `tone` is absent. */
const ROW_TEXT_IDLE_ROLE = "text";

/**
 * The theme the panel draws with: Pi's own theme, as far as this module reads it. Reached through
 * Pi's documented `setWidget` factory — the same hand-out gentle-shell's own parts take their theme
 * from — and it carries Pi's theme `name` (`extensions/gentle-shell.ts:492`).
 */
export interface PanelTheme {
	name?: string;
	fg(role: string, text: string): string;
	bold?(text: string): string;
}

/** One header, in the shape the host's `renderPanelHeader` takes (`lib/shell-panel.ts:27-38`). */
export interface PanelHeader {
	title: string;
	count?: string;
	countRole?: string;
	open: boolean;
	hovered?: boolean;
}

/**
 * The host's own builders, when a host publishes them. Only these two: a row is composed by this
 * package (glyph, label, meta with their roles), exactly as the host's own `AGENTS` rows are composed
 * (`lib/agents-widget.ts:399-412`) before handing it to `renderPanelRow`.
 */
export interface HostPanelBuilders {
	renderPanelHeader(theme: PanelTheme, width: number, header: PanelHeader): string;
	renderPanelRow(width: number, left: string, right?: string, indent?: number): string;
}

export type PanelSource = "host" | "fallback";

/** What the diagnostics record says about the frame: which drawing was used, and what it looked for. */
export interface PanelReport {
	source: PanelSource;
	/** The candidate objects that were inspected, in the order they were offered. */
	lookedAt: string[];
	/** What was missing, as a person reads it. Empty when the host's builders were found. */
	missing: string[];
	theme: "captured" | "missing";
}

interface PanelState {
	theme?: PanelTheme;
	/** The theme's own name, which is what a section's `ctx.theme` carries. */
	themeName: string;
	builders?: HostPanelBuilders;
	lookedAt: string[];
	missing: string[];
	/** One grapheme segmenter per process, created on first use: never a module-scope cache. */
	segmenter?: Intl.Segmenter;
}

/** Process-global, like every other piece of bridge state: two evaluated copies must agree. */
const PANEL_STATE: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/section-panel");

function panelHost(): Record<symbol, PanelState | undefined> {
	// SAFETY: only `panelState()` writes this key, and it re-checks the shape before trusting it, so a
	// foreign or partial value is replaced rather than used.
	return globalThis as unknown as Record<symbol, PanelState | undefined>;
}

function isPanelStateLike(value: unknown): value is PanelState {
	return isRecord(value) && Array.isArray(value.lookedAt) && Array.isArray(value.missing);
}

function panelState(): PanelState {
	const host = panelHost();
	const existing = host[PANEL_STATE];
	if (isPanelStateLike(existing)) {
		// A copy evaluated before the theme name existed left the rest in place; filling the one missing
		// field keeps its captured theme instead of dropping it.
		if (typeof existing.themeName !== "string") existing.themeName = "";
		return existing;
	}
	const created: PanelState = { themeName: "", lookedAt: [], missing: [] };
	host[PANEL_STATE] = created;
	return created;
}

/** Test-only seam; deliberately not re-exported from `./index.ts`. */
export function resetSectionPanelForTests(): void {
	const state = panelState();
	delete state.theme;
	delete state.builders;
	state.themeName = "";
	state.lookedAt = [];
	state.missing = [];
}

/**
 * Remember the theme Pi handed the widget factory. Anything without a callable `fg` is not a theme
 * and is ignored, so a foreign or partial value can never make a row throw.
 */
export function setSectionTheme(theme: unknown): void {
	const state = panelState();
	notePanelCandidate("the Pi theme", theme);
	if (!isPanelTheme(theme)) {
		delete state.theme;
		state.themeName = "";
		return;
	}
	state.theme = theme;
	state.themeName = typeof theme.name === "string" ? theme.name : "";
}

function isPanelTheme(value: unknown): value is PanelTheme {
	return isRecord(value) && typeof value.fg === "function";
}

/** The captured theme, or `undefined` before Pi has run the factory. */
export function getSectionTheme(): PanelTheme | undefined {
	return panelState().theme;
}

/**
 * The name of the captured theme: what a section's `lines(ctx)` and `meta(ctx)` receive. The empty
 * string before Pi has run the factory, which is the honest answer — a section is never read with a
 * theme name nobody declared.
 */
export function getSectionThemeName(): string {
	return panelState().themeName;
}

/**
 * Look for the host's panel builders on one object the wiring was handed. Called with every object in
 * this package's reach (the terminal's sidebar state, a rail part, the Pi theme), so the answer in the
 * diagnostics record is a measurement of this run, not a claim in a comment.
 */
export function notePanelCandidate(label: string, value: unknown): void {
	const state = panelState();
	if (!state.lookedAt.includes(label)) state.lookedAt.push(label);
	if (state.builders !== undefined) return;
	const builders = asHostPanel(value);
	if (builders !== undefined) {
		state.builders = builders;
		state.missing = [];
		return;
	}
	if (!state.missing.includes(label)) state.missing.push(label);
}

function asHostPanel(value: unknown): HostPanelBuilders | undefined {
	if (!isRecord(value)) return undefined;
	const header = value.renderPanelHeader;
	const row = value.renderPanelRow;
	if (typeof header !== "function" || typeof row !== "function") return undefined;
	// SAFETY: both members were just proved callable; the host's own signatures are the contract this
	// adapter mirrors, and a member that misbehaves takes the same failure path as a local throw.
	return value as unknown as HostPanelBuilders;
}

/** The frame's report: which drawing was used, what was looked for and what was found. */
export function getPanelReport(): PanelReport {
	const state = panelState();
	return {
		source: state.builders === undefined ? "fallback" : "host",
		lookedAt: [...state.lookedAt],
		missing: state.builders === undefined ? [...state.missing] : [],
		theme: state.theme === undefined ? "missing" : "captured",
	};
}

// ---------------------------------------------------------------------------------------------
// Width: the host's own model, ported
// ---------------------------------------------------------------------------------------------

/** Printable ASCII is one column per byte, the host's own fast path. */
const ASCII_PRINTABLE = /^[\u0020-\u007e]*$/u;

/** A code point the host charges nothing for: a combining mark, an enclosure or a format character. */
const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}]$/u;

/** The East Asian ranges the host's `visibleWidth` charges two columns, plus the emoji planes. */
function isWide(codePoint: number): boolean {
	return (
		codePoint >= 0x1100 &&
		(codePoint <= 0x115f ||
			codePoint === 0x2329 ||
			codePoint === 0x232a ||
			(codePoint >= 0x2e80 && codePoint <= 0x3247 && codePoint !== 0x303f) ||
			(codePoint >= 0x3250 && codePoint <= 0x4dbf) ||
			(codePoint >= 0x4e00 && codePoint <= 0xa4c6) ||
			(codePoint >= 0xa960 && codePoint <= 0xa97c) ||
			(codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
			(codePoint >= 0xf900 && codePoint <= 0xfaff) ||
			(codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
			(codePoint >= 0xfe30 && codePoint <= 0xfe6b) ||
			(codePoint >= 0xff01 && codePoint <= 0xff60) ||
			(codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
			(codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
			(codePoint >= 0x20000 && codePoint <= 0x3fffd))
	);
}

function graphemes(text: string): string[] {
	const state = panelState();
	let segmenter = state.segmenter;
	if (segmenter === undefined) {
		segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
		state.segmenter = segmenter;
	}
	const out: string[] = [];
	for (const entry of segmenter.segment(text)) out.push(entry.segment);
	return out;
}

/** One grapheme cluster's columns: a wide cluster is one glyph of two, otherwise one per spacing code point. */
function clusterColumns(cluster: string): number {
	const points = [...cluster];
	if (points.some((point) => isWide(point.codePointAt(0) ?? 0))) return 2;
	return points.filter((point) => !ZERO_WIDTH.test(point)).length;
}

/**
 * The columns the host charges for one row: an ANSI/CSI/OSC/APC sequence is zero, a TAB is three, and
 * a GRAPHEME CLUSTER is charged as a whole — two when it carries a wide or emoji code point, else one
 * per code point that is not a combining mark or a format character.
 *
 * This is the model pi-tui's `visibleWidth` uses, reproduced without the host's own Unicode tables:
 * the East Asian ranges at the end of this block are the ones a terminal draws two columns wide. A
 * caller that fits a row to `width` here therefore fits it for the host, which is why every contributed
 * row is measured with this and never with `String.length`. The exact table-by-table port belongs to
 * the shared width module the card-style pipeline owns (`src/bridge/card-style-transform.ts`, T21);
 * this one exists so the rail does not ship a second, different idea of a column.
 */
export function hostColumns(text: string): number {
	if (text === "") return 0;
	const expanded = text.includes("\t") ? text.replace(/\t/gu, "   ") : text;
	// Inline on purpose: a `g`-flagged `RegExp` kept in module scope carries a mutable `lastIndex`, and
	// nothing process-global here may be mutable.
	const clean = expanded.replace(
		/\u001b\[[0-9;]*[A-Za-z]|\u001b\][\s\S]*?(?:\u0007|\u001b\\)|\u001b_[\s\S]*?(?:\u0007|\u001b\\)/gu,
		"",
	);
	if (ASCII_PRINTABLE.test(clean)) return clean.length;
	let columns = 0;
	for (const cluster of graphemes(clean)) columns += clusterColumns(cluster);
	return columns;
}

// ---------------------------------------------------------------------------------------------
// The drawing
// ---------------------------------------------------------------------------------------------

/** Clips plain-or-ANSI `text` to `width` host columns with an ellipsis; SGR codes are kept. */
function clipPanelText(text: string, width: number): string {
	if (width <= 0) return "";
	if (hostColumns(text) <= width) return text;
	let clipped = "";
	// Escape sequences are zero-width units, so a clip never splits one.
	for (const unit of text.match(/\u001b\[[0-9;]*m|[\s\S]/gu) ?? []) {
		if (unit.startsWith("\u001b[")) {
			clipped += unit;
			continue;
		}
		if (hostColumns(clipped + unit) > width - 1) break;
		clipped += unit;
	}
	return `${clipped}…`;
}

/**
 * One author-written row, fitted to `width` HOST columns: a row that already fits keeps its exact
 * bytes, a wider one is cut with an ellipsis, and nothing is ever appended — padding is the panel's
 * business, and the panel pads to the same number the host measures.
 */
export function clipSectionRow(row: string, width: number): string {
	return clipPanelText(row, width);
}

/** `left` and `right` on one row exactly `width` host columns wide; `left` gives way first. */
function fitPanelLine(left: string, right: string, width: number): string {
	const target = Math.max(0, Math.floor(width));
	const rightWidth = hostColumns(right);
	const shownRight = rightWidth + 1 <= target ? right : "";
	const room = target - hostColumns(shownRight) - (shownRight ? 1 : 0);
	const shownLeft = clipPanelText(left, room);
	const pad = Math.max(0, target - hostColumns(shownLeft) - hostColumns(shownRight));
	return `${shownLeft}${" ".repeat(pad)}${shownRight}`;
}

/** Paint `text` in the shared hover role when hovered, unchanged otherwise (the host's own helper). */
export function paintHoverable(
	theme: PanelTheme | undefined,
	text: string,
	hovered: boolean,
	idleRole?: string,
): string {
	if (theme === undefined) return text;
	if (hovered) return theme.fg(HOVER_ROLE, text);
	return idleRole === undefined ? text : theme.fg(idleRole, text);
}

function paint(theme: PanelTheme | undefined, role: string, text: string): string {
	return theme === undefined ? text : theme.fg(role, text);
}

/** The host's `renderPanelHeader` when a host published it, else its own drawing, byte for byte. */
export function renderSectionHeader(theme: PanelTheme | undefined, width: number, header: PanelHeader): string {
	const host = panelState().builders;
	if (host !== undefined && theme !== undefined) return host.renderPanelHeader(theme, width, header);
	const glyph = paintHoverable(theme, header.open ? "▾" : "▸", header.hovered ?? false, HEADER_IDLE_ROLE);
	const name = header.title.toUpperCase();
	const bold = theme?.bold;
	const painted = bold === undefined ? name : bold(name);
	const title = paint(theme, header.hovered === true ? HOVER_ROLE : ROW_TEXT_IDLE_ROLE, painted);
	const count =
		header.count === undefined ? "" : paint(theme, header.countRole ?? HEADER_IDLE_ROLE, header.count);
	return fitPanelLine(`${glyph} ${title}`, count, width);
}

/**
 * One structured body row, composed the way the host's own `AGENTS` rows are
 * (`lib/agents-widget.ts:399-412`): glyph and label in the row's `tone` (or the idle roles), the
 * right-aligned `meta` in the dimmer `ROW_META_ROLE`, and every part swapped to the hover role while
 * the pointer is on it.
 */
export function renderSectionRow(
	theme: PanelTheme | undefined,
	width: number,
	row: SectionRow,
	hovered: boolean,
): string {
	const tone = row.tone ?? ROW_TEXT_IDLE_ROLE;
	const glyphRole = row.tone ?? ROW_GLYPH_IDLE_ROLE;
	const glyph = row.glyph === undefined ? "" : `${paintHoverable(theme, row.glyph, hovered, glyphRole)} `;
	const label = paintHoverable(theme, row.label, hovered, tone);
	const meta = row.meta === undefined ? "" : paintHoverable(theme, row.meta, hovered, ROW_META_ROLE);
	const host = panelState().builders;
	if (host !== undefined && theme !== undefined) {
		return host.renderPanelRow(width, `${glyph}${label}`, meta, PANEL_ROW_INDENT);
	}
	return fitPanelLine(`${" ".repeat(PANEL_ROW_INDENT)}${glyph}${label}`, meta, width);
}
