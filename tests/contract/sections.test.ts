// T5 / S2, S5: a section is a descriptor the host renders, not a component it asks the plugin for.
//
// The original API asked a plugin for a ready rail component, so a plugin could not say "after
// agents": the host owned the order and the plugin owned the drawing. Here the plugin declares a
// descriptor and the host paints it, so these cases pin the parts a host can rely on. `lines(ctx)` and
// `meta(ctx)` are functions called once per render (never at registration), so live state is honest
// without a redraw API. Every ordering is `(order, owner, id)`, so a reload cannot move a card. And
// the two visible texts a section carries — its `title` and its toggle `rowLabel` — go through the
// name policy, so two owners never print the same words and the collision is reported on both sides.

import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import {
	CONTRACT_VERSION,
	SHELL_API,
	SECTION_TONES,
	createShellApi,
	registerSection,
	renderSections,
	reportOf,
	setSectionVisibilityOverride,
} from "../../src/contract/index.ts";
import type {
	RenderedSection,
	SectionContext,
	SectionInput,
	SectionLine,
	SectionRow,
} from "../../src/contract/index.ts";

type SymbolHolder = { [key: symbol]: unknown };

function reset(): void {
	delete (globalThis as unknown as SymbolHolder)[SHELL_API];
}

beforeEach(() => {
	reset();
});

const ctx: SectionContext = { theme: "dark", width: 40 };

/** The refs a render returns, so an order assertion reads like the rail. */
const refs = (sections: readonly RenderedSection[]): string[] => sections.map((entry) => `${entry.owner}/${entry.id}`);
const titles = (sections: readonly RenderedSection[]): string[] => sections.map((entry) => entry.title);
const rowLabels = (sections: readonly RenderedSection[]): string[] => sections.map((entry) => entry.rowLabel);
const body = (section: RenderedSection | undefined): unknown[] => [...(section?.lines ?? [])];

/** A conforming descriptor: a title and a body, nothing else. */
function descriptor(id: string, title: string, extra: Partial<SectionInput> = {}): SectionInput {
	return { id, title, lines: () => [`body ${id}`], ...extra };
}

// ---------------------------------------------------------------------------------------------
// Identity: `(owner, id)`, replaced in place, never merged
// ---------------------------------------------------------------------------------------------

test("a section is owned: two owners with one id keep two sections", () => {
	const app = createShellApi({ owner: "app", contract: CONTRACT_VERSION });
	const beta = createShellApi({ owner: "beta", contract: CONTRACT_VERSION });
	app.sections.register(descriptor("music", "Music"));
	beta.sections.register(descriptor("music", "Music"));

	const rendered = renderSections(ctx);
	assert.deepEqual(refs(rendered), ["app/music", "beta/music"], "both sections survive, each under its owner");
	assert.deepEqual(body(rendered[0]), ["body music"]);
	assert.equal(reportOf("app").accepted["sections"], 1);
	assert.equal(reportOf("beta").accepted["sections"], 1);
});

test("the same owner re-registering a section replaces it in place and is reported", () => {
	registerSection("app", descriptor("alpha", "Alpha", { order: 1 }));
	registerSection("app", descriptor("bravo", "Bravo", { order: 2 }));
	registerSection("app", descriptor("charlie", "Charlie", { order: 3 }));
	registerSection("app", descriptor("bravo", "Second", { order: 2 }));

	assert.deepEqual(refs(renderSections(ctx)), ["app/alpha", "app/bravo", "app/charlie"], "the replacement keeps its position");
	assert.deepEqual(titles(renderSections(ctx)), ["Alpha", "Second", "Charlie"]);
	assert.deepEqual(reportOf("app").replaced, [{ surface: "sections", key: "bravo" }]);
	assert.equal(reportOf("app").accepted["sections"], 4, "every accepted registration is counted");
});

test("a disposer removes exactly the section it registered and a double dispose is a no-op", () => {
	const dispose = registerSection("app", descriptor("one", "One"));
	registerSection("app", descriptor("two", "Two"));
	dispose();
	assert.deepEqual(refs(renderSections(ctx)), ["app/two"]);
	dispose();
	assert.deepEqual(refs(renderSections(ctx)), ["app/two"]);
});

test("a section whose fields are not the declared shape is refused and reported, not registered", () => {
	const noTitle = { id: "a", lines: () => ["body"] } as unknown as SectionInput;
	const noLines = { id: "b", title: "B" } as unknown as SectionInput;
	const notAMeta = { id: "c", title: "C", lines: () => ["body"], meta: "3" } as unknown as SectionInput;
	registerSection("app", noTitle);
	registerSection("app", noLines);
	registerSection("app", notAMeta);
	registerSection("app", { id: "", title: "D", lines: () => ["body"] });

	assert.deepEqual(renderSections(ctx), [], "nothing was stored");
	assert.deepEqual(
		reportOf("app").refused.map((entry) => [entry.code, entry.key]),
		[
			["invalid-name", "a"],
			["invalid-provider", "b"],
			["invalid-provider", "c"],
			["invalid-id", ""],
		],
	);
	assert.deepEqual(reportOf("app").accepted, {}, "a refused section counts nothing");
});

// ---------------------------------------------------------------------------------------------
// The title is a visible name: two owners keep both cards, disambiguated and reported
// ---------------------------------------------------------------------------------------------

test("two owners with the same title both survive as `Sections` and `Sections · owner`", () => {
	registerSection("app", descriptor("music", "Sections"));
	registerSection("beta", descriptor("comments", "Sections"));

	assert.deepEqual(refs(renderSections(ctx)), ["app/music", "beta/comments"], "two cards, never one merged card");
	assert.deepEqual(titles(renderSections(ctx)), ["Sections", "Sections · beta"]);

	const conflict = {
		surface: "section.title",
		name: "Sections",
		keeper: "app",
		claimant: "beta",
		display: "Sections · beta",
	};
	assert.deepEqual(reportOf("app").nameConflicts, [conflict], "the keeper sees that his plain name now collides");
	assert.deepEqual(reportOf("beta").nameConflicts, [conflict], "and the claimant sees the same record");
});

test("a replaced title releases the name it no longer claims", () => {
	registerSection("app", descriptor("one", "Worktrees"));
	registerSection("beta", descriptor("two", "Worktrees"));
	assert.deepEqual(titles(renderSections(ctx)), ["Worktrees", "Worktrees · beta"]);

	registerSection("app", descriptor("one", "Trees"));
	assert.deepEqual(titles(renderSections(ctx)), ["Trees", "Worktrees"], "the freed title falls back to plain");
	assert.deepEqual(reportOf("beta").nameConflicts, [], "a released claim leaves no conflict behind");
});

// ---------------------------------------------------------------------------------------------
// `lines(ctx)` is a function called once per render, never at registration
// ---------------------------------------------------------------------------------------------

test("lines(ctx) is called once per render, so two renders may draw different bodies", () => {
	let calls = 0;
	const seen: SectionContext[] = [];
	registerSection("app", {
		id: "a",
		title: "A",
		lines: (context) => {
			calls += 1;
			seen.push(context);
			return [`build ${calls}`];
		},
	});

	assert.equal(calls, 0, "registration never calls the body");
	const first = renderSections(ctx);
	const second = renderSections(ctx);
	assert.equal(calls, 2, "one call per render, never a static array");
	assert.deepEqual(body(first[0]), ["build 1"]);
	assert.deepEqual(body(second[0]), ["build 2"]);
	assert.deepEqual(seen, [ctx, ctx], "the host's context reaches the plugin untouched");
	assert.equal(ctx.theme, "dark", "the context carries the theme name");
	assert.equal(ctx.width, 40, "and the width the host has room for");
});

test("a throwing lines() drops only that section's body and is reported", () => {
	registerSection("app", {
		id: "broken",
		title: "Broken",
		lines: () => {
			throw new Error("the plugin is broken");
		},
	});
	registerSection("app", descriptor("fine", "Fine"));

	const rendered = renderSections(ctx);
	assert.deepEqual(refs(rendered), ["app/broken", "app/fine"], "the broken section still has a heading");
	assert.deepEqual(body(rendered[0]), [], "only its body is dropped");
	assert.deepEqual(body(rendered[1]), ["body fine"], "the sibling renders");
	assert.deepEqual(rendered[0]?.failure, { phase: "lines", detail: "the plugin is broken" });
	assert.equal(rendered[1]?.failure, undefined, "a working section carries no failure");
});

test("a body that is neither an array nor made of rows fails that body and nothing else", () => {
	const notAnArray = (): readonly SectionLine[] => "body" as unknown as readonly string[];
	const badRow = (): readonly SectionLine[] => [{ glyph: "x" } as unknown as SectionRow];
	registerSection("app", { id: "a", title: "A", lines: notAnArray });
	registerSection("app", { id: "b", title: "B", lines: badRow });
	registerSection("app", descriptor("c", "C"));

	const rendered = renderSections(ctx);
	assert.deepEqual(rendered.map((entry) => entry.failure?.phase), ["lines", "lines", undefined]);
	assert.match(rendered[0]?.failure?.detail ?? "", /array/);
	assert.match(rendered[1]?.failure?.detail ?? "", /label/);
	assert.deepEqual(body(rendered[2]), ["body c"]);
});

// ---------------------------------------------------------------------------------------------
// `meta(ctx)`: right-aligned, trimmed, isolated like `lines`
// ---------------------------------------------------------------------------------------------

test("meta(ctx) is right-aligned text, trimmed, and a blank one is absent", () => {
	registerSection("app", descriptor("a", "A", { meta: () => "  3 " }));
	registerSection("app", descriptor("b", "B", { meta: () => "   " }));
	registerSection("app", descriptor("c", "C"));

	const rendered = renderSections(ctx);
	assert.equal(rendered[0]?.meta, "3", "the host right-aligns what it is given, without the padding");
	assert.equal(rendered[1]?.meta, undefined, "a blank meta prints nothing");
	assert.equal(rendered[2]?.meta, undefined, "a section without meta prints nothing");
	assert.deepEqual(body(rendered[1]), ["body b"], "a blank meta costs no body");
});

test("a throwing meta() drops only that meta and is reported, keeping the body", () => {
	registerSection("app", {
		id: "a",
		title: "A",
		meta: () => {
			throw new Error("meta is broken");
		},
		lines: () => ["body a"],
	});
	registerSection("app", descriptor("b", "B", { meta: () => "2" }));

	const rendered = renderSections(ctx);
	assert.equal(rendered[0]?.meta, undefined);
	assert.deepEqual(body(rendered[0]), ["body a"], "a failed caption never costs the body");
	assert.deepEqual(rendered[0]?.failure, { phase: "meta", detail: "meta is broken" });
	assert.equal(rendered[1]?.meta, "2", "the sibling's meta is untouched");
	assert.equal(rendered[1]?.failure, undefined);
});

// ---------------------------------------------------------------------------------------------
// SectionRow: the shape the host receives, and the tone roles the theme paints
// ---------------------------------------------------------------------------------------------

test("the tones a row may name are the seven theme roles the host paints", () => {
	assert.deepEqual([...SECTION_TONES], ["text", "muted", "dim", "accent", "success", "error", "warning"]);
});

test("a body carries plain strings and structured rows exactly as the host receives them", () => {
	const onClick = (): void => {};
	registerSection("app", {
		id: "a",
		title: "A",
		lines: () => [
			"plain row",
			{ label: "inert", meta: "3", glyph: "•", tone: "success" },
			{ label: "clickable", glyph: "▸", tone: "accent", onClick },
		],
	});

	const lines = body(renderSections(ctx)[0]);
	assert.deepEqual(lines[0], "plain row", "a plain string is kept byte-identical");
	const inert = lines[1] as SectionRow;
	assert.equal(inert.label, "inert");
	assert.equal(inert.meta, "3");
	assert.equal(inert.glyph, "•");
	assert.equal(inert.tone, "success");
	assert.equal(Object.hasOwn(inert, "onClick"), false, "a row without onClick is inert: the host never claims the hover slot");
	const clickable = lines[2] as SectionRow;
	assert.equal(clickable.onClick, onClick, "a row with onClick is hoverable, and the host owns the slot");
});

test("a row whose tone is not a theme role fails the body and is reported", () => {
	const red = (): readonly SectionLine[] => [{ label: "red", tone: "red" } as unknown as SectionRow];
	registerSection("app", { id: "a", title: "A", lines: red });
	registerSection("app", descriptor("b", "B"));

	const rendered = renderSections(ctx);
	assert.deepEqual(body(rendered[0]), [], "a colour is never coerced into a role");
	assert.match(rendered[0]?.failure?.detail ?? "", /text, muted, dim, accent, success, error, warning/);
	assert.deepEqual(body(rendered[1]), ["body b"], "the sibling is unaffected");
});

// ---------------------------------------------------------------------------------------------
// `defaultVisible`: the initial state, overridden through one injectable seam
// ---------------------------------------------------------------------------------------------

test("defaultVisible is the initial state: absent is visible, false starts hidden", () => {
	registerSection("app", descriptor("a", "A"));
	registerSection("app", descriptor("b", "B", { defaultVisible: false }));

	const rendered = renderSections(ctx);
	assert.equal(rendered[0]?.visible, true);
	assert.equal(rendered[1]?.visible, false);
	assert.deepEqual(body(rendered[1]), [], "a hidden section is not built: nobody paints its body");
});

test("a stored override wins over defaultVisible and reaches the render through one seam", () => {
	registerSection("app", descriptor("a", "A"));
	registerSection("app", descriptor("b", "B", { defaultVisible: false }));

	setSectionVisibilityOverride((owner, id) => (owner === "app" && id === "a" ? false : undefined));
	assert.deepEqual(renderSections(ctx).map((entry) => entry.visible), [false, false], "the stored value wins");

	setSectionVisibilityOverride((_owner, id) => (id === "b" ? true : undefined));
	assert.deepEqual(renderSections(ctx).map((entry) => entry.visible), [true, true], "and it can show a hidden section");

	setSectionVisibilityOverride(undefined);
	assert.deepEqual(renderSections(ctx).map((entry) => entry.visible), [true, false], "no seam, no override");
});

test("a defaultVisible that is not a boolean is ignored and reported", () => {
	const notABoolean = { id: "a", title: "A", defaultVisible: "no", lines: () => ["body"] } as unknown as SectionInput;
	registerSection("app", notABoolean);

	assert.equal(renderSections(ctx)[0]?.visible, true, "a truthy string never hides a section");
	assert.deepEqual(
		reportOf("app").refused.map((entry) => [entry.code, entry.key]),
		[["invalid-default-visible", "a"]],
	);
	assert.equal(reportOf("app").accepted["sections"], 1, "the section itself still exists");
});

// ---------------------------------------------------------------------------------------------
// `rowLabel`: the toggle text, shape-checked, then the name policy on its own surface
// ---------------------------------------------------------------------------------------------

test("rowLabel is the toggle text: an explicit one wins, and an absent one is derived from the title", () => {
	registerSection("app", descriptor("a", "Music Player", { rowLabel: "tunes" }));
	registerSection("app", descriptor("b", "Now Playing"));
	registerSection("app", descriptor("c", "BASH CARD → status"));
	registerSection("app", descriptor("d", "···"));

	assert.deepEqual(rowLabels(renderSections(ctx)), ["tunes", "now playing", "bash card status", "section"]);
});

test("a rowLabel that is not a short plain name is refused and reported, never rewritten", () => {
	registerSection("app", descriptor("a", "A", { rowLabel: "Bash card → rendering" }));
	registerSection("app", descriptor("b", "B", { rowLabel: "one two three four" }));
	registerSection("app", descriptor("c", "C", { rowLabel: "   " }));

	assert.deepEqual(renderSections(ctx), [], "a registration with an unusable label registers nothing");
	assert.deepEqual(
		reportOf("app").refused.map((entry) => [entry.code, entry.key]),
		[
			["invalid-name", "a"],
			["invalid-name", "b"],
			["invalid-name", "c"],
		],
	);
});

test("an explicit rowLabel goes through the name policy on its own surface", () => {
	registerSection("app", descriptor("a", "Player", { rowLabel: "music" }));
	registerSection("beta", descriptor("b", "Queue", { rowLabel: "music" }));

	assert.deepEqual(rowLabels(renderSections(ctx)), ["music", "music · beta"]);
	assert.deepEqual(
		reportOf("app").nameConflicts.map((conflict) => [conflict.surface, conflict.name, conflict.claimant]),
		[["section.rowLabel", "music", "beta"]],
		"the toggle text is claimed on its own surface, apart from the title",
	);
	assert.deepEqual(
		reportOf("beta").nameConflicts.map((conflict) => conflict.display),
		["music · beta"],
	);
});

test("a derived rowLabel is disambiguated over the whole render, never per registration", () => {
	registerSection("app", descriptor("one", "Music"));
	registerSection("beta", descriptor("two", "Music"));
	assert.deepEqual(rowLabels(renderSections(ctx)), ["music", "music 2"], "two toggles never read the same");

	reset();
	registerSection("beta", descriptor("two", "Music"));
	registerSection("app", descriptor("one", "Music"));
	assert.deepEqual(rowLabels(renderSections(ctx)), ["music", "music 2"], "and the load order never decides which one");

	reset();
	registerSection("app", descriptor("one", "Music"));
	assert.deepEqual(rowLabels(renderSections(ctx)), ["music"], "the derived label of a lone section is not suffixed");
});

// ---------------------------------------------------------------------------------------------
// `placement`: an owned reference or a host part, resolved without throwing
// ---------------------------------------------------------------------------------------------

test("placement puts a section after a host part and after an owned section", () => {
	registerSection("app", descriptor("foot", "Foot"));
	registerSection("app", descriptor("afterAgents", "Agents", { placement: { after: "agents" } }));
	registerSection("app", descriptor("first", "First", { placement: "start" }));
	registerSection("app", descriptor("tail", "Tail", { placement: { after: { owner: "app", id: "foot" } } }));

	const rendered = renderSections(ctx);
	assert.deepEqual(refs(rendered), ["app/first", "app/afterAgents", "app/foot", "app/tail"]);
	assert.deepEqual(rendered.map((entry) => entry.placement), [
		"start",
		{ after: "agents" },
		"end",
		{ after: { owner: "app", id: "foot" } },
	]);
});

test("an anchor names an owner, so a shared section id never misplaces a card", () => {
	registerSection("app", descriptor("top", "Top"));
	registerSection("beta", descriptor("top", "Top"));
	registerSection("beta", descriptor("follower", "Follower", { placement: { after: { owner: "app", id: "top" } } }));

	assert.deepEqual(
		refs(renderSections(ctx)),
		["app/top", "beta/follower", "beta/top"],
		"beta's card sits right after the card its owner names, never after the section that shares the id",
	);
});

test("an unsatisfiable or malformed anchor falls back to the end and is reported, never throwing", () => {
	registerSection("app", descriptor("a", "A", { placement: { after: { owner: "ghost", id: "gone" } } }));
	registerSection("app", descriptor("b", "B", { placement: { after: "nowhere" } as unknown as SectionInput["placement"] }));
	registerSection("app", descriptor("c", "C"));

	const rendered = renderSections(ctx);
	assert.deepEqual(refs(rendered), ["app/a", "app/b", "app/c"]);
	assert.deepEqual(rendered.map((entry) => entry.placement), ["end", "end", "end"]);

	const refused = reportOf("app").refused;
	assert.deepEqual(refused.map((entry) => [entry.code, entry.key]), [
		["invalid-placement", "b"],
		["invalid-placement", "a"],
	]);
	assert.match(refused.find((entry) => entry.key === "a")?.detail ?? "", /landed at the end/);
	assert.match(refused.find((entry) => entry.key === "b")?.detail ?? "", /after is/);
});

test("a placement cycle falls back to the end and is reported for every member", () => {
	registerSection("app", descriptor("a", "A", { placement: { after: { owner: "app", id: "b" } } }));
	registerSection("app", descriptor("b", "B", { placement: { after: { owner: "app", id: "a" } } }));
	registerSection("app", descriptor("c", "C", { placement: { after: { owner: "app", id: "a" } } }));

	assert.deepEqual(
		refs(renderSections(ctx)),
		["app/a", "app/c", "app/b"],
		"nothing is dropped from the rail, and c keeps the request it named: right after a",
	);
	assert.deepEqual(
		reportOf("app").refused.map((entry) => [entry.code, entry.key]),
		[
			["invalid-placement", "a"],
			["invalid-placement", "b"],
		],
		"the cycle's own members are reported; a follower of a broken anchor is not",
	);
});

// ---------------------------------------------------------------------------------------------
// Ordering: `(order, owner, id)`, never the load order
// ---------------------------------------------------------------------------------------------

test("an equal order breaks by owner then id, so the load order never decides", () => {
	registerSection("beta", descriptor("yankee", "Yankee", { order: 1 }));
	registerSection("app", descriptor("zulu", "Zulu", { order: 1 }));
	registerSection("beta", descriptor("alpha", "Alpha", { order: 1 }));
	registerSection("app", descriptor("mike", "Mike"));

	const ordered = refs(renderSections(ctx));
	assert.deepEqual(ordered, ["app/zulu", "beta/alpha", "beta/yankee", "app/mike"], "a finite order first, then the ties by owner, then id");

	reset();
	registerSection("app", descriptor("mike", "Mike"));
	registerSection("beta", descriptor("alpha", "Alpha", { order: 1 }));
	registerSection("app", descriptor("zulu", "Zulu", { order: 1 }));
	registerSection("beta", descriptor("yankee", "Yankee", { order: 1 }));
	assert.deepEqual(refs(renderSections(ctx)), ordered, "the reversed registration order draws the same rail");
});

// ---------------------------------------------------------------------------------------------
// The render is a pure read of a frozen snapshot
// ---------------------------------------------------------------------------------------------

test("renderSections returns a frozen, ordered snapshot and writes nothing back", () => {
	registerSection("app", descriptor("a", "A", { meta: () => "1" }));
	const before = reportOf("app");
	const rendered = renderSections(ctx);

	assert.ok(Object.isFrozen(rendered), "the list is frozen");
	assert.ok(Object.isFrozen(rendered[0]), "each descriptor is frozen");
	assert.ok(Object.isFrozen(rendered[0]?.lines), "the body is frozen");
	assert.deepEqual(reportOf("app"), before, "a render registers, replaces and refuses nothing");
	assert.deepEqual(renderSections(ctx).map((entry) => entry.id), ["a"], "and the same state renders the same list");
});
