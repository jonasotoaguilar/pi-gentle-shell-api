// T8 / S2, S5: a card style is one VALUE on the host's single `Card style` line.
//
// The style draws CHROME around a card the host already measured and drew: it never measures, never
// parses a drawn line back apart and never decides where the card sits. What it declares is three
// optional callbacks — `top`, `line`, `bottom` — called per card and never at registration.
//
// Three things are guarded here, and none of them is a join point:
//
// - `id` is keyed `(owner, id)`, so a re-registration replaces in place and that replacement is
//   REPORTED. A silent takeover is exactly what two plugins must never experience.
// - `label` is the value a human reads on the ONE `Card style` line, so it must be unique across
//   every owner on that line. A second declaration reading the same words is refused whole and the
//   report names the owner that holds it; labels that read alike cannot be told apart on a switch.
// - the host's own values (`RESERVED_CARD_STYLES`) are refused as ids AND as labels. That is the one
//   rule that keeps a plugin from impersonating the host's own framing, and it is also why a
//   selection naming one of them answers `native` instead of `missing`.
//
// `rowLabel` is a visible name like every other one, so it is claimed on its own surface and a
// cross-owner conflict is disambiguated (`plain`, then `plain · owner`) rather than refused. An
// absent one reads as the `label`, which the line already guarantees to be unique.
//
// A `frame` callback that throws (or answers something that is not a string) drops exactly that
// card's frame: the host's own lines are drawn unstyled, the failure is reported once on the owner's
// report, and nothing of it can reach the transcript.
//
// `preview` is the style's OWN depiction of its value, the field the oracle's
// `CardStyleRegistration` carried and this contract lacked. It is optional, refused when it is not a
// function, and asked lazily through `cardStylePreview` rather than at registration — a preview runs
// while the customize menu is being rendered. A preview that throws, or that answers anything but
// `{ title, sample }` (including a payload from a schema this contract does not know), is refused the
// same way a failing frame is: it is reported once as `provider-threw`, the caller is handed no
// picture and draws its own literal instead, and no exception reaches the menu. Absent is not a
// failure, and a style that declares none keeps exactly the shape it had before this field existed.

import { describeValue, isRecord, isText, readField, readFunction } from "./input.ts";
import { claimName, displayName, release } from "./names.ts";
import { compareOrdered, sortableOrder, type Ordered } from "./order.ts";
import { checkOwner } from "./owner.ts";
import { ID_RULE, entriesOf, installEntry, mutationLog, noop, readId, recordRefusal } from "./registry.ts";
import type {
	CardPaint,
	CardStyle,
	CardStyleContext,
	CardStyleFrame,
	CardStyleInput,
	CardStyleLineContext,
	CardStyleSelection,
	CardStyleValue,
	Disposer,
	RowPreview,
} from "./types.ts";

/** The keyed surface card styles live on, and the two named surfaces their texts are claimed on. */
const CARD_STYLE_SURFACE = "card-styles";
const CARD_STYLE_ROW_LABEL_SURFACE = "card-style.rowLabel";
const CARD_STYLE_NAME_SURFACE = "card-style.name";

/**
 * The key of the one switch this surface fills. The host paints a single `Card style` line, so the
 * switch has no id of its own and the line's name is the key a host stores.
 */
const CARD_STYLE_SWITCH = "style";

/**
 * The values the host's own `Card style` line already carries: `native` is its pass-through, and
 * `neon` / `float` are its own two styles. A plugin style may take none of them, as an id or as a
 * label, because the line would then show one value twice.
 */
export const RESERVED_CARD_STYLES: readonly string[] = Object.freeze(["native", "neon", "float"]);

const RESERVED_RULE = `the host's own Card style values (${RESERVED_CARD_STYLES.map((value) => JSON.stringify(value)).join(", ")})`;

const LABEL_RULE = "`label` must be a non-empty string: it is the value a human reads on the Card style line";

const ROW_LABEL_RULE = "`rowLabel`, when declared, must be a non-empty string: it is the text the toggle reads";

const NAME_RULE = "`name`, when declared, must be a non-empty string: it is the plugin's INTEGRATIONS line";

const FRAME_RULE =
	"`frame` must declare at least one of `top(ctx)`, `line(ctx)` and `bottom(ctx)`, each a function returning the chrome as a string; a style that paints nothing is not a style";

const CALLBACK_RULE = "every frame callback, when declared, must be a function";

const PREVIEW_RULE =
	"`preview`, when declared, must be a function `() => ({ title, sample })`: it is this value's depiction in the customize preview";

/** One frame phase: the name a report uses and the callback it names. */
type FramePhase = "top" | "line" | "bottom";

/** Why a frame stopped being drawn, kept as data so the report can name the phase and the cause. */
interface FrameFailure {
	readonly phase: FramePhase;
	readonly cause: string;
}

type ChromeDraw = { readonly ok: true; readonly text?: string } | { readonly ok: false; readonly failure: FrameFailure };
type LineDraw = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly failure: FrameFailure };

/**
 * Register a card style, or replace the one this owner already declared under the same id. The
 * registry key is `(owner, id)`, so a replacement keeps the position the registration earned, and the
 * names the previous declaration claimed are released so a renamed style leaves no phantom conflict.
 */
export function registerCardStyle(owner: string, input: CardStyleInput): Disposer {
	const askedKey = String(readField(input, "id"));
	const ownerIssue = checkOwner(owner);
	if (ownerIssue !== undefined) {
		recordRefusal(owner, CARD_STYLE_SURFACE, askedKey, "invalid-owner", ownerIssue.detail);
		return noop;
	}
	const id = readId(readField(input, "id"));
	if (id === undefined) {
		recordRefusal(owner, CARD_STYLE_SURFACE, askedKey, "invalid-id", ID_RULE);
		return noop;
	}
	const label = readField(input, "label");
	if (!isText(label)) {
		recordRefusal(owner, CARD_STYLE_SURFACE, id, "invalid-name", LABEL_RULE);
		return noop;
	}
	// The host's own values read the same on the line as a plugin's would, so they are refused as ids
	// and as labels. One code covers the one set they belong to; the detail names which field took it.
	if (RESERVED_CARD_STYLES.includes(id)) {
		recordRefusal(owner, CARD_STYLE_SURFACE, id, "reserved-label", reservedDetail("id", id, id));
		return noop;
	}
	if (RESERVED_CARD_STYLES.includes(label)) {
		recordRefusal(owner, CARD_STYLE_SURFACE, id, "reserved-label", reservedDetail("label", label, id));
		return noop;
	}
	const rowLabel = readField(input, "rowLabel");
	if (rowLabel !== undefined && !isText(rowLabel)) {
		recordRefusal(owner, CARD_STYLE_SURFACE, id, "invalid-name", ROW_LABEL_RULE);
		return noop;
	}
	const name = readField(input, "name");
	if (name !== undefined && !isText(name)) {
		recordRefusal(owner, CARD_STYLE_SURFACE, id, "invalid-name", NAME_RULE);
		return noop;
	}
	const frameCheck = readFrame(readField(input, "frame"));
	if ("problem" in frameCheck) {
		recordRefusal(owner, CARD_STYLE_SURFACE, id, "invalid-provider", frameCheck.problem);
		return noop;
	}
	// The style's own depiction is optional, so only its SHAPE is checked here; what it answers is
	// checked where it is asked (`cardStylePreview`), because a shape cannot be proven by reading a
	// function. `invalid-provider` is the code this surface already refuses an uncallable callback with.
	const declaredPreview = readField(input, "preview");
	const preview = readFunction<() => RowPreview>(declaredPreview);
	if (declaredPreview !== undefined && preview === undefined) {
		recordRefusal(owner, CARD_STYLE_SURFACE, id, "invalid-provider", PREVIEW_RULE);
		return noop;
	}
	const order = sortableOrder(readField(input, "order"));

	// The identity this registration replaces is excluded from the duplicate-label search: a
	// replacement is the same value of the same switch, not a second one.
	const live = liveCardStyles();
	const clash = live.find((candidate) => candidate.label === label && !(candidate.owner === owner && candidate.id === id));
	if (clash !== undefined) {
		recordRefusal(
			owner,
			CARD_STYLE_SURFACE,
			id,
			"duplicate-value",
			`label ${JSON.stringify(label)} is already used by card style ${JSON.stringify(clash.id)} of owner ` +
				`${JSON.stringify(clash.owner)}, so owner ${JSON.stringify(owner)} cannot read it on the Card style line too; ` +
				"two values reading the same cannot be told apart on one switch",
		);
		return noop;
	}

	const preceding = live.find((candidate) => candidate.owner === owner && candidate.id === id);
	const stored: CardStyle = Object.freeze({
		owner,
		id,
		label,
		...(isText(rowLabel) ? { rowLabel } : {}),
		...(isText(name) ? { name } : {}),
		...(order === undefined ? {} : { order }),
		frame: frameCheck.frame,
		// Absent, not `undefined`: a style that declared no preview keeps the exact shape it had before
		// this field existed, which is what the bridge's derived literal already relies on.
		...(preview === undefined ? {} : { preview }),
	});
	const disposeEntry = installEntry(CARD_STYLE_SURFACE, owner, id, stored);
	if (isText(rowLabel)) claimName(CARD_STYLE_ROW_LABEL_SURFACE, owner, rowLabel);
	if (isText(name)) claimName(CARD_STYLE_NAME_SURFACE, owner, name);
	// Claims are counted per owner, so releasing the previous declaration after claiming the new one
	// leaves a shared name claimed exactly once.
	if (preceding !== undefined) releaseCardStyleNames(preceding);

	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		// A replacement already released these names; releasing them again would take the claim away
		// from the registration that replaced it.
		if (cardStyleOf(owner, id) === stored) releaseCardStyleNames(stored);
		disposeEntry();
	};
}

/**
 * What draws this card right now: the live style the user selected, `native` when there is no
 * selection or when it names one of the host's own values, and `missing` when the style it names was
 * withdrawn. Never throws: the store is the host's code and the reader answers `undefined` for every
 * failure of it.
 */
export function selectCardStyle(readSelection: (key: string) => string | undefined): CardStyleSelection {
	const stored = readSelection(CARD_STYLE_SWITCH);
	// A host stores its own style as the selection all the time (`neon`, `float`), which is the host's
	// framing and not a plugin style that went missing.
	if (stored === undefined || RESERVED_CARD_STYLES.includes(stored)) return Object.freeze({ kind: "native" });
	// Ids may repeat across owners (the identity is `(owner, id)`), so the live style is looked for in
	// the contract's own order: the same state always answers the same style.
	const style = sortedCardStyles(liveCardStyles()).find((candidate) => candidate.id === stored);
	if (style === undefined) return Object.freeze({ kind: "missing", id: stored });
	return Object.freeze({ kind: "design", style });
}

/**
 * Every value the host paints on its `Card style` line, in `(order, owner, id)` order and never in
 * load order, so the two owners' styles always appear and a reload cannot move either of them.
 */
export function cardStyleValues(): readonly CardStyleValue[] {
	return Object.freeze(
		sortedCardStyles(liveCardStyles()).map((style) =>
			Object.freeze({ owner: style.owner, id: style.id, label: style.label, rowLabel: rowLabelOf(style) }),
		),
	);
}

/**
 * Draw one card with one style: the top chrome, every body row through `line(ctx)`, the bottom
 * chrome. A callback that throws or answers a non-string drops the whole frame — the host's own lines
 * come back untouched — and is reported on the style's owner. Never throws.
 */
export function frameCard(style: CardStyle, card: CardPaint): readonly string[] {
	const ctx: CardStyleContext = Object.freeze({
		width: card.width,
		...(card.title === undefined ? {} : { title: card.title }),
		...(card.hint === undefined ? {} : { hint: card.hint }),
	});
	const top = drawChrome(style, "top", ctx);
	if (!top.ok) return dropFrame(style, top.failure, card);

	const body: string[] = [];
	const line = style.frame.line;
	if (line === undefined) {
		// A style that draws no side chrome still frames the card's top and bottom, so its body is the
		// host's own rows and nothing is lost by not calling a callback it did not declare.
		body.push(...card.lines);
	} else {
		for (const [index, text] of card.lines.entries()) {
			const drawn = drawLine(line, { ...ctx, text, first: index === 0 });
			if (!drawn.ok) return dropFrame(style, drawn.failure, card);
			body.push(drawn.text);
		}
	}

	const bottom = drawChrome(style, "bottom", ctx);
	if (!bottom.ok) return dropFrame(style, bottom.failure, card);
	return Object.freeze([
		...(top.text === undefined ? [] : [top.text]),
		...body,
		...(bottom.text === undefined ? [] : [bottom.text]),
	]);
}

/**
 * The style's own depiction of its value, or `undefined` when it declared none or when asking it
 * failed. A preview runs while the customize menu is being rendered, so it must not be able to break
 * it: a throw or an answer that is not `{ title, sample }` loses only this picture, the caller draws
 * its own literal, and the failure is reported once on the style's owner. Never throws.
 */
export function cardStylePreview(style: CardStyle): RowPreview | undefined {
	const preview = style.preview;
	if (preview === undefined) return undefined;
	let shown: unknown;
	try {
		shown = preview();
	} catch (error) {
		reportProviderThrew(
			style,
			`the \`preview\` of card style ${styleName(style)} threw (${errorText(error)}); ` +
				"the menu draws its own literal instead",
		);
		return undefined;
	}
	const depiction = readPreview(shown);
	if (depiction === undefined) {
		reportProviderThrew(
			style,
			`the \`preview\` of card style ${styleName(style)} answered with ${describeValue(shown)} instead of ` +
				"`{ title, sample }`; the menu draws its own literal instead",
		);
		return undefined;
	}
	return depiction;
}

/** One answer that is a depiction: both halves text, and nothing else kept. */
function readPreview(value: unknown): RowPreview | undefined {
	if (!isRecord(value)) return undefined;
	const title = value["title"];
	const sample = value["sample"];
	if (typeof title !== "string" || typeof sample !== "string") return undefined;
	return Object.freeze({ title, sample });
}

/** Read one registration's `frame` into the three callbacks, refusing what can never draw. */
function readFrame(value: unknown): { readonly frame: CardStyleFrame } | { readonly problem: string } {
	if (!isRecord(value)) return { problem: `${describeValue(value)}; ${FRAME_RULE}` };
	const top = readCallback<CardStyleContext>(value, "top");
	if ("problem" in top) return { problem: top.problem };
	const line = readCallback<CardStyleLineContext>(value, "line");
	if ("problem" in line) return { problem: line.problem };
	const bottom = readCallback<CardStyleContext>(value, "bottom");
	if ("problem" in bottom) return { problem: bottom.problem };
	if (top.callback === undefined && line.callback === undefined && bottom.callback === undefined) {
		return { problem: `it declares none of top, line, bottom; ${FRAME_RULE}` };
	}
	return {
		frame: Object.freeze({
			...(top.callback === undefined ? {} : { top: top.callback }),
			...(line.callback === undefined ? {} : { line: line.callback }),
			...(bottom.callback === undefined ? {} : { bottom: bottom.callback }),
		}),
	};
}

/** One declared callback, or the reason it is not one. Absent is not a problem: every one is optional. */
function readCallback<Ctx>(
	source: Record<string, unknown>,
	field: FramePhase,
): { readonly callback?: (ctx: Ctx) => string } | { readonly problem: string } {
	const value = source[field];
	if (value === undefined) return {};
	const callback = readFunction<(ctx: Ctx) => string>(value);
	if (callback === undefined) return { problem: `\`${field}\` is ${describeValue(value)}; ${CALLBACK_RULE}` };
	return { callback };
}

/** Draw the top or bottom chrome, or the failure that cost the frame. Absent draws nothing. */
function drawChrome(style: CardStyle, phase: "top" | "bottom", ctx: CardStyleContext): ChromeDraw {
	const callback = phase === "top" ? style.frame.top : style.frame.bottom;
	if (callback === undefined) return { ok: true };
	return drawString(() => callback(ctx), phase);
}

/** Draw one body row, or the failure that cost the frame. */
function drawLine(callback: (ctx: CardStyleLineContext) => string, ctx: CardStyleLineContext): LineDraw {
	return drawString(() => callback(ctx), "line");
}

/**
 * Call one callback and keep its answer only when it is a string. A throw is a failure of the frame
 * and never of the render, so it is returned as data: the transcript is not a place where a plugin's
 * exception may land.
 */
function drawString(draw: () => unknown, phase: FramePhase): LineDraw {
	let produced: unknown;
	try {
		produced = draw();
	} catch (error) {
		return { ok: false, failure: { phase, cause: `threw (${errorText(error)})` } };
	}
	if (typeof produced !== "string") {
		return {
			ok: false,
			failure: {
				phase,
				cause: `answered with ${describeValue(produced)} instead of the chrome as a string`,
			},
		};
	}
	return { ok: true, text: produced };
}

/** Report the failure and hand the host its own card back, drawn exactly as it drew it. */
function dropFrame(style: CardStyle, failure: FrameFailure, card: CardPaint): readonly string[] {
	reportFrameFailure(style, failure);
	return Object.freeze([...card.lines]);
}

/**
 * Report one frame that was dropped, ONCE. A frame is drawn on every pass for every card, so an
 * unchanged failure is one fact about one style and not one fact per frame.
 */
function reportFrameFailure(style: CardStyle, failure: FrameFailure): void {
	reportProviderThrew(
		style,
		`the ${failure.phase} of card style ${styleName(style)} ${failure.cause}; this card is drawn with the host's own frame`,
	);
}

/**
 * Report one callback of one style that could not answer, ONCE. A frame is drawn on every pass and a
 * preview on every menu build, so an unchanged failure is one fact about one style and not one fact
 * per pass. `provider-threw` is the code this surface already reports a failing callback with.
 */
function reportProviderThrew(style: { readonly owner: string; readonly id: string }, detail: string): void {
	const seen = mutationLog(style.owner).refused.some(
		(entry) => entry.surface === CARD_STYLE_SURFACE && entry.code === "provider-threw" && entry.detail === detail,
	);
	if (seen) return;
	recordRefusal(style.owner, CARD_STYLE_SURFACE, style.id, "provider-threw", detail);
}

/** One style named for a report, so every failure sentence identifies the same pair the same way. */
function styleName(style: { readonly owner: string; readonly id: string }): string {
	return `${JSON.stringify(style.id)} of owner ${JSON.stringify(style.owner)}`;
}

/** The toggle text: the author's own name through the policy, or the label, already unique on the line. */
function rowLabelOf(style: CardStyle): string {
	if (style.rowLabel === undefined) return style.label;
	return displayName(CARD_STYLE_ROW_LABEL_SURFACE, style.owner, style.rowLabel) ?? style.rowLabel;
}

/** One refusal sentence for a reserved value, naming the field that took it and the set it came from. */
function reservedDetail(field: "id" | "label", value: string, id: string): string {
	return (
		`${field} ${JSON.stringify(value)} is one of ${RESERVED_RULE} for card style ${JSON.stringify(id)}, ` +
		"so the line would show the host's own value twice; pick a value of your own"
	);
}

/** Every stored style, read from the registry so no second copy of the state can disagree with it. */
function liveCardStyles(): CardStyle[] {
	const styles: CardStyle[] = [];
	for (const entry of entriesOf(CARD_STYLE_SURFACE)) {
		if (isStoredCardStyle(entry.value)) styles.push(entry.value);
	}
	return styles;
}

function cardStyleOf(owner: string, id: string): CardStyle | undefined {
	return liveCardStyles().find((candidate) => candidate.owner === owner && candidate.id === id);
}

function isStoredCardStyle(value: unknown): value is CardStyle {
	if (!isRecord(value)) return false;
	return isText(value["owner"]) && isText(value["id"]) && isText(value["label"]) && isRecord(value["frame"]);
}

/** `(order, owner, id)`, so the line is the same sequence on every reload. */
function sortedCardStyles(styles: readonly CardStyle[]): readonly CardStyle[] {
	return [...styles].sort((left, right) => compareOrdered(orderedOf(left), orderedOf(right)));
}

function orderedOf(style: CardStyle): Ordered {
	return { owner: style.owner, id: style.id, ...(style.order === undefined ? {} : { order: style.order }) };
}

/** Release every visible name one declaration claimed, so a replacement leaves no phantom collision. */
function releaseCardStyleNames(style: CardStyle): void {
	if (style.rowLabel !== undefined) release(style.owner, CARD_STYLE_ROW_LABEL_SURFACE, style.rowLabel);
	if (style.name !== undefined) release(style.owner, CARD_STYLE_NAME_SURFACE, style.name);
}

/** The message a thrown value reads as, without trusting it to have a `message`. */
function errorText(error: unknown): string {
	if (error instanceof Error) return error.message;
	return describeValue(error);
}
