// The customize rows for tool designs: ONE `Cards` line per line that has designs.
//
// Ported from `odd-worktree/lib/shell-api/tool-design-rows.ts` (12e9b9a) and adjusted to the v2
// contract. What the contract owns and this module does not repeat:
// - the lines and their values: `toolDesignLines()` answers one line per `(scope, line)` with its
//   tools and its values in `(order, owner, id)` — never load order;
// - identity: a design is `(owner, id)` inside a line, so two owners joining one line are two VALUES
//   of one switch (a feature), and a label or a tool claim two owners cannot share is refused and
//   recorded by the contract before any row exists;
// - the selection seam: the switch is read and written through `./tool-design-wiring.ts`, which is also
//   what the resolver and the adoption pass read, so the menu, the card already on screen and the
//   contract's own `resolveToolDesignSelection` cannot disagree.
//
// What this module still owns, because the contract's projection does not carry it: a value's own
// `preview`, the tools that value paints, and the scope descriptions a line explains. Those live on
// the registration the plugin wrote, so they are read ONCE per build from the registry's stored entry
// (`entriesOf("tool-designs")`), defensively, exactly as `./bus.ts` reads a provider. This is the one
// place that reads a stored projection; a later `ToolDesignLine` carrying `scopes` would replace it.
//
// ## The names: `Card <tool>` or `Card <line>`, like `Card style` and `Card content`
//
// A row name is what a human reads: the `Cards` category already names its lines `Card <what>`
// (`extensions/gentle-shell.ts:3632,3648-3649`). An UNGROUPED design keeps the implicit tool line:
// `Card bash`, `Card mem save` (a long name keeps its TAIL, because the last words are the specific
// part). A GROUPED registration names its line: `Card tools`. Both share ONE ordinal space, so a line
// and a tool that derive the same name are told apart deterministically (`Card tools`, `Card tools 2`),
// replacing the last word so the result still passes the row-name shape.
//
// The id is never shown: a design's `label` is its value, and the persisted value is the design's id,
// so renaming a label never loses a user's choice. The line's NAME is not persisted either — the store
// is keyed by the line — so renaming a line moves nothing but the text the user reads.
//
// ## No design, no line
//
// The provider is registered when the shell API arms and its rows are rebuilt per menu build, never
// cached. With no design registered it contributes NOTHING: a session that never installed a design
// plugin must not gain an empty line. The first design to register appears on the next build with no
// re-registration.
//
// ## A change repaints the cards already drawn
//
// The action persists FIRST (the host re-reads `current()` when it repaints) and then asks for a frame
// through `requestRepaint()`: one differential `requestRender()`, because the wrapper re-reads the live
// selection on every render pass, so the cards already on screen change too. A press that changes
// nothing costs no frame.
//
// This module is internal: `./index.ts` does not re-export it.

import { isRecord } from "../contract/input.ts";
import { entriesOf } from "../contract/registry.ts";
import { toolDesignLines } from "../contract/tool-designs.ts";
import type {
	Disposer,
	Row,
	RowPreview,
	ToolDesignInput,
	ToolDesignLine,
	ToolDesignScope,
} from "../contract/types.ts";
import { registerShellApiRows, snapshotProviders } from "./bus.ts";
import { recordNotice } from "./notices.ts";
import { requestRepaint } from "./repaint.ts";
import { deriveRowLabel } from "./row-labels.ts";
import { MAX_ROW_NAME_WORDS } from "./row-names.ts";
import { TOOL_DESIGN_NATIVE, getToolDesignSelection, setToolDesignSelection } from "./tool-design-wiring.ts";

/** The rows provider's id; it is the shell API's own registration, never a plugin's. */
export const TOOL_DESIGN_ROWS_PROVIDER_ID = "shell-api.tool-designs";

/**
 * The page the host paints these rows into (`extensions/gentle-shell.ts:3632`). Declared here because
 * `./card-style-line.ts` (T21) owns the host's `Card style` line and this unit must not depend on it;
 * the value is the host's category name and it is not ours to rename.
 */
export const HOST_CARD_STYLE_CATEGORY = "Cards";

/** The word a design line starts with: the `Cards` category's own vocabulary. */
const TOOL_LINE_PREFIX = "Card";

/** The word the host's own card shows as a value; the stored identity stays `TOOL_DESIGN_NATIVE`. */
export const TOOL_DESIGN_DEFAULT_LABEL = "default";

/** The word a tool name that derives to nothing still reads as (`deriveRowLabel` returned ""). */
const TOOL_NAME_FALLBACK = "tool";

/** The word a line id that derives to nothing still reads as. */
const LINE_NAME_FALLBACK = "line";

/** The registry surface the stored registrations live on. */
const TOOL_DESIGN_SURFACE = "tool-designs";

/**
 * One live registration, as this module needs it: the input the plugin wrote, plus the identity the
 * contract stored it under. A following design contributes no value, so it is skipped.
 */
interface LiveDesign {
	readonly owner: string;
	readonly id: string;
	readonly scope: "tool" | "line";
	readonly line: string;
	readonly tools: readonly string[];
	readonly design: ToolDesignInput;
}

/** Every live registration, read defensively: a value another copy left is skipped, never trusted. */
function liveDesigns(): LiveDesign[] {
	const designs: LiveDesign[] = [];
	for (const entry of entriesOf(TOOL_DESIGN_SURFACE)) {
		const value = entry.value;
		if (!isRecord(value)) continue;
		// A following design takes no label, paints no line and draws no card.
		if (isRecord(value["follow"])) continue;
		const owner = value["owner"];
		const id = value["id"];
		const line = value["line"];
		const scope = value["scope"];
		const tools = value["tools"];
		const design = value["design"];
		if (typeof owner !== "string" || typeof id !== "string" || typeof line !== "string") continue;
		if (scope !== "tool" && scope !== "line") continue;
		if (!Array.isArray(tools) || !tools.every((tool) => typeof tool === "string")) continue;
		if (!isRecord(design)) continue;
		designs.push({
			owner,
			id,
			scope,
			line,
			tools: tools as readonly string[],
			// SAFETY: `design` is the plugin's own registration object, which the contract validated field
			// by field before storing it; this module only calls what it declared.
			design: design as unknown as ToolDesignInput,
		});
	}
	return designs;
}

/** The design a line's value names, or `undefined` when its registration is not readable. */
function liveOf(designs: readonly LiveDesign[], line: ToolDesignLine, owner: string, id: string): LiveDesign | undefined {
	return designs.find(
		(candidate) =>
			candidate.owner === owner && candidate.id === id && candidate.line === line.line && candidate.scope === line.scope,
	);
}

/** The scope that owns this design's calls of one tool, or `undefined` when it claims every call. */
function scopeOf(design: ToolDesignInput, tool: string): ToolDesignScope | undefined {
	const perTool = design.scopes;
	if (isRecord(perTool)) {
		const scoped = perTool[tool];
		if (isScope(scoped)) return scoped;
	}
	return isScope(design.scope) ? design.scope : undefined;
}

function isScope(value: unknown): value is ToolDesignScope {
	return isRecord(value) && typeof value["description"] === "string" && typeof value["matches"] === "function";
}

/** One distinct scope of a line, with the tools whose calls it owns. */
interface ScopeGroup {
	readonly scope: ToolDesignScope;
	readonly description: string;
	readonly tools: string[];
}

/**
 * The scopes a line attaches to its claims, grouped by SCOPE OBJECT: one line is one switch per call of
 * a tool, so the object is what says two claims mean the same thing.
 */
function scopeGroups(line: ToolDesignLine, designs: readonly LiveDesign[]): ScopeGroup[] {
	const groups: ScopeGroup[] = [];
	for (const value of line.values) {
		const live = liveOf(designs, line, value.owner, value.id);
		if (live === undefined) continue;
		for (const tool of live.tools) {
			const scope = scopeOf(live.design, tool);
			if (scope === undefined) continue;
			const known = groups.find((group) => group.scope === scope);
			if (known === undefined) groups.push({ scope, description: scope.description, tools: [tool] });
			else if (!known.tools.includes(tool)) known.tools.push(tool);
		}
	}
	return groups;
}

/**
 * A line's scope text, inside the SAME preview row: nothing to say when no claim of the line is
 * scoped; one scope shared by every scoped claim prints a single ` — scope: <description>` byte for
 * byte; several DISTINCT scopes print ` — scope: <tool[, tool]>: <description>` per scope, joined by
 * `; `. Either way it joins the preview's first line, so nothing gains a second row, a value or a row
 * kind.
 */
function withScopeText(preview: RowPreview, groups: readonly ScopeGroup[]): RowPreview {
	if (groups.length === 0) return preview;
	const text = groups
		.map((group) =>
			groups.length === 1
				? `— scope: ${group.description}`
				: `— scope: ${group.tools.join(", ")}: ${group.description}`,
		)
		.join("; ");
	return { title: preview.title, sample: `${firstSampleRow(preview.sample)} ${text}` };
}

/** A line source's readable words, clamped so `Card` plus them fits the row-name word limit. */
function sourceWords(scope: "tool" | "line", source: string): string[] {
	const derived = deriveRowLabel(source);
	const fallback = scope === "tool" ? TOOL_NAME_FALLBACK : LINE_NAME_FALLBACK;
	const words = derived === "" ? [fallback] : derived.split(" ").filter((word) => word !== "");
	const budget = Math.max(1, MAX_ROW_NAME_WORDS - 1);
	return words.length > budget ? words.slice(words.length - budget) : words;
}

/** One line with the name the menu shows for it. */
interface ToolDesignLineName {
	scope: "tool" | "line";
	line: string;
	name: string;
	tools: string[];
}

/**
 * The line name of every line that has designs, in creation order: `Card <words>`, made unique the way
 * sections are — the readable name, then the lowest free ordinal (replacing the last word when the base
 * already uses the full word limit, so the result still passes the shape rule).
 */
function toolDesignLineNames(): ToolDesignLineName[] {
	const taken = new Set<string>();
	return toolDesignLines().map((line) => {
		const base = [TOOL_LINE_PREFIX, ...sourceWords(line.scope, line.line)].join(" ");
		let name = base;
		let suffix = 2;
		while (taken.has(name)) {
			const words = base.split(" ");
			const kept = words.slice(0, MAX_ROW_NAME_WORDS - 1);
			name = `${kept.join(" ")} ${suffix++}`;
		}
		taken.add(name);
		return { scope: line.scope, line: line.line, name, tools: [...line.tools] };
	});
}

/** What the selected value of one line is right now: a design id, or the reserved native identity. */
function currentOn(line: string): string {
	return getToolDesignSelection(line) ?? TOOL_DESIGN_NATIVE;
}

/**
 * Persist one line's value and repaint the cards already drawn.
 *
 * Nothing at all happens when the stored value is already the one picked: a press that changes nothing
 * must not cost a frame.
 */
function selectDesign(line: string, id: string): void {
	if (currentOn(line) === id) return;
	setToolDesignSelection(line, id);
	requestRepaint();
}

/** The first row of a sample: a Cards value draws ONE row, so only its first line is used. */
function firstSampleRow(sample: string): string {
	return sample.split(/\r?\n/u)[0] ?? sample;
}

/** What a design's fallback preview says it paints. */
function designTarget(tools: readonly string[]): string {
	if (tools.length === 1) return `${tools[0] ?? "the tool"}'s own card`;
	return `the ${tools.join(", ")} cards`;
}

/**
 * The preview one value shows. A design that declared one keeps it — a throw or a value that is not
 * `{ title, sample }` falls back to a literal depiction, because a preview runs while the menu is
 * rendered and must never be able to break it. Whatever it returns, a Cards value draws ONE row: the
 * sample's first line.
 */
function previewOf(
	designs: readonly LiveDesign[],
	line: ToolDesignLine,
	owner: string,
	id: string,
	label: string,
	tools: readonly string[],
): RowPreview {
	const live = liveOf(designs, line, owner, id);
	if (live !== undefined && typeof live.design.preview === "function") {
		try {
			const shown: unknown = live.design.preview();
			if (isRecord(shown) && typeof shown["title"] === "string" && typeof shown["sample"] === "string") {
				return { title: shown["title"], sample: firstSampleRow(shown["sample"]) };
			}
		} catch {
			// A throwing (or malformed) preview loses its own picture and nothing else: the literal
			// depiction below is what this value falls back to.
		}
	}
	const description = live?.design.description;
	return {
		title: `${HOST_CARD_STYLE_CATEGORY} · ${label}`,
		sample: firstSampleRow(
			typeof description === "string" ? description : `${label}: rewrites the rows ${designTarget(tools)} produced`,
		),
	};
}

/**
 * The host's own card, untouched. It SHOWS `default` (the word the user reads) while the stored value
 * stays `native`: the selection is identity, so a saved choice survives the rename.
 */
function nativeRow(line: ToolDesignLine, setting: string, scopes: readonly ScopeGroup[]): Row {
	const subject = line.tools.join(", ");
	return {
		label: () => setting,
		choice: {
			setting,
			value: TOOL_DESIGN_DEFAULT_LABEL,
			// Identity, never the displayed text: a renamed label cannot lose the user's choice.
			current: () => currentOn(line.line) === TOOL_DESIGN_NATIVE,
		},
		preview: () =>
			withScopeText(
				{
					title: `${HOST_CARD_STYLE_CATEGORY} · ${setting}`,
					sample: `${setting}: the host's own card for ${subject}, untouched`,
				},
				scopes,
			),
		action: () => selectDesign(line.line, TOOL_DESIGN_NATIVE),
	};
}

/** One value of one line. The visible text is the design's label; the stored value is its id. */
function designRow(line: ToolDesignLine, setting: string, scopes: readonly ScopeGroup[], designs: readonly LiveDesign[]): Row[] {
	return line.values.map((value) => {
		const live = liveOf(designs, line, value.owner, value.id);
		const tools = live === undefined ? [...line.tools] : [...live.tools];
		return {
			label: () => setting,
			choice: {
				setting,
				value: value.label,
				current: () => currentOn(line.line) === value.id,
			},
			preview: () => withScopeText(previewOf(designs, line, value.owner, value.id, value.label, tools), scopes),
			action: () => selectDesign(line.line, value.id),
		};
	});
}

/** The rows of one menu build: nothing without a design, one line per line that has one. */
function designRows(): Row[] {
	const lines = toolDesignLines();
	if (lines.length === 0) return [];
	// ONE registry read per build, so the menu never walks it per value or per preview.
	const designs = liveDesigns();
	const rows: Row[] = [];
	for (const named of toolDesignLineNames()) {
		const line = lines.find((candidate) => candidate.scope === named.scope && candidate.line === named.line);
		if (line === undefined) continue;
		const scopes = scopeGroups(line, designs);
		rows.push(nativeRow(line, named.name, scopes));
		for (const row of designRow(line, named.name, scopes, designs)) rows.push(row);
	}
	return rows;
}

interface ToolDesignRowsState {
	/** The live provider's disposer, while the shell API has it registered. */
	dispose?: () => void;
}

/** Stable process-global slot, like every other piece of state: two copies must agree. */
const ROWS_STATE: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/tool-designs.rows");

function rowsHost(): Record<symbol, ToolDesignRowsState | undefined> {
	// SAFETY: only `rowsState()` writes this key, and it re-checks the shape before trusting a value
	// left behind by another copy or an older load.
	return globalThis as unknown as Record<symbol, ToolDesignRowsState | undefined>;
}

function rowsState(): ToolDesignRowsState {
	const host = rowsHost();
	const existing = host[ROWS_STATE];
	if (existing !== undefined && (existing.dispose === undefined || typeof existing.dispose === "function")) {
		return existing;
	}
	const created: ToolDesignRowsState = {};
	host[ROWS_STATE] = created;
	return created;
}

/**
 * Register the design lines for this process and return a disposer that withdraws them.
 *
 * Call it when the shell API arms; it needs no `tui` and no capture. Installing twice is a no-op, so a
 * second arm or a second loaded copy of this package cannot contribute the lines twice.
 */
export function installToolDesignRows(): () => void {
	const state = rowsState();
	if (state.dispose === undefined) {
		// The bus replaces a provider that reuses an id. This id is the shell API's own, so a provider
		// another copy of this package registered first keeps it: replacing it would silently take a
		// provider the user already has off the menu, and hiding it from the diagnostics record would
		// make the report lie about it.
		if (snapshotProviders().some((provider) => provider.id === TOOL_DESIGN_ROWS_PROVIDER_ID)) {
			recordNotice(
				`the rows provider id ${JSON.stringify(TOOL_DESIGN_ROWS_PROVIDER_ID)} is already registered, ` +
					"so the tool-design line cannot be added; the other provider keeps it.",
			);
			// This call installed nothing, so it owns nothing and must withdraw nothing: a disposer bound
			// to the shared slot would remove whichever provider a LATER install put there.
			return () => {};
		}
		state.dispose = registerShellApiRows({
			id: TOOL_DESIGN_ROWS_PROVIDER_ID,
			page: { host: HOST_CARD_STYLE_CATEGORY },
			// Rebuilt per build, never cached: a design registered later shows up with no re-registration.
			rows: () => designRows(),
		});
	}
	let withdrawn = false;
	const dispose: Disposer = () => {
		if (withdrawn) return;
		withdrawn = true;
		const current = state.dispose;
		state.dispose = undefined;
		current?.();
	};
	return dispose;
}

/** Test-only seam; deliberately not re-exported from `./bridge/index.ts`. */
export function resetToolDesignRowStateForTests(): void {
	const state = rowsState();
	const dispose = state.dispose;
	state.dispose = undefined;
	dispose?.();
}
