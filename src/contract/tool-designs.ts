// T8 / S2, S5: a tool design is one VALUE on a shared `Card <line>` switch.
//
// The line is a JOIN POINT on purpose (`docs/design/identity-and-collisions.md`): two plugins may
// contribute values to one switch, so `line` is not an identity and joining it is a feature. What is
// identity is `(owner, scope, line, id)`: the same owner re-registering one of his designs replaces it
// in place, and that replacement is REPORTED, because a silent takeover is exactly what two plugins
// must never experience.
//
// Two dimensions are not join points, and they are what this module guards:
//
// - `label` is the text a human reads on the switch, so two designs of one line may not read the same
//   words. The second registration is refused whole and the report names the owner that holds it;
//   a refused registration never happened, so the keeper's report never mentions it.
// - `native` / `default` are the host's own words for its card, so they are refused as a label AND as
//   an id: a switch stores them to mean "no design chosen", so a design carrying one could never be
//   selected — the user would see it as current while nothing changed.
// - a tool has at most ONE unscoped claim PER LINE. The values of one line are the values of one
//   switch, so two of them may both answer the same tool. Two unscoped claims of one tool on DIFFERENT
//   lines would make two switches own the same call, so the second line's registration is refused whole.
// - the values of one line that share a `(line, tool)` must agree on that tool's scope: one line is one
//   switch per call of a tool, so it cannot answer the same call two ways depending on which value the
//   user picked. The scope OBJECT is the identity, so a plugin that means one scope shares one object.
//
// A registration is refused whole, including every other design of the same batch: the batch is
// planned against a copy of the live state and installed only when every member passed, so a refusal
// leaves the previous state exactly as it was.
//
// `follows` is declared on this surface because the original's registration type declares it, and the
// original's tool surface never reads it either. Here it is shape-checked and then contributes
// nothing at all: no value, no label, no claim and no card. Following a switch is what a MESSAGE
// design does, because a card line has no second switch to hang a value on.

import { describeValue, isRecord, isText, readField } from "./input.ts";
import { compareOrdered, sortableOrder, type Ordered } from "./order.ts";
import { checkOwner } from "./owner.ts";
import { ID_RULE, entriesOf, installEntry, mutationLog, noop, readId, recordRefusal } from "./registry.ts";
import type {
	Disposer,
	MessageDesignFollow,
	RefusalCode,
	ToolDesignCall,
	ToolDesignInput,
	ToolDesignLine,
	ToolDesignScope,
	ToolDesignSelection,
	ToolDesignValue,
} from "./types.ts";

/** The keyed surface tool designs live on. The line itself is not a key: it is a join point. */
const TOOL_DESIGN_SURFACE = "tool-designs";

const SHAPE_RULE =
	"exactly one of `tool` / (`line` + `tools`) is required: `{ tool, … }` gives the tool its own line, `{ line, tools, … }` paints several tools from one line";

const TOOLS_RULE =
	"`tools` must be a non-empty array of distinct tool names; a line that lists no tool paints nothing, and a repeated tool would claim it twice";

const LABEL_RULE = "`label` must be a non-empty string: it is the value a human reads on the switch";

const APPLY_RULE = "`apply` must be a function `(lines, ctx)` returning the lines to draw";

const PREVIEW_RULE = "`preview`, when declared, must be a function `() => ({ title, sample })`";

const FOLLOWS_RULE = "`follows`, when declared, must be `{ line, id }` with both a non-empty string";

const SCOPE_RULE =
	"a scope is { description, matches(call) }: `description` is the one line the menu shows and `matches` answers true or false for one call";

const RESERVED_VALUES: readonly string[] = Object.freeze(["native", "default"]);

/** One tool a design narrows, and the scope that owns its calls. */
interface ScopedTool {
	readonly tool: string;
	readonly scope: ToolDesignScope;
}

/** One stored design: the owner's declaration plus everything a resolve reads without re-parsing it. */
interface StoredToolDesign {
	readonly owner: string;
	readonly id: string;
	readonly scope: "tool" | "line";
	readonly line: string;
	readonly tools: readonly string[];
	readonly label: string;
	readonly order?: number;
	/** The tools this design narrows. A tool absent here is claimed unscoped. */
	readonly scoped: readonly ScopedTool[];
	/** The tool design this one follows, when it does: it then contributes no value and no claim. */
	readonly follow: MessageDesignFollow | undefined;
	/** The plugin's own declaration, kept by reference so `apply` and `preview` stay live. */
	readonly design: ToolDesignInput;
}

/** Why one design did not become live: the rule, the key and the sentence a maintainer reads. */
interface DesignProblem {
	readonly key: string;
	readonly code: RefusalCode;
	readonly detail: string;
}

type DesignPlan = { readonly value: StoredToolDesign } | { readonly problem: DesignProblem };

/**
 * Register one design, or several as ONE all-or-nothing batch, and return a disposer that withdraws
 * exactly what this call stored. A replaced design's disposer is a no-op afterwards, so a stale
 * disposer can never remove the registration that took its place.
 */
export function registerToolDesigns(owner: string, input: ToolDesignInput | readonly ToolDesignInput[]): Disposer {
	const ownerIssue = checkOwner(owner);
	if (ownerIssue !== undefined) {
		recordRefusal(owner, TOOL_DESIGN_SURFACE, "tool design", "invalid-owner", ownerIssue.detail);
		return noop;
	}
	// The live state is copied once: a batch member is validated against the members before it, so two
	// designs of one batch cannot claim one label or one tool between them either.
	const live = liveToolDesigns();
	const planned: StoredToolDesign[] = [];
	for (const candidate of batchOf(input)) {
		const plan = planDesign(owner, candidate);
		if ("problem" in plan) return refuse(owner, plan.problem);
		// The identity this member replaces withdraws first: a re-registration is a replacement, so the
		// design it replaces must not read as another design claiming its label or its tool.
		withdraw(live, plan.value);
		const conflict = conflictOf(plan.value, live);
		if (conflict !== undefined) return refuse(owner, conflict);
		live.push(plan.value);
		planned.push(plan.value);
	}
	if (planned.length === 0) return noop;
	const disposers = planned.map((value) => installEntry(TOOL_DESIGN_SURFACE, owner, identityOf(value), value));
	return () => {
		for (const dispose of disposers) dispose();
	};
}

/**
 * What draws one tool's card for one call right now, given the value the user selected on each line.
 *
 * A line is a candidate because it CLAIMS the call: a scoped claim whose scope matches `args` first,
 * then the tool's unscoped claim. The first candidate whose selection is a live design covering this
 * tool answers; a candidate that holds no selection, the host's own label, a withdrawn design or a
 * design of another call declines, and the next candidate answers.
 *
 * The user's selection on a switch is USER state, so it outlives the designs that made the switch: a
 * tool no live design claims any more still has its own `Card <tool>` switch, and a value the user set
 * there answers `missing` with the id it names (or `native` when it holds nothing), instead of reading
 * as a `default` nobody can explain. `not-covered` stays for the one case it names: the selected value
 * IS live on the line but never claimed this call.
 *
 * Without `args` the call is unknown, so no scoped claim is a candidate and only the unscoped claim
 * of the tool can answer.
 *
 * Never throws: a scope that throws or answers something other than a boolean counts as no match and
 * is reported in the owner's diagnostics.
 */
export function selectToolDesign(
	tool: string,
	args: unknown,
	readSelection: (line: string) => string | undefined,
): ToolDesignSelection {
	const live = sortedDesigns(liveToolDesigns());
	// ONE snapshot of every switch this resolve reads: the store is the host's, asked once per switch and
	// never once per candidate line, because two lines may resolve to the same switch (a grouped line
	// named after the tool, and the tool's own line) and the user's answer cannot change mid-resolve.
	const snapshot = new Map<string, string | undefined>();
	const storedOn = (line: string): string | undefined => {
		if (!snapshot.has(line)) snapshot.set(line, readSelection(line));
		return snapshot.get(line);
	};
	const claims = live.filter((design) => design.follow === undefined && design.tools.includes(tool));
	// A tool no live design claims has only its own switch left, and the user may have set it before the
	// design was withdrawn: that stored value is the answer.
	if (claims.length === 0) return answerOfLine(live, "tool", tool, tool, storedOn(tool));
	const scoped: StoredToolDesign[] = [];
	let unscoped: StoredToolDesign | undefined;
	for (const design of claims) {
		const scope = scopeOf(design, tool);
		if (scope === undefined) {
			unscoped ??= design;
			continue;
		}
		if (args === undefined) continue;
		if (!scopeMatches(design, scope, tool, args)) continue;
		scoped.push(design);
	}
	const candidates = unscoped === undefined ? scoped : [...scoped, unscoped];
	// Live claims exist and every one declined this call (an unmatched scope, or no arguments to let a
	// scoped claim speak): the host's own card, never a stored value of a line that just declined.
	if (candidates.length === 0) return Object.freeze({ kind: "native" });

	let answer: ToolDesignSelection = Object.freeze({ kind: "native" });
	for (const candidate of candidates) {
		answer = answerOfLine(live, candidate.scope, candidate.line, tool, storedOn(candidate.line));
		if (answer.kind === "design") return answer;
	}
	return answer;
}

/**
 * What the id the user selected on one switch means for one call: the live design it names, `missing`
 * when that design left the line, or `not-covered` when the selected design never claimed this call.
 * A switch with no selection answers `native`, which declines: the next claiming line may decide.
 */
function answerOfLine(
	live: readonly StoredToolDesign[],
	scope: "tool" | "line",
	line: string,
	tool: string,
	stored: string | undefined,
): ToolDesignSelection {
	if (stored === undefined) return Object.freeze({ kind: "native" });
	// Every value of the line is looked for, not only the ones claiming this tool: a selection that is
	// live but paints another tool is `not-covered`, which is a different problem from `missing`.
	const chosen = live.find(
		(design) =>
			design.follow === undefined &&
			design.scope === scope &&
			design.line === line &&
			design.id === stored,
	);
	if (chosen === undefined) return Object.freeze({ kind: "missing", id: stored });
	if (!chosen.tools.includes(tool)) return Object.freeze({ kind: "not-covered" });
	return Object.freeze({ kind: "design", design: chosen.design });
}

/** Every card line with its switch values, in `(order, owner, id)` order and never in load order. */
export function toolDesignLines(): readonly ToolDesignLine[] {
	const lines: Array<{ scope: "tool" | "line"; line: string; tools: string[]; values: ToolDesignValue[] }> = [];
	const byKey = new Map<string, (typeof lines)[number]>();
	for (const design of sortedDesigns(liveToolDesigns())) {
		// A following design contributes no value, so it defines no line and adds no value to one.
		if (design.follow !== undefined) continue;
		const key = JSON.stringify([design.scope, design.line]);
		let line = byKey.get(key);
		if (line === undefined) {
			line = { scope: design.scope, line: design.line, tools: [], values: [] };
			byKey.set(key, line);
			lines.push(line);
		}
		for (const tool of design.tools) if (!line.tools.includes(tool)) line.tools.push(tool);
		line.values.push({ owner: design.owner, id: design.id, label: design.label });
	}
	return Object.freeze(
		lines.map((line) =>
			Object.freeze({
				scope: line.scope,
				line: line.line,
				tools: Object.freeze([...line.tools]),
				values: Object.freeze(line.values.map((value) => Object.freeze(value))),
			}),
		),
	);
}

/**
 * Whether a live tool design answers on this line and id at all. It is the first half of what a
 * message design's `follows` reads (the second half is the user's selection, read by the caller): a
 * following design is in force while the design it names is live and selected, and a design that
 * follows something contributes no value, so it can never turn another follow on.
 */
export function hasToolDesign(line: string, id: string): boolean {
	return liveToolDesigns().some((design) => design.follow === undefined && design.line === line && design.id === id);
}

/** Read one registration into the stored shape, refusing the fields that can never work. */
function planDesign(owner: string, candidate: unknown): DesignPlan {
	const id = readId(readField(candidate, "id"));
	const key = id ?? "tool design";
	if (!isRecord(candidate)) {
		return { problem: { key, code: "invalid-design", detail: `a tool design must be an object carrying ${SHAPE_RULE}` } };
	}
	const hasTool = candidate["tool"] !== undefined;
	const hasLine = candidate["line"] !== undefined;
	const hasTools = candidate["tools"] !== undefined;
	if (hasTool && (hasLine || hasTools)) {
		return {
			problem: {
				key,
				code: "invalid-design",
				detail: "`tool` cannot be combined with `line` or `tools`; a registration has exactly one shape. " + SHAPE_RULE,
			},
		};
	}
	if (!hasTool && !(hasLine && hasTools)) {
		return { problem: { key, code: "invalid-design", detail: SHAPE_RULE } };
	}
	if (id === undefined) return { problem: { key, code: "invalid-id", detail: ID_RULE } };

	let scope: "tool" | "line";
	let line: string;
	let tools: readonly string[];
	if (hasTool) {
		const tool = candidate["tool"];
		if (!isText(tool)) {
			return { problem: { key, code: "invalid-design", detail: "`tool` must be a non-empty tool name; it is the tool whose card this design draws" } };
		}
		scope = "tool";
		line = tool;
		tools = Object.freeze([tool]);
	} else {
		const rawLine = candidate["line"];
		if (!isText(rawLine)) {
			return { problem: { key, code: "invalid-design", detail: "`line` must be a non-empty line id; it is the switch this design joins" } };
		}
		const read = readTools(candidate["tools"]);
		if ("problem" in read) return { problem: { key, code: "invalid-tools", detail: read.problem } };
		scope = "line";
		line = rawLine;
		tools = read.tools;
	}

	const label = candidate["label"];
	if (!isText(label)) return { problem: { key, code: "invalid-name", detail: LABEL_RULE } };
	// The host's own words are refused under the code this surface already refuses them with, and the
	// sentence names the field that took one. An id is checked before the label because a switch stores
	// that word to mean the host's own card: such a design could never be selected at all.
	if (RESERVED_VALUES.includes(id)) {
		return {
			problem: {
				key,
				code: "reserved-label",
				detail: `id ${JSON.stringify(id)} is reserved: it already means the host's own card, so a switch storing it would name no design`,
			},
		};
	}
	if (RESERVED_VALUES.includes(label)) {
		return {
			problem: {
				key,
				code: "reserved-label",
				detail: `label ${JSON.stringify(label)} is reserved: it already means the host's own card, so the line would show it twice`,
			},
		};
	}
	if (typeof candidate["apply"] !== "function") return { problem: { key, code: "invalid-design", detail: APPLY_RULE } };
	const preview = candidate["preview"];
	if (preview !== undefined && typeof preview !== "function") {
		return { problem: { key, code: "invalid-design", detail: PREVIEW_RULE } };
	}
	const follow = readFollow(candidate["follows"]);
	if ("problem" in follow) return { problem: { key, code: "invalid-follows", detail: follow.problem } };

	const scoping = readScoping(scope, tools, candidate["scope"], candidate["scopes"]);
	if ("problem" in scoping) return { problem: { key, code: "invalid-scope", detail: scoping.problem } };

	const order = sortableOrder(candidate["order"]);
	const value: StoredToolDesign = Object.freeze({
		owner,
		id,
		scope,
		line,
		tools,
		label,
		...(order === undefined ? {} : { order }),
		scoped: Object.freeze([...scoping.scoped]),
		follow: follow.follow,
		// The plugin's own object is kept by reference: `apply` and `preview` must stay the functions it
		// declared, and freezing another owner's object would be a write to state this module does not own.
		design: candidate as unknown as ToolDesignInput,
	});
	return { value };
}

/** Read an optional `follows` declaration: it names the tool design this one follows. */
function readFollow(value: unknown): { readonly follow: MessageDesignFollow | undefined } | { readonly problem: string } {
	if (value === undefined) return { follow: undefined };
	const line = readField(value, "line");
	const id = readField(value, "id");
	if (!isText(line) || !isText(id)) return { problem: FOLLOWS_RULE };
	return { follow: Object.freeze({ line, id }) };
}

/** Read a grouped design's tool list: non-empty, text, distinct. */
function readTools(value: unknown): { readonly tools: readonly string[] } | { readonly problem: string } {
	if (!Array.isArray(value) || value.length === 0) return { problem: TOOLS_RULE };
	const tools: string[] = [];
	for (const tool of value) {
		if (!isText(tool)) return { problem: `${TOOLS_RULE}, and every entry must be a non-empty tool name` };
		if (tools.includes(tool)) return { problem: `${TOOLS_RULE}, and ${JSON.stringify(tool)} is listed twice` };
		tools.push(tool);
	}
	return { tools: Object.freeze(tools) };
}

/** Read `scope` / `scopes` into the per-tool claims they declare. */
function readScoping(
	scope: "tool" | "line",
	tools: readonly string[],
	shorthand: unknown,
	perTool: unknown,
): { readonly scoped: readonly ScopedTool[] } | { readonly problem: string } {
	if (shorthand === undefined && perTool === undefined) return { scoped: [] };
	if (scope === "tool") {
		return {
			problem:
				"a scope is declared on a grouped design only: an ungrouped design IS the tool's own line, which means every call of the tool. " +
				SCOPE_RULE,
		};
	}
	if (shorthand !== undefined && perTool !== undefined) {
		return { problem: `\`scope\` and \`scopes\` cannot be combined, and ${SCOPE_RULE}` };
	}
	if (perTool !== undefined) {
		if (!isRecord(perTool)) {
			return { problem: `\`scopes\` must be an object keyed by tool name, and ${SCOPE_RULE}` };
		}
		const keys = Object.keys(perTool);
		if (keys.length === 0) {
			return { problem: "`scopes` is empty: leave it out to claim every call of every tool" };
		}
		const scoped: ScopedTool[] = [];
		for (const tool of keys) {
			if (!tools.includes(tool)) {
				return { problem: `\`scopes\` names tool ${JSON.stringify(tool)}, which is not one of this design's tools (${tools.join(", ")})` };
			}
			const read = readOneScope(perTool[tool]);
			if ("problem" in read) return { problem: `the scope of tool ${JSON.stringify(tool)} ${read.problem}` };
			scoped.push({ tool, scope: read.scope });
		}
		return { scoped };
	}
	const read = readOneScope(shorthand);
	if ("problem" in read) return { problem: `\`scope\` ${read.problem}` };
	// The shorthand is the same scope on every tool of the registration.
	return { scoped: tools.map((tool) => ({ tool, scope: read.scope })) };
}

/** One scope value: a one-line description and a callable predicate, or the reason it is neither. */
function readOneScope(value: unknown): { readonly scope: ToolDesignScope } | { readonly problem: string } {
	if (!isRecord(value)) return { problem: `is ${describeValue(value)}, and ${SCOPE_RULE}` };
	const description = value["description"];
	if (!isText(description) || description.trim().length === 0) {
		return { problem: `needs a non-empty string as its description, and ${SCOPE_RULE}` };
	}
	if (/[\r\n]/u.test(description)) {
		return { problem: "needs a description of ONE line: a line break would add a row to the menu it is drawn in" };
	}
	const matches = value["matches"];
	if (typeof matches !== "function") return { problem: `needs a function as its matches member, and ${SCOPE_RULE}` };
	return { scope: value as unknown as ToolDesignScope };
}

/**
 * The collisions a design may not cause, on its line and across lines: a label already read on its
 * line, a shared `(line, tool)` whose values disagree about that tool's scope, and a tool it would
 * claim unscoped while ANOTHER line already claims it. Each names the other owner, because that is the
 * entry the author has to find.
 */
function conflictOf(value: StoredToolDesign, live: readonly StoredToolDesign[]): DesignProblem | undefined {
	// A following design contributes no value, so it takes no label and no claim from anyone.
	if (value.follow !== undefined) return undefined;
	for (const candidate of live) {
		if (candidate.follow !== undefined || !sameLine(candidate, value) || candidate.label !== value.label) continue;
		return {
			key: value.id,
			code: "duplicate-value",
			detail:
				`label ${JSON.stringify(value.label)} is already used by design ${JSON.stringify(candidate.id)} of owner ` +
				`${JSON.stringify(candidate.owner)} on ${lineText(value)}; two values reading the same cannot be told apart on one switch`,
		};
	}
	// One line is one switch PER CALL OF A TOOL: the values sharing a `(line, tool)` must attach the SAME
	// scope object to it, or the line would answer one call two ways depending on which value the user
	// picked. The object, never its shape, is the identity: a plugin that means one scope declares it once.
	for (const tool of value.tools) {
		const holder = live.find(
			(candidate) =>
				candidate.follow === undefined &&
				sharesSwitch(candidate, value) &&
				candidate.tools.includes(tool) &&
				scopeOf(candidate, tool) !== scopeOf(value, tool),
		);
		if (holder === undefined) continue;
		return {
			key: value.id,
			code: "invalid-scope",
			detail:
				`tool ${JSON.stringify(tool)} already carries a different scope on design ${JSON.stringify(holder.id)} of owner ` +
				`${JSON.stringify(holder.owner)} on ${lineText(value)}; one line is one switch per call of a tool, so every value ` +
				"sharing a (line, tool) must share the same scope object, and re-registering the same (line, id) is how a scope changes",
		};
	}
	for (const tool of value.tools) {
		if (scopeOf(value, tool) !== undefined) continue;
		const holder = live.find(
			(candidate) =>
				candidate.follow === undefined &&
				// The values of ONE switch are one claim: that is what a switch is.
				!sharesSwitch(candidate, value) &&
				candidate.tools.includes(tool) &&
				scopeOf(candidate, tool) === undefined,
		);
		if (holder === undefined) continue;
		return {
			key: value.id,
			code: "duplicate-claim",
			detail:
				`tool ${JSON.stringify(tool)} already belongs to ${lineText(holder)} of owner ${JSON.stringify(holder.owner)}, ` +
				`so design ${JSON.stringify(value.id)} was refused whole; a tool has at most one unscoped claim per line, and a scoped one owns only the calls it matches`,
		};
	}
	return undefined;
}

/** Record the one refusal a batch produced, and hand back the disposer that removes nothing. */
function refuse(owner: string, problem: DesignProblem): Disposer {
	// The sentence names the design it is about, so a reported refusal stands on its own line.
	recordRefusal(owner, TOOL_DESIGN_SURFACE, problem.key, problem.code, `design ${JSON.stringify(problem.key)}: ${problem.detail}`);
	return noop;
}

/** The scope that owns this design's calls of one tool, or `undefined` when it claims every call. */
function scopeOf(design: StoredToolDesign, tool: string): ToolDesignScope | undefined {
	return design.scoped.find((entry) => entry.tool === tool)?.scope;
}

/** Does this design own THIS call? A throw or a non-boolean answer is "no", and it is reported once. */
function scopeMatches(design: StoredToolDesign, scope: ToolDesignScope, tool: string, args: unknown): boolean {
	const call: ToolDesignCall = { tool, args };
	let answer: unknown;
	try {
		answer = scope.matches(call);
	} catch (error) {
		reportScopeProblem(
			design,
			`the scope of design ${JSON.stringify(design.id)} of owner ${JSON.stringify(design.owner)} threw (${errorText(error)}); the call counts as one the design does not own`,
		);
		return false;
	}
	if (typeof answer !== "boolean") {
		reportScopeProblem(
			design,
			`the scope of design ${JSON.stringify(design.id)} of owner ${JSON.stringify(design.owner)} answered with ${typeof answer} instead of a boolean (true or false), and a paint cannot await; the call counts as one the design does not own`,
		);
		// A scope that answered with a promise is a plugin bug this module must not turn into a host
		// crash: an unhandled rejection can take the process down on a host that treats it as fatal, and
		// this paint declines the call anyway. The recorded failure above is the whole report.
		drainThenable(answer);
		return false;
	}
	return answer;
}

/** How many links a drain follows before it stops, so a thenable chain cannot loop forever. */
const THENABLE_DRAIN_DEPTH = 4;

/**
 * Swallow a rejected thenable without ever throwing. Both halves reach PLUGIN code — reading `then`
 * can run a getter and calling it can run anything — so both happen inside a try: a value that cannot
 * even be drained is still only "not an answer", and the failure the caller already recorded stands.
 *
 * The value `then` RETURNS is drained too, because it can itself be rejecting: an `async then` cannot
 * throw to its caller, it rejects the promise it returns, and dropping that promise lets a host with
 * `--unhandled-rejections=strict` fail on a paint it already declined.
 */
function drainThenable(value: unknown, depth = THENABLE_DRAIN_DEPTH): void {
	if (depth <= 0) return;
	let returned: unknown;
	try {
		// SAFETY: a plugin is plain JavaScript, so `then` is read as `unknown` and re-checked.
		const then = (value as { then?: unknown } | null | undefined)?.then;
		if (typeof then !== "function") return;
		returned = (
			then as (this: unknown, onFulfilled: undefined, onRejected: () => void) => unknown
		).call(value, undefined, () => {});
	} catch {
		// A `then` getter or body that throws synchronously is not a rejection: the decline stands as
		// recorded, and there is no value left to drain.
		return;
	}
	drainThenable(returned, depth - 1);
}

/**
 * Report one scope that did not answer, ONCE. A resolve runs on every pass, so an unchanged failure is
 * one fact about one design and not one fact per frame.
 */
function reportScopeProblem(design: StoredToolDesign, detail: string): void {
	const seen = mutationLog(design.owner).refused.some(
		(entry) => entry.surface === TOOL_DESIGN_SURFACE && entry.code === "invalid-scope" && entry.detail === detail,
	);
	if (seen) return;
	recordRefusal(design.owner, TOOL_DESIGN_SURFACE, design.id, "invalid-scope", detail);
}

/** One line as a sentence: `the line "cards"`, or the tool's own line. */
function lineText(design: StoredToolDesign): string {
	return design.scope === "tool" ? `the tool's own line ${JSON.stringify(design.line)}` : `the line ${JSON.stringify(design.line)}`;
}

function sameLine(left: StoredToolDesign, right: StoredToolDesign): boolean {
	return left.scope === right.scope && left.line === right.line;
}

/**
 * Whether two designs are two VALUES of one switch. Only a registered line is a join point: an
 * ungrouped design's `Card <tool>` line IS the tool's own value, so it is never a second value of a
 * line another owner registered, and a tool keeps one unscoped claim there.
 */
function sharesSwitch(left: StoredToolDesign, right: StoredToolDesign): boolean {
	return left.scope === "line" && right.scope === "line" && left.line === right.line;
}

/** The registry key of one design: its whole identity, encoded so no separator can be ambiguous. */
function identityOf(design: StoredToolDesign): string {
	return JSON.stringify([design.scope, design.line, design.id]);
}

function withdraw(live: StoredToolDesign[], value: StoredToolDesign): void {
	const index = live.findIndex((candidate) => candidate.owner === value.owner && identityOf(candidate) === identityOf(value));
	if (index !== -1) live.splice(index, 1);
}

/** The batch a call registered: one design, or the array it passed. */
function batchOf(input: ToolDesignInput | readonly ToolDesignInput[]): readonly unknown[] {
	return Array.isArray(input) ? input : [input];
}

/** Every stored design, read from the registry so no second copy of the state can disagree with it. */
function liveToolDesigns(): StoredToolDesign[] {
	const designs: StoredToolDesign[] = [];
	for (const entry of entriesOf(TOOL_DESIGN_SURFACE)) {
		if (isStoredToolDesign(entry.value)) designs.push(entry.value);
	}
	return designs;
}

function isStoredToolDesign(value: unknown): value is StoredToolDesign {
	if (!isRecord(value)) return false;
	return isText(value["owner"]) && isText(value["id"]) && isText(value["line"]) && typeof value["label"] === "string";
}

/** `(order, owner, id)`, with the line and the scope as the id's own tie-breakers. */
function sortedDesigns(designs: readonly StoredToolDesign[]): readonly StoredToolDesign[] {
	return [...designs].sort((left, right) => compareOrdered(orderedOf(left), orderedOf(right)));
}

function orderedOf(design: StoredToolDesign): Ordered {
	return {
		owner: design.owner,
		id: JSON.stringify([design.line, design.scope, design.id]),
		...(design.order === undefined ? {} : { order: design.order }),
	};
}

/** The message a thrown value reads as, without trusting it to have a `message`. */
function errorText(error: unknown): string {
	if (error instanceof Error) return error.message;
	return describeValue(error);
}
