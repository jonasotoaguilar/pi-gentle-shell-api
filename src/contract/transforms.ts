// T9 / S2, S5: one ordered pass over the conversation's lines, keyed by `(owner, id)`.
//
// The original API identified a transform by its registration index, so two plugins that picked the
// same `order` were decided by load order — a reload could move the frame. Here a transform declares
// an owner and an id, the registry keys `(owner, id)` (so a same-owner repeat replaces in place and
// two owners with one id are two transforms), and the pass is ordered `(order, owner, id)` by the one
// comparator the other surfaces use.
//
// `applyTransforms` is the pipeline: it starts from the input lines, hands each transform the previous
// transform's output, and clips every returned line to the terminal's width, so no transform can
// widen a frame the host measured. It returns a new frozen array and never edits the input.
//
// A transform that throws, or answers something that is not an array of strings, is skipped for that
// pass only: the pass continues from the previous output and the failure lands once on the owner's
// report per `(owner, id, cause)`. A transform runs on every frame, so an unchanged failure is one
// fact about one declaration, not one fact per frame.
//
// The `rows` context is the host's map of which child drew which line. It is validated on arrival and
// dropped whole when any member is malformed: a transform must never act on half a map.

import { describeValue, isRecord, isText, readField, readFunction } from "./input.ts";
import { claimName, release } from "./names.ts";
import { compareOrdered, sortableOrder } from "./order.ts";
import { checkOwner } from "./owner.ts";
import { ID_RULE, entriesOf, installEntry, mutationLog, noop, readId, recordRefusal } from "./registry.ts";
import type { Disposer, Transform, TransformContext, TransformInput, TransformRow } from "./types.ts";

/** The keyed surface transforms live on, and the named surface their INTEGRATIONS line is on. */
const TRANSFORM_SURFACE = "transforms";
const TRANSFORM_NAME_SURFACE = "transform.name";

const TRANSFORM_RULE = "`transform` must be a function `(lines, ctx)` returning the lines to draw";

const NAME_RULE = "`name`, when declared, must be a non-empty string: it is the plugin's INTEGRATIONS line";

/** One stored transform: the owner's declaration, frozen so a later edit cannot move the pass. */
type StoredTransform = Transform;

/**
 * Register a transform, or replace the one this owner already declared under the same id. The
 * registry key is `(owner, id)`, so a replacement keeps the position the registration earned and the
 * replacement is reported by the registry itself.
 */
export function registerTransform(owner: string, input: TransformInput): Disposer {
	const askedKey = String(readField(input, "id"));
	const ownerIssue = checkOwner(owner);
	if (ownerIssue !== undefined) {
		recordRefusal(owner, TRANSFORM_SURFACE, askedKey, "invalid-owner", ownerIssue.detail);
		return noop;
	}
	const id = readId(readField(input, "id"));
	if (id === undefined) {
		recordRefusal(owner, TRANSFORM_SURFACE, askedKey, "invalid-id", ID_RULE);
		return noop;
	}
	const transform = readFunction<Transform["transform"]>(readField(input, "transform"));
	if (transform === undefined) {
		recordRefusal(owner, TRANSFORM_SURFACE, id, "invalid-provider", TRANSFORM_RULE);
		return noop;
	}
	const name = readField(input, "name");
	if (name !== undefined && !isText(name)) {
		recordRefusal(owner, TRANSFORM_SURFACE, id, "invalid-name", NAME_RULE);
		return noop;
	}
	const order = sortableOrder(readField(input, "order"));

	// The declaration this registration replaces, if any, so the name it claimed does not linger as a
	// phantom collision after a rename. Claims are counted per owner, so claiming the new name first
	// then releasing the old one leaves a shared name claimed exactly once.
	const preceding = liveTransforms().find((candidate) => candidate.owner === owner && candidate.id === id);
	const stored: StoredTransform = Object.freeze({
		owner,
		id,
		...(isText(name) ? { name } : {}),
		...(order === undefined ? {} : { order }),
		transform,
	});
	const disposeEntry = installEntry(TRANSFORM_SURFACE, owner, id, stored);
	const disposeName = isText(name) ? claimName(TRANSFORM_NAME_SURFACE, owner, name) : noop;
	if (preceding?.name !== undefined) release(owner, TRANSFORM_NAME_SURFACE, preceding.name);

	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		// Only the live registration releases its name: a stale disposer of a replaced declaration has
		// already released that name and must not take the claim of the registration that replaced it.
		if (liveTransformOf(owner, id) === stored && stored.name !== undefined) {
			release(owner, TRANSFORM_NAME_SURFACE, stored.name);
		}
		disposeEntry();
	};
}

/**
 * Run one pass: the input lines through every transform in `(order, owner, id)`, each one fed the
 * previous transform's output, every returned line clipped to the terminal's columns. Pure with
 * respect to the frame: the input array is never edited and the answer is a new frozen array. The
 * only thing a pass records is a transform's failure on its owner's report.
 */
export function applyTransforms(lines: readonly string[], ctx: TransformContext): readonly string[] {
	const context = contextOf(ctx);
	const width = clipWidth(ctx.width);
	let current: readonly string[] = Object.freeze([...lines]);
	for (const transform of sortedTransforms()) {
		const produced = produce(transform, current, context);
		if (produced === undefined) continue;
		current = Object.freeze(produced.map((line) => clipLine(line, width)));
	}
	return Object.freeze([...current]);
}

/**
 * Call one transform and keep its answer only when it is an array of strings. A throw or a shape the
 * host cannot print is returned as `undefined`: the pass keeps the previous output, and the failure is
 * reported once.
 */
function produce(transform: StoredTransform, lines: readonly string[], ctx: TransformContext): readonly string[] | undefined {
	let produced: unknown;
	try {
		produced = transform.transform(lines, ctx);
	} catch (error) {
		reportFailure(transform, `threw (${errorText(error)})`);
		return undefined;
	}
	if (!Array.isArray(produced)) {
		reportFailure(transform, `answered with ${describeValue(produced)} instead of an array of lines`);
		return undefined;
	}
	const candidates: readonly unknown[] = produced;
	for (const [index, line] of candidates.entries()) {
		if (typeof line !== "string") {
			reportFailure(transform, `returned ${describeValue(line)} on line ${index} instead of a string`);
			return undefined;
		}
	}
	// Every member was checked above, so this array is exactly the lines a host can print.
	return candidates as readonly string[];
}

/**
 * Record one transform's failure ONCE per `(owner, id, cause)`. A transform runs on every frame, so
 * the same cause on the same declaration is one fact about the plugin, not one fact per frame.
 */
function reportFailure(transform: StoredTransform, cause: string): void {
	const detail =
		`transform ${JSON.stringify(transform.id)} of owner ${JSON.stringify(transform.owner)} ${cause}; ` +
		"this pass continues from the previous output";
	const seen = mutationLog(transform.owner).refused.some(
		(entry) => entry.surface === TRANSFORM_SURFACE && entry.code === "provider-threw" && entry.detail === detail,
	);
	if (seen) return;
	recordRefusal(transform.owner, TRANSFORM_SURFACE, transform.id, "provider-threw", detail);
}

/** Every stored transform, read from the registry so no second copy of the state can disagree. */
function liveTransforms(): StoredTransform[] {
	const transforms: StoredTransform[] = [];
	for (const entry of entriesOf(TRANSFORM_SURFACE)) {
		if (isStoredTransform(entry.value)) transforms.push(entry.value);
	}
	return transforms;
}

function liveTransformOf(owner: string, id: string): StoredTransform | undefined {
	return liveTransforms().find((candidate) => candidate.owner === owner && candidate.id === id);
}

/** `(order, owner, id)`, so two owners' equal `order` never depends on which one registered first. */
function sortedTransforms(): readonly StoredTransform[] {
	return liveTransforms().sort(compareOrdered);
}

function isStoredTransform(value: unknown): value is StoredTransform {
	if (!isRecord(value)) return false;
	return isText(value["owner"]) && isText(value["id"]) && typeof value["transform"] === "function";
}

/**
 * The context a transform is handed: the measured width plus the row origins when the host's map is
 * readable. A malformed list is dropped whole, because half a map would make a transform clip the
 * wrong line; the context stays the host's to describe, so the drop itself is not charged to an owner.
 */
function contextOf(ctx: TransformContext): TransformContext {
	const rows = readRows(ctx.rows);
	return Object.freeze({ width: ctx.width, ...(rows === undefined ? {} : { rows }) });
}

/** The host's row map, validated: every entry is `{ index, toolName? }` and a bad member drops it all. */
function readRows(value: unknown): readonly TransformRow[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value)) return undefined;
	const candidates: readonly unknown[] = value;
	const rows: TransformRow[] = [];
	for (const candidate of candidates) {
		if (!isRecord(candidate)) return undefined;
		const index = candidate["index"];
		if (typeof index !== "number" || !Number.isInteger(index) || index < 0) return undefined;
		const toolName = candidate["toolName"];
		if (toolName !== undefined && typeof toolName !== "string") return undefined;
		rows.push(Object.freeze({ index, ...(typeof toolName === "string" ? { toolName } : {}) }));
	}
	return Object.freeze(rows);
}

/**
 * The columns a line may occupy. A width the host could not measure (not a finite number) means no
 * clipping instead of an erased frame: the host's own lines are not a transform's to delete.
 */
function clipWidth(width: number): number {
	if (!Number.isFinite(width)) return Number.POSITIVE_INFINITY;
	return Math.max(0, Math.trunc(width));
}

/** A terminal row is never wider than the terminal: the one place a transform's output is bounded. */
function clipLine(line: string, width: number): string {
	return line.length <= width ? line : line.slice(0, width);
}

/** The message a thrown value reads as, without trusting it to have a `message`. */
function errorText(error: unknown): string {
	if (error instanceof Error) return error.message;
	return describeValue(error);
}
