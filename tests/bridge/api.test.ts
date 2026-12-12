// The plugin-facing API: the handle a plugin inlines and declares itself with (S1, S2, S4).
//
// Ported from `odd-worktree/tests/shell-api/api.test.ts` (12e9b9a) and from the public-surface cases of
// `odd-worktree/tests/shell-api/e2e.test.ts` (`the public entry exports exactly the contract surface
// and no test seams`, `the documented values and types are reachable from the public entry`).
//
// ## What v2 answers differently, and why that is correct
//
// - **There is no publication at all.** The oracle published a frozen object at
//   `Symbol.for("odd-worktree/shell-api/v1")` and a plugin looked it up at its own `session_start`
//   (`publishShellApi`, `shellApi`, `isShellApi`, `SHELL_READY_EVENT`), which is why it needed a shape
//   gate, an "absent means absent" rule, one notice per incompatible object and a console capture that
//   proved the skew was never printed. S4 moved identity into the plugin: it IMPORTS
//   `createShellApi({ owner, contract })`, so the handle cannot be absent, stale or a second version
//   in one process. The gate's job is now done at the constructor (an owner rule, a contract the
//   package does not implement — `tests/contract/identity.test.ts` already asserts both), and the
//   handshake tests are NOT ported because there is nothing left to hand over.
// - **The registry is adopted, not published.** One object lives at `Symbol.for("gentle-pi.shell-api/v2")`
//   and every evaluation of this source meets it there (ADR 0004). The oracle's "a second publish keeps
//   the first object" therefore has a different answer: a value already on the slot that is NOT a
//   registry is replaced, because a foreign value under our own versioned symbol cannot be this
//   package's state, and refusing to replace it would leave every plugin in the process with an empty
//   shell it could never repair. Test 8 asserts that answer.
// - **A capability is a surface, not a flat function.** `api.registerRows(provider)` is
//   `api.rows.register(provider)`, `api.registerSection(section)` is `api.sections.register(section)`,
//   and each design surface carries its own `resolve`, so a consumer never reaches a second module for
//   the answer that belongs to the registration it just made.
// - **A key is `(owner, id)`**, never a bare id (S4), so the oracle's reserved-id list and its manual
//   prefixing instruction are gone. `entriesOf()` is how a test reads the registry back.
// - **The "one persisted-selection read per call" assertion is not ported here.** It counts reads
//   through the contract's one seam, which is exactly `tests/contract/selections.test.ts` ("one store
//   read per switch per resolve, however many candidate lines claim the call"). What is ported is the
//   ANSWER shape: native / design / missing / not-covered.
// - **The entry-level cases are ported in `./e2e.test.ts`**: a plugin registering from its own
//   `session_start` and reaching the Sections toggle (oracle `api.test.ts`), and `PRESERVE: a
//   session_start without a UI still arms nothing` — the latter is already asserted by
//   `./extension.test.ts` (`a session_start without UI arms nothing`), so it is not repeated.
//
// ## S2 parity
//
// Every capability the oracle's published object carried is reachable from the handle — rows,
// sections, pages (v2's addition), card styles with their resolution, tool designs with their
// resolution, message designs with their resolution, transforms, repaint and the owner's store — and
// each one is a surface on the handle rather than a flat function. `createStore(pluginId)` is the
// one entry whose SHAPE changed, not whose capability disappeared: the oracle took the file name from
// a `pluginId` the caller passed, and S4 moved identity into `createShellApi({ owner })`, so the store
// is `handle.store` — the owner's own document, with no id to name somebody else's file with. Test 5
// asserts that answer, and `tests/contract/store.test.ts` proves the guarantees behind it (one file
// per owner, a validated owner path, an atomic read-modify-write, no cross-owner addressing).
//
// ## RED evidence
//
// Most of this suite pins behaviour that already existed and was green, so there was no failing-first
// cycle to claim. It is not vacuous: it was run against a copied source tree with (a) the registry
// adoption removed from `src/contract/registry.ts` and (b) the freeze removed from the handle in
// `src/contract/shell.ts`; the observed failures are recorded in the task report.
//
// The store cases below DID fail first: before the fix, `"store" in api` was false and the entry had
// no `createStoreSurface`, so test 5, the exact-key-set test and the entry-export test failed with the
// handle's and the entry's real (then store-less) key sets. Those three were rewritten, not relaxed —
// `createStore` staying absent is still asserted, because there is no pluginId-taking factory in v2.

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import * as contractEntry from "../../src/contract/index.ts";
import {
	CONTRACT_VERSION,
	RESERVED_CARD_STYLES,
	SELECTION_STORE,
	SHELL_API,
	applyTransforms,
	buildRows,
	cardStyleValues,
	createShellApi,
	createStoreSurface,
	entriesOf,
	messageDesignLines,
	repaint,
	resolvePages,
	setSelectionStore,
	toolDesignLines,
} from "../../src/contract/index.ts";
import type {
	CardStyleInput,
	MessageDesignInput,
	OwnerReport,
	PageInput,
	RowContext,
	RowPreview,
	RowProviderInput,
	SectionInput,
	StoreSurface,
	ToolDesignInput,
	TransformInput,
} from "../../src/contract/index.ts";

type SymbolHolder = { [key: symbol]: unknown };

const holder = (): SymbolHolder => globalThis as unknown as SymbolHolder;

function reset(): void {
	delete holder()[SHELL_API];
	delete holder()[SELECTION_STORE];
	setSelectionStore(undefined);
}

beforeEach(() => {
	reset();
});

const OWNER = "acme";
const shell = () => createShellApi({ owner: OWNER, contract: CONTRACT_VERSION });

/** The rows in, the rows out: what a design applies. */
const apply = (lines: readonly string[]): readonly string[] => [...lines];

const preview = (): RowPreview => ({ title: "Cards · value", sample: "what this value paints" });

/** The row context a build receives; only the host's own theme and config home. */
const CONTEXT: RowContext = { theme: undefined, configHome: "/tmp/pi-gentle-shell-api-api-suite" };

/** One row provider drawing into a page the host declares. */
function provider(id: string): RowProviderInput {
	return {
		id,
		page: { host: "Cards" },
		rows: () => [{ label: id, preview, action: () => {} }],
	};
}

function section(id: string): SectionInput {
	return { id, title: id.toUpperCase(), lines: () => [`body ${id}`] };
}

function cardStyle(id: string): CardStyleInput {
	return { id, label: id, frame: { top: () => "top", line: (ctx) => ctx.text, bottom: () => "bottom" } };
}

function toolDesign(id: string, tool: string): ToolDesignInput {
	return { tool, id, label: `${id} value`, preview, apply };
}

function messageDesign(type: string, id: string): MessageDesignInput {
	return { customType: type, id, label: `${id} value`, preview, apply };
}

// ---------------------------------------------------------------------------------------------
// The handle: one frozen, versioned object
// ---------------------------------------------------------------------------------------------

test("the handle is one frozen, versioned object with exactly the documented surfaces", () => {
	const api = shell();

	assert.deepEqual(
		Object.keys(api).sort(),
		[
			"cardStyles",
			"contract",
			"messageDesigns",
			"owner",
			"pages",
			"repaint",
			"report",
			"rows",
			"sections",
			"store",
			"toolDesigns",
			"transforms",
		],
		"the handle carries the declared identity, one surface per capability, the owner's store, repaint and report — nothing else",
	);
	assert.equal(api.owner, OWNER, "the identity the plugin declared once");
	assert.equal(api.contract, CONTRACT_VERSION, "and the contract it declared, checked at construction");
	assert.ok(Object.isFrozen(api), "a plugin cannot rewrite its own identity");
	for (const surface of [api.pages, api.rows, api.sections, api.toolDesigns, api.messageDesigns, api.cardStyles, api.transforms, api.store]) {
		assert.ok(Object.isFrozen(surface), "every surface is frozen too, so an owner cannot be swapped halfway");
	}

	// The one registry is created on first use, never at construction or import: a process that only
	// declares itself must not leave state on the shared symbol.
	assert.equal(holder()[SHELL_API], undefined, "declaring the handle creates no registry");
	api.report();
	assert.notEqual(holder()[SHELL_API], undefined, "the first read creates the one registry");
});

// ---------------------------------------------------------------------------------------------
// The surfaces are the working ones, not a stale copy
// ---------------------------------------------------------------------------------------------

test("every surface is the working one: each registration lands in the one registry and its disposer withdraws it", () => {
	const api = shell();

	const disposeRows = api.rows.register(provider("banner-source"));
	const disposeSection = api.sections.register(section("music"));
	const disposePage = api.pages.define({ id: "loon", title: "LOON" } satisfies PageInput);
	const disposeStyle = api.cardStyles.register(cardStyle("plain"));
	const disposeTool = api.toolDesigns.register(toolDesign("file-card", "read"));
	const disposeMessage = api.messageDesigns.register(messageDesign("gentle-pi.exploration-budget", "budget"));
	const disposeTransform = api.transforms.register({ id: "shout", order: 1, transform: (lines) => lines.map((line) => line.toUpperCase()) } satisfies TransformInput);

	const registered = (surface: string) => entriesOf(surface).map((entry) => [entry.owner, entry.id]);
	assert.deepEqual(registered("rows"), [[OWNER, "banner-source"]], "a row provider is stored under (owner, id)");
	assert.deepEqual(registered("sections"), [[OWNER, "music"]]);
	assert.deepEqual(registered("pages"), [[OWNER, "loon"]]);
	assert.deepEqual(registered("card-styles"), [[OWNER, "plain"]]);
	// A design is keyed inside its own LINE, so its registry id says which switch it is a value of:
	// two owners may both call a design `file-card` on different lines and keep two designs.
	assert.deepEqual(registered("tool-designs"), [[OWNER, JSON.stringify(["tool", "read", "file-card"])]]);
	assert.deepEqual(registered("message-designs"), [[OWNER, JSON.stringify(["type", "gentle-pi.exploration-budget", "budget"])]]);
	assert.deepEqual(registered("transforms"), [[OWNER, "shout"]]);

	// The projections a host reads are the same state, not a second copy of it.
	assert.deepEqual(resolvePages().map((page) => page.title), ["LOON"]);
	assert.deepEqual(cardStyleValues().map((value) => value.label), ["plain"]);
	assert.deepEqual(toolDesignLines().map((line) => line.line), ["read"]);
	assert.deepEqual(messageDesignLines().map((line) => line.types), [["gentle-pi.exploration-budget"]]);
	assert.deepEqual(buildRows({ host: "Cards" }, CONTEXT).rows.map((row) => (row.kind === "row" ? row.label : row.setting)), ["banner-source"]);
	assert.deepEqual(applyTransforms(["row"], { width: 80 }), ["ROW"]);
	assert.deepEqual(api.report().accepted, {
		rows: 1,
		sections: 1,
		pages: 1,
		"card-styles": 1,
		"tool-designs": 1,
		"message-designs": 1,
		transforms: 1,
	});

	for (const dispose of [disposeRows, disposeSection, disposePage, disposeStyle, disposeTool, disposeMessage, disposeTransform]) {
		dispose();
		dispose(); // idempotent: a double dispose changes nothing
	}
	for (const surface of ["rows", "sections", "pages", "card-styles", "tool-designs", "message-designs", "transforms"]) {
		assert.deepEqual(registered(surface), [], `the disposer withdrew every ${surface} registration`);
	}
	assert.deepEqual(applyTransforms(["row"], { width: 80 }), ["row"], "a disposed transform no longer runs");
});

// ---------------------------------------------------------------------------------------------
// The design answers the oracle's published object carried
// ---------------------------------------------------------------------------------------------

test("the handle answers which design draws a tool: native, design, not-covered and missing, never a throw", () => {
	const api = shell();

	// Nothing registered and nothing persisted: the host's own card, and never an error.
	assert.deepEqual(api.toolDesigns.resolve("read"), { kind: "native" });

	// ONE line, three values: the switch exists, and the value the user picked paints one tool. The
	// three are GROUPED registrations (a line over several tools); mixing the grouped and the
	// ungrouped shape in one design is refused whole by the contract.
	const everyCall = { description: "every call", matches: () => true };
	const groupedDesign = (id: string, tool: string): ToolDesignInput => ({
		line: "cards",
		tools: [tool],
		id,
		label: `${id} value`,
		preview,
		apply,
		scope: everyCall,
	});
	const reads = groupedDesign("acme.read", "read");
	const readsAlt = groupedDesign("acme.read-alt", "read");
	const greps = groupedDesign("acme.grep", "grep");
	const disposeReads = api.toolDesigns.register(reads);
	const disposeAlt = api.toolDesigns.register(readsAlt);
	const disposeGreps = api.toolDesigns.register(greps);
	assert.deepEqual(api.report().refused, [], "all three were accepted");

	// A scoped line is only a candidate for a call the caller describes, which is why the resolution the
	// host performs passes the call's own arguments.
	const call = { path: "src/index.ts" };
	setSelectionStore((kind, key) => (kind === "tool" && key === "cards" ? "acme.read" : undefined));
	assert.deepEqual(api.toolDesigns.resolve("read", call), { kind: "design", design: reads });
	assert.deepEqual(api.toolDesigns.resolve("grep", call), { kind: "not-covered" }, "the selected value never claimed a grep call");

	// A selected value whose design the plugin withdrew is `missing`, not the host's card: the user
	// really set it, and the line is still live with another value, so the caller is told.
	disposeReads();
	assert.deepEqual(api.toolDesigns.resolve("read", call), { kind: "missing", id: "acme.read" });
	disposeAlt();
	disposeGreps();
	assert.deepEqual(api.toolDesigns.resolve("read", call), { kind: "native" }, "with no live line the host's own card is back");

	// A store that answers nonsense is `native` with a recorded problem, never a throw into plugin code.
	api.toolDesigns.register(reads);
	setSelectionStore(() => 42 as unknown as string);
	assert.deepEqual(api.toolDesigns.resolve("read", call), { kind: "native" });
});

test("the handle registers a message design through the same registry, and the disposer withdraws it", () => {
	const api = shell();
	const dispose = api.messageDesigns.register(messageDesign("gentle-pi.exploration-budget", "budget"));

	assert.deepEqual(
		messageDesignLines().map((line) => line.types),
		[["gentle-pi.exploration-budget"]],
		"the registration landed on the type's own line",
	);
	assert.deepEqual(api.report().refused, [], "the registration was accepted, not refused");

	setSelectionStore((kind, key) => (kind === "message" && key === "gentle-pi.exploration-budget" ? "budget" : undefined));
	assert.equal(api.messageDesigns.resolve("gentle-pi.exploration-budget").kind, "design");

	dispose();
	assert.deepEqual(messageDesignLines(), [], "the disposer withdraws exactly what it added");
	// The user's choice outlives the design that made the switch, so it is `missing` while the store
	// still holds it — never quietly `native`, which would hide that the pick was real.
	assert.deepEqual(
		api.messageDesigns.resolve("gentle-pi.exploration-budget"),
		{ kind: "missing", id: "budget" },
		"a withdrawn design the user had selected answers missing",
	);
	setSelectionStore(undefined);
	assert.deepEqual(api.messageDesigns.resolve("gentle-pi.exploration-budget"), { kind: "native" }, "with no selection the host's own output is back");
});

// ---------------------------------------------------------------------------------------------
// S2 parity: the oracle's list, and the one entry whose shape changed
// ---------------------------------------------------------------------------------------------

test("S2 parity: every capability the oracle's API published is reachable from the handle", () => {
	const api = shell();

	// The oracle's published object, capability by capability, in its own words.
	const reachable: ReadonlyArray<readonly [string, () => boolean]> = [
		["rows", () => typeof api.rows.register === "function"],
		["sections", () => typeof api.sections.register === "function"],
		["pages", () => typeof api.pages.define === "function"],
		["card styles", () => typeof api.cardStyles.register === "function"],
		["card-style resolution", () => typeof api.cardStyles.resolve === "function"],
		["card-style values", () => typeof api.cardStyles.lines === "function"],
		["tool designs", () => typeof api.toolDesigns.register === "function"],
		["tool-design resolution", () => typeof api.toolDesigns.resolve === "function"],
		["message designs", () => typeof api.messageDesigns.register === "function"],
		["message-design resolution", () => typeof api.messageDesigns.resolve === "function"],
		["transforms", () => typeof api.transforms.register === "function"],
		["repaint", () => typeof api.repaint === "function"],
		["report", () => typeof api.report === "function"],
		["store", () => typeof api.store.get === "function" && typeof api.store.set === "function"],
	];
	for (const [name, reachableNow] of reachable) assert.equal(reachableNow(), true, `${name} is reachable from the handle`);

	// `createStore` is the one entry of S2's own list whose shape changed, and the change is S4's:
	// the oracle took the file name from a `pluginId` the caller passed, so two plugins that picked
	// one id shared a file. v2 declares the owner once, so the store is the handle's own surface —
	// there is no factory left that could open another owner's document.
	assert.equal(api.store.owner, OWNER, "the store is the owner's own document, not one the caller names");
	assert.equal(
		"createStore" in contractEntry,
		false,
		"the entry publishes no pluginId-taking factory: the owner comes from the handle",
	);

	// The repaint entry itself is honest about a host that is not running.
	assert.deepEqual(api.repaint(), { repainted: false, reason: "no-handler" });
	assert.deepEqual(repaint(), { repainted: false, reason: "no-handler" }, "the standalone request agrees with the handle");
});

test("the contract entry publishes exactly the plugin-facing surface and no test seam", () => {
	assert.deepEqual(Object.keys(contractEntry).sort(), [
		"CONTRACT_VERSION",
		"RAIL_PARTS",
		"REPAINT_HANDLER",
		"RESERVED_CARD_STYLES",
		"SECTION_TONES",
		"SELECTION_STORE",
		"SHELL_API",
		"applyTransforms",
		"assertOwner",
		"buildRows",
		"cardStylePreview",
		"cardStyleValues",
		"checkOwner",
		"claimName",
		"createShellApi",
		"createStoreSurface",
		"definePage",
		"disambiguate",
		"displayName",
		"entriesOf",
		"frameCard",
		"messageDesignLines",
		"nameConflictsOf",
		"registerCardStyle",
		"registerMessageDesigns",
		"registerNamed",
		"registerRows",
		"registerSection",
		"registerToolDesigns",
		"registerTransform",
		"release",
		"renderSections",
		"repaint",
		"reportOf",
		"resolveCardStyleSelection",
		"resolveMessageDesignFollow",
		"resolveMessageDesignSelection",
		"resolveNames",
		"resolvePages",
		"resolveToolDesignSelection",
		"sectionIssuesOf",
		"selectionProblems",
		"setEntry",
		"setRepaintHandler",
		"setSectionVisibilityOverride",
		"setSelectionStore",
		"toolDesignLines",
	]);

	// A `reset*ForTests` seam or the mutable registry object itself would be a test hook a plugin could
	// break the process with, and `shellRegistry` is deliberately absent from the entry for that reason.
	for (const seam of ["shellRegistry", "mutationLog", "installEntry", "noop", "readId", "pageIssuesOf", "rowIssuesOf"]) {
		assert.equal(seam in contractEntry, false, `${seam} must not be public`);
	}
	for (const name of Object.keys(contractEntry)) {
		assert.doesNotMatch(name, /ForTests|^reset/u, `the entry publishes no test seam: ${name}`);
	}
	assert.deepEqual(RESERVED_CARD_STYLES, ["native", "neon", "float"], "the host's own values are published as data, not as a private rule");
});

test("the documented values and types are reachable from the contract entry", () => {
	// One value of every declaration a plugin writes. `npm run typecheck` is what proves the types are
	// exported; these assertions prove the VALUES a consumer reads at runtime are the ones documented.
	const page: PageInput = { id: "loon", title: "LOON", order: 1, categoryPlacement: "end" };
	const provider: RowProviderInput = {
		id: "acme.banner",
		name: "Banner",
		page: { own: { id: "loon", title: "LOON" } },
		order: 1,
		placement: "start",
		rows: () => [
			{
				label: "Banner source",
				choice: { setting: "Banner source", value: "activity", current: () => true, hint: "where it reads from", applyOnMove: false },
				preview,
				visible: () => true,
				keyhint: "enter",
				action: () => {},
			},
		],
	};
	const sectionInput: SectionInput = {
		id: "acme.music",
		title: "MUSIC",
		name: "Music",
		rowLabel: "music",
		defaultVisible: true,
		order: 1,
		placement: { after: "agents" },
		lines: () => [{ label: "play", meta: "3:12", glyph: "▶", tone: "accent", onClick: () => {} }],
		meta: () => "1 playing",
	};
	const report: OwnerReport = shell().report();

	// The store is a surface a consumer can name from the entry: the type (`StoreSurface`) and the
	// factory (`createStoreSurface`) are exported beside the handle, so nothing has to deep-import
	// `src/contract/store.ts` — a plugin that renders rows under the `configHome` a context hands it
	// can build the same surface for that home. Neither call touches the disk: the factory resolves
	// the path and the surface reads on `get`.
	const surface: StoreSurface = shell().store;
	assert.equal(typeof surface.get, "function");
	assert.equal(createStoreSurface(OWNER).owner, OWNER, "the exported factory builds the same surface for one owner");

	assert.equal(page.categoryPlacement, "end");
	assert.equal(provider.rows(CONTEXT)[0]?.label, "Banner source");
	const firstLine = sectionInput.lines({ theme: "float", width: 40 })[0];
	assert.equal(typeof firstLine === "string" ? undefined : firstLine?.meta, "3:12");
	assert.equal(report.owner, OWNER);
	assert.deepEqual(Object.keys(report).sort(), ["accepted", "nameConflicts", "owner", "refused", "replaced"]);
});

// ---------------------------------------------------------------------------------------------
// The one registry: adopted at the symbol, never re-created, replaced when foreign
// ---------------------------------------------------------------------------------------------

test("a value that is not a registry on the symbol is replaced, so no plugin is left with an empty shell", async () => {
	const foreign = { entries: "not a Map", claims: new Set(), logs: new Map() };
	holder()[SHELL_API] = foreign;

	// A fresh evaluation of the registry module, exactly what an inlined second copy is. The specifier is
	// a variable so the query suffix stays a runtime detail of the test, not a path `tsc` resolves.
	const registryCopySpecifier = "../../src/contract/registry.ts?foreign-slot";
	const freshRegistry = (await import(registryCopySpecifier)) as typeof import("../../src/contract/registry.ts");
	const created = freshRegistry.shellRegistry();

	assert.notEqual(created, foreign, "a foreign value under our own versioned symbol is not trusted");
	assert.equal(holder()[SHELL_API], created, "and it is replaced in place, so every copy agrees from now on");
	assert.ok(created.entries instanceof Map && created.claims instanceof Map && created.logs instanceof Map);

	// The shell that replaced it is usable, which is the whole point: refusing to replace would leave
	// every plugin in the process with a shell nothing could ever write to, and this handle — created by
	// the ORIGINAL evaluation — is what proves the two evaluations meet on the replaced object.
	const api = shell();
	const dispose = api.rows.register(provider("late"));
	assert.deepEqual(entriesOf("rows").map((entry) => [entry.owner, entry.id]), [[OWNER, "late"]]);
	assert.deepEqual(freshRegistry.entriesOf("rows").map((entry) => [entry.owner, entry.id]), [[OWNER, "late"]]);
	dispose();
	assert.deepEqual(entriesOf("rows"), [], "the disposer withdraws through the shared registry");
});
