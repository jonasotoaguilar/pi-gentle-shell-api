// Section visibility and collapse: shell-api-owned state, one store file, read per (owner, id).
//
// There is no oracle suite for `visibility.ts` (the original covered it through the rail and the
// `Sections` rows). This suite pins the state itself and — the reason the module exists — that the
// contract's section render honours it through `setSectionVisibilityOverride`.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
	installSectionVisibilityOverride,
	isSectionCollapsed,
	isSectionVisible,
	getSectionCollapsed,
	getSectionVisibility,
	setSectionCollapsed,
	setSectionVisible,
} from "../../src/bridge/visibility.ts";
import { renderSections, registerSection } from "../../src/contract/sections.ts";
import { createStoreSurface } from "../../src/contract/store.ts";
import { BRIDGE_STORE_OWNER, SECTIONS_COLLAPSED_KEY, SECTIONS_STORE_KEY } from "../../src/bridge/visibility.ts";

const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

let configHome: string;
let previousConfigHome: string | undefined;

test.beforeEach(() => {
	configHome = mkdtempSync(join(tmpdir(), "gsb-visibility-"));
	previousConfigHome = process.env.GENTLE_PI_CONFIG_HOME;
	process.env.GENTLE_PI_CONFIG_HOME = configHome;
	delete holder()[REGISTRY];
});

test.afterEach(() => {
	if (previousConfigHome === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
	else process.env.GENTLE_PI_CONFIG_HOME = previousConfigHome;
	rmSync(configHome, { recursive: true, force: true });
});

const section = (owner: string, id: string, defaultVisible?: boolean): { owner: string; id: string; defaultVisible?: boolean } =>
	defaultVisible === undefined ? { owner, id } : { owner, id, defaultVisible };

// ---------------------------------------------------------------------------------------------
// The state: visible by default, one file, keyed per (owner, id)
// ---------------------------------------------------------------------------------------------

test("nothing stored means the section's own default, which is visible", () => {
	assert.equal(isSectionVisible(getSectionVisibility(), section("acme", "music")), true);
	assert.equal(
		isSectionVisible(getSectionVisibility(), section("acme", "music", false)),
		false,
		"a section that starts hidden stays hidden until the user says otherwise",
	);
});

test("a stored choice wins over the section's default and survives a fresh read", () => {
	setSectionVisible("acme", "music", false);

	assert.equal(isSectionVisible(getSectionVisibility(), section("acme", "music")), false);
	assert.deepEqual({ ...getSectionVisibility() }, { '["acme","music"]': false });

	setSectionVisible("acme", "music", true);
	assert.equal(isSectionVisible(getSectionVisibility(), section("acme", "music")), true);
});

test("one file holds every owner's sections: <config home>/gentle-shell/<owner>.json", () => {
	setSectionVisible("acme", "music", false);

	assert.equal(
		existsSync(join(configHome, "gentle-shell", `${BRIDGE_STORE_OWNER}.json`)),
		true,
		"the visibility state is the contract store's file for the bridge's own owner",
	);
});

test("two owners' sections never share a key, even with the same id", () => {
	setSectionVisible("acme", "music", false);

	assert.equal(isSectionVisible(getSectionVisibility(), section("other", "music")), true);
	assert.equal(isSectionVisible(getSectionVisibility(), section("acme", "music")), false);
});

test("a hand-edited non-boolean is ignored instead of coerced", () => {
	createStoreSurface(BRIDGE_STORE_OWNER).set(SECTIONS_STORE_KEY, { '["acme","music"]': "yes" });

	assert.deepEqual({ ...getSectionVisibility() }, {});
	assert.equal(isSectionVisible(getSectionVisibility(), section("acme", "music")), true);
});

test("collapse is its own key in the same file, and a section starts expanded", () => {
	assert.equal(isSectionCollapsed(getSectionCollapsed(), section("acme", "music")), false);

	setSectionCollapsed("acme", "music", true);

	assert.equal(isSectionCollapsed(getSectionCollapsed(), section("acme", "music")), true);
	assert.equal(isSectionVisible(getSectionVisibility(), section("acme", "music")), true, "one does not move the other");
});

test("writing one section's flag keeps the other sections' flags", () => {
	setSectionVisible("acme", "one", false);
	setSectionVisible("acme", "two", false);
	setSectionVisible("acme", "two", true);

	assert.deepEqual({ ...getSectionVisibility() }, { '["acme","one"]': false, '["acme","two"]': true });
});

// ---------------------------------------------------------------------------------------------
// The contract seam: the render asks this module whether a section is visible
// ---------------------------------------------------------------------------------------------

const register = (owner: string, id: string, defaultVisible?: boolean): void => {
	registerSection(owner, {
		id,
		title: id.toUpperCase(),
		...(defaultVisible === undefined ? {} : { defaultVisible }),
		lines: () => [`body ${id}`],
	});
};

const render = (): readonly { id: string; visible: boolean; lines: readonly unknown[] }[] =>
	renderSections({ theme: "dark", width: 80 }).map((section) => ({
		id: section.id,
		visible: section.visible,
		lines: section.lines,
	}));

test("installing the override makes a stored choice real in the contract's render", () => {
	register("acme", "music");
	register("acme", "news");

	assert.equal(render().every((entry) => entry.visible), true, "nothing stored, both visible");

	setSectionVisible("acme", "music", false);
	installSectionVisibilityOverride();

	const rendered = render();
	const music = rendered.find((entry) => entry.id === "music");
	assert.equal(music?.visible, false, "the stored choice hides the section");
	assert.deepEqual(music?.lines, [], "a hidden section is not built");
	assert.equal(rendered.find((entry) => entry.id === "news")?.visible, true);
});

test("the override answers per (owner, id), so one owner's choice cannot reach another's", () => {
	register("acme", "music");
	register("other", "music");
	setSectionVisible("acme", "music", false);
	installSectionVisibilityOverride();

	const rendered = renderSections({ theme: "dark", width: 80 });
	assert.deepEqual(
		rendered.map((entry) => [entry.owner, entry.visible]),
		[
			["acme", false],
			["other", true],
		],
		"the registry orders by (order, owner, id), so acme sorts first",
	);
});
