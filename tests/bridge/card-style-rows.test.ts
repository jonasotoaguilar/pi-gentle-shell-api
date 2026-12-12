// The `Card style` line (S2, S8, and the S5 collision cases): the host's own line, extended in place,
// with a separate-line fallback that is reported rather than silent — plus the package's own
// float/neon switch, whose host coupling is INJECTED instead of resolved through a runtime `require`.
//
// Ported from `odd-worktree/tests/shell-api/card-style-rows.test.ts` and
// `odd-worktree/tests/shell-api/card-style-switch-rows.test.ts` (12e9b9a), adapted to contract v2:
// a style is keyed `(owner, id)`, the value a human reads is the contract's unique `label`, the
// selection is the contract's `resolveCardStyleSelection`, the persisted choice is the contract's
// per-owner store, and the page is declared on the provider (`page: { host: "Cards" }`) instead of
// carried on every row.
//
// Set aside verbatim, with the owning unit:
// - every case that drives `armShellApi`/`createFakeHost` (`capture extends the host's own Card style
//   line…`, the two `a stale selection…` reopen cases, `a disposed style leaves the line…`, the
//   `the fallback provider is registered only while…` menu half): the splice has one caller, the
//   capture backend (`src/bridge/capture.ts`), and hooking it there is `capture`'s own unit (T16's
//   deferred list). The behaviour of the splice itself is pinned below on the live rows array.
// - `a style's own preview is what the user sees`: a v2 `CardStyleInput` carries no `preview`
//   (`src/contract/types.ts:874-885`), so every value previews the derived literal. Reported as a
//   parity gap, not silently dropped.
// - the `registerRows`-throws case for the switch's provider id: v2 has no reserved-id list (S4);
//   a plugin registers under its own owner, so the ids cannot collide by construction.
//
// Host coupling, re-verified against the Gentle Shell checkout (the oracle's citations had drifted):
// the host's own `Card style` rows are `extensions/gentle-shell.ts:3634-3651` (category `Cards` at
// `:3634`, rows `:3637-3649`, `setting: "Card style"` at `:3649`), the consecutive-row coalescing is
// `lib/visual-customize-view.ts:396-403` (and `last?.setting === row.choice.setting` at `:400`), the
// row shape is `lib/visual-customize-view.ts:107-124`, and the live style slot the switch mirrors is
// `lib/shell-card.ts:40-49`.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
	CARD_STYLE_FALLBACK_SETTING,
	CARD_STYLE_HOST_NOTE,
	CARD_STYLE_ROWS_PROVIDER_ID,
	CARD_STYLE_ROW_LABEL,
	CARD_STYLE_SWITCH_ROWS_PROVIDER_ID,
	CARD_STYLE_SWITCH_SETTING,
	cardStyleRowMode,
	cardStyleSelectionReader,
	cardStyleSwitchRows,
	extendCardStyleLine,
	getCardStyleSelection,
	setCardStyleSelection,
	installCardStylePreference,
	installCardStyleRows,
	installCardStyleSwitchRows,
	resetCardStyleRowStateForTests,
	type CardStylePreference,
} from "../../src/bridge/card-style-rows.ts";
import { CARD_STYLE_NATIVE, HOST_CARD_STYLE_SETTING, HOST_CARD_STYLE_VALUES } from "../../src/bridge/card-style-line.ts";
import { snapshotProviders } from "../../src/bridge/bus.ts";
import type { HostCustomizeRow, HostInlineHelpers } from "../../src/bridge/host-types.ts";
import { resetNoticesForTests, snapshotNotices } from "../../src/bridge/notices.ts";
import { resetRepaintForTests, setRepaintHost } from "../../src/bridge/repaint.ts";
import { registerCardStyle } from "../../src/contract/card-styles.ts";
import { reportOf } from "../../src/contract/shell.ts";
import { SELECTION_STORE, resolveCardStyleSelection, setSelectionStore } from "../../src/contract/selections.ts";
import type { CardStyleFrame, CardStyleInput, Row } from "../../src/contract/types.ts";

/** The registry and the selection store are process-global slots, as in every v2 suite. */
const REGISTRY = Symbol.for("gentle-pi.shell-api/v2");
const holder = (): Record<symbol, unknown> => globalThis as unknown as Record<symbol, unknown>;

/** `lib/shell-card.ts:40` — the live style slot a running host announces itself on. */
const HOST_CARD_STYLE_SLOT = Symbol.for("gentle-pi.card-style");

let configHome: string;
let previousConfigHome: string | undefined;
let hostStyle: "neon" | "float";
let hostActions: string[];
let frames: number;

test.before(() => {
	configHome = mkdtempSync(join(tmpdir(), "gsb-card-rows-"));
	previousConfigHome = process.env.GENTLE_PI_CONFIG_HOME;
	process.env.GENTLE_PI_CONFIG_HOME = configHome;
});

test.after(() => {
	if (previousConfigHome === undefined) delete process.env.GENTLE_PI_CONFIG_HOME;
	else process.env.GENTLE_PI_CONFIG_HOME = previousConfigHome;
	rmSync(configHome, { recursive: true, force: true });
});

test.beforeEach(() => {
	rmSync(join(configHome, "gentle-shell"), { recursive: true, force: true });
	delete holder()[REGISTRY];
	delete holder()[SELECTION_STORE];
	delete holder()[HOST_CARD_STYLE_SLOT];
	setSelectionStore(cardStyleSelectionReader);
	installCardStylePreference(undefined);
	resetCardStyleRowStateForTests();
	resetNoticesForTests();
	resetRepaintForTests();
	hostStyle = "float";
	hostActions = [];
	frames = 0;
	setRepaintHost({
		terminal: {},
		requestRender: () => {
			frames += 1;
		},
	});
});

// ---------------------------------------------------------------------------------------------
// The host's menu, its own `Card style` line, and the row helpers every case uses
// ---------------------------------------------------------------------------------------------

const inline = (): HostInlineHelpers => ({
	input: async () => undefined,
	capture: async () => undefined,
	confirm: async () => false,
});

const frame = (): CardStyleFrame => ({
	top: (ctx) => "▛".repeat(ctx.width),
	line: (ctx) => ctx.text,
	bottom: (ctx) => "▙".repeat(ctx.width),
});

/** One style, declared through the contract's own `(owner, id)` registration. */
const style = (owner: string, id: string, extra: Partial<CardStyleInput> = {}): (() => void) =>
	registerCardStyle(owner, { id, label: id, frame: frame(), ...extra });

/** The host's own `Card style` row, shaped like `extensions/gentle-shell.ts:3637-3649`. */
const hostStyleRow = (value: "neon" | "float", action?: () => Promise<void>): HostCustomizeRow => ({
	category: "Cards",
	label: () => `Card style: ${value}`,
	preview: () => ({ title: `Cards · ${value}`, sample: `${value} chrome + prompt` }),
	action:
		action ??
		(async () => {
			hostStyle = value;
			hostActions.push(value);
		}),
	choice: {
		setting: HOST_CARD_STYLE_SETTING,
		value,
		current: () => hostStyle === value,
		hint: "How conversation cards are drawn",
	},
});

/** A plain host row: no `choice`, so it never joins a setting line. */
const plainRow = (category: string, label: string): HostCustomizeRow => ({
	category,
	label,
	preview: () => ({ title: label, sample: `${label}: what this row reads` }),
	action: () => {},
});

/** The host's menu, with its own `Card style` line inside `Cards`. */
const rowsWithHostLine = (floatAction?: () => Promise<void>): HostCustomizeRow[] => [
	plainRow("Cards", "Card bash: builtin"),
	plainRow("Cards", "Card output: builtin"),
	{
		category: "Cards",
		label: "Card content: default",
		preview: () => ({ title: "Card content: default", sample: "previews + counts" }),
		action: () => {},
		choice: { setting: "Card content", value: "default", current: () => true },
	},
	hostStyleRow("neon"),
	hostStyleRow("float", floatAction),
	plainRow("Layout", "Layout: builtin"),
];

/** The same menu WITHOUT the host's line: the fallback path (a renamed setting, a narrower host). */
const rowsWithoutHostLine = (): HostCustomizeRow[] => [
	plainRow("Cards", "Card bash: builtin"),
	plainRow("Cards", "Card output: builtin"),
	plainRow("Layout", "Layout: builtin"),
];

/** The host's renderer: consecutive rows sharing one `setting` draw as one `●`/`○` line. */
const toggleLines = (rows: readonly HostCustomizeRow[]): string[] => {
	const lines: string[] = [];
	let index = 0;
	while (index < rows.length) {
		const setting = rows[index]?.choice?.setting;
		if (setting === undefined) {
			index += 1;
			continue;
		}
		let end = index;
		while (end + 1 < rows.length && rows[end + 1]?.choice?.setting === setting) end += 1;
		const marks = rows.slice(index, end + 1).map((row) => {
			const current = row.choice?.current() === true;
			return `${current ? "●" : "○"} ${row.choice?.value ?? ""}`.trim();
		});
		lines.push(`${setting} ${marks.join(" ")}`);
		index = end + 1;
	}
	return lines;
};

const settingLines = (rows: readonly HostCustomizeRow[], setting: string): string[] =>
	toggleLines(rows).filter((line) => line.startsWith(`${setting} `));

const labelText = (row: { readonly label: string | (() => string) }): string =>
	typeof row.label === "function" ? row.label() : row.label;

/** What a row's `action` needs: the host's inline helpers, unused by these rows. */
type Pressable = { action?(inline: HostInlineHelpers): void | Promise<void> } | undefined;

/** Press one row, exactly as the host's view does on Enter (`lib/visual-customize-view.ts:587`). */
const press = async (row: Pressable): Promise<void> => {
	assert.ok(row !== undefined, "the row to press exists");
	await row.action?.(inline());
};

/** The value row of one setting, by the value the user reads. */
const valueRow = (
	rows: readonly HostCustomizeRow[],
	setting: string,
	value: string,
): HostCustomizeRow | undefined => rows.find((row) => row.choice?.setting === setting && row.choice.value === value);

/** The provider ids on the rows surface, filtered to the shell API's own two lines. */
const providerIds = (): string[] =>
	snapshotProviders()
		.map((provider) => provider.id)
		.filter((id) => id === CARD_STYLE_ROWS_PROVIDER_ID || id === CARD_STYLE_SWITCH_ROWS_PROVIDER_ID);

/** Every string a notice carried, joined so one `match` reads them all. */
const noticeText = (): string => snapshotNotices().entries.map((entry) => entry.message).join("\n");

// ---------------------------------------------------------------------------------------------
// Extended mode: the host's line grows, in the host's position
// ---------------------------------------------------------------------------------------------

test("the host's own Card style line grows in place instead of gaining a second line", () => {
	const rows = rowsWithHostLine();
	installCardStyleRows();
	style("loon", "loon.cute", { label: "cute" });

	assert.equal(extendCardStyleLine(rows), "extended");
	assert.equal(cardStyleRowMode(), "extended");
	assert.deepEqual(settingLines(rows, HOST_CARD_STYLE_SETTING), ["Card style ○ neon ● float ○ cute"]);
	assert.deepEqual(settingLines(rows, CARD_STYLE_FALLBACK_SETTING), [], "no second line was contributed");
});

test("the host's rows stay at their index; only current() and action() are wrapped (S5)", () => {
	const rows = rowsWithHostLine();
	const neonRow = rows[3] as HostCustomizeRow;
	const floatRow = rows[4] as HostCustomizeRow;
	installCardStyleRows();
	style("loon", "loon.cute", { label: "cute" });

	extendCardStyleLine(rows);

	const wrapped = rows[3] as HostCustomizeRow;
	assert.notEqual(wrapped, neonRow, "a shallow clone, because current() must answer differently");
	assert.notEqual(rows[4], floatRow, "both host rows are wrapped, not just the first");

	// Presentation and identity stay the host's own; only the two behaviour hooks are wrapped.
	for (const field of ["label", "preview", "category", "keyhint", "visible"] as const) {
		assert.equal(wrapped[field], neonRow[field], `${field} is the host's own`);
	}
	const before = neonRow.choice;
	const after = wrapped.choice;
	assert.ok(before !== undefined && after !== undefined, "both rows carry a choice");
	for (const field of ["setting", "value", "hint", "applyOnMove"] as const) {
		assert.equal(after[field], before[field], `choice.${field} is untouched`);
	}
	assert.notEqual(after.current, before.current, "current() is wrapped");
	assert.equal(after.current(), before.current(), "and it delegates while no shell API style is selected");
	assert.notEqual(wrapped.action, neonRow.action, "action() is wrapped: pressing a host value exits the style");

	assert.equal(rows[5]?.choice?.value, "cute", "the registered value follows immediately");
	assert.deepEqual(
		rows.filter((row) => row.category === "Cards").map((row) => row.choice?.setting ?? "—"),
		["—", "—", "Card content", HOST_CARD_STYLE_SETTING, HOST_CARD_STYLE_SETTING, HOST_CARD_STYLE_SETTING],
		"the line stays where the host put it, after Card content",
	);
});

test("while a shell API style is selected the host's own values are not current, and pressing one is the way back", async () => {
	const rows = rowsWithHostLine();
	installCardStyleRows();
	style("loon", "loon.cute", { label: "cute" });
	extendCardStyleLine(rows);

	assert.deepEqual(settingLines(rows, HOST_CARD_STYLE_SETTING), [
		"Card style ○ neon ● float ○ cute",
	], "native: the host's own answer is delegated and no shell API value is current");

	await press(valueRow(rows, HOST_CARD_STYLE_SETTING, "cute"));

	assert.equal(getCardStyleSelection(), "loon.cute", "the shell API persisted its own id");
	assert.deepEqual(settingLines(rows, HOST_CARD_STYLE_SETTING), [
		"Card style ○ neon ○ float ● cute",
	], "exactly one current value, and it is the shell API's");
	assert.deepEqual(hostActions, [], "the host's own setter never ran for a shell API value");

	// Pressing a host value IS the way back: the host's own action runs, and the wrapped action clears
	// the shell API selection, so the host renders again.
	await press(rows[4]);
	assert.deepEqual(hostActions, ["float"], "the host's setter ran");
	assert.equal(getCardStyleSelection(), CARD_STYLE_NATIVE, "and the shell API selection is native again");
	assert.equal(resolveCardStyleSelection().kind, "native", "so nothing repaints the host's frame any more");
	assert.deepEqual(settingLines(rows, HOST_CARD_STYLE_SETTING), [
		"Card style ○ neon ● float ○ cute",
	], "exactly one bullet, on the host's value");
});

test("a throwing host action still returns to native and is recorded, never thrown out of the menu", async () => {
	const rows = rowsWithHostLine(async () => {
		throw new Error("host setter exploded");
	});
	installCardStyleRows();
	style("loon", "loon.cute", { label: "cute" });
	extendCardStyleLine(rows);
	await press(valueRow(rows, HOST_CARD_STYLE_SETTING, "cute"));
	assert.equal(getCardStyleSelection(), "loon.cute");

	await assert.doesNotReject(async () => press(rows[4]), "the menu keeps working");

	assert.equal(
		getCardStyleSelection(),
		CARD_STYLE_NATIVE,
		"a failed host action must not leave the user trapped in a shell API style",
	);
	assert.match(noticeText(), /host setter exploded/u, "and the failure is recorded, not swallowed silently");
});

test("a stale selection lets the host's own values speak again", () => {
	const dispose = style("loon", "loon.cute", { label: "cute" });
	const rows = rowsWithHostLine();
	installCardStyleRows();
	setCardStyleSelection("loon.cute");
	assert.equal(cardStyleSelectionReader("card-style", "style"), "loon.cute", "the reader the host installs answers");
	extendCardStyleLine(rows);
	assert.match(settingLines(rows, HOST_CARD_STYLE_SETTING)[0] ?? "", /● cute$/u);
	dispose();

	// The style nobody owns any more: `missing`, so the host's own rows speak and no dead bullet is drawn.
	assert.equal(resolveCardStyleSelection().kind, "missing");
	const reopened = rowsWithHostLine();
	extendCardStyleLine(reopened);
	assert.deepEqual(settingLines(reopened, HOST_CARD_STYLE_SETTING), [
		"Card style ○ neon ● float",
	], "the selection names a style nobody owns: native behaviour, no dead bullet");
});

test("three plugins, three styles, one line, deterministic order", () => {
	const rows = rowsWithHostLine();
	installCardStyleRows();
	// Three independent plugins registering in an arbitrary order; `order` decides among two of them.
	style("loon", "loon.loud", { label: "loud", order: 20 });
	style("pix", "pix.mono", { label: "mono", order: 10 });
	style("zephyr", "zephyr.wave", { label: "wave" });

	extendCardStyleLine(rows);

	assert.deepEqual(settingLines(rows, HOST_CARD_STYLE_SETTING), [
		"Card style ○ neon ● float ○ mono ○ loud ○ wave",
	]);
});

test("nothing capped or hidden: the line carries every registered value", () => {
	const rows = rowsWithHostLine();
	installCardStyleRows();
	const registered = Array.from({ length: 12 }, (_, index) => `plugin.${index}`);
	for (const id of registered) style("loon", id, { label: id });

	extendCardStyleLine(rows);

	// The contract's own order, `(order, owner, id)` compared by code unit — never registration order, so
	// two builds of one state and two loads of one plugin always draw the same line.
	const byCodeUnit = [...registered].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
	assert.deepEqual(
		rows.filter((row) => row.choice?.setting === HOST_CARD_STYLE_SETTING).map((row) => row.choice?.value),
		["neon", "float", ...byCodeUnit],
	);
});

test("with no style registered the host's line is left exactly as it was", () => {
	const rows = rowsWithHostLine();
	const before = rows[4];
	installCardStyleRows();

	assert.equal(extendCardStyleLine(rows), "extended");
	assert.deepEqual(settingLines(rows, HOST_CARD_STYLE_SETTING), ["Card style ○ neon ● float"]);
	assert.equal(rows.length, 6, "not a row more");
	assert.equal(rows[4], before, "and the host's own row object was not even cloned");
});

test("every value the shell API adds carries a preview, and a preview can never take the menu down", () => {
	const rows = rowsWithHostLine();
	installCardStyleRows();
	style("loon", "loon.cute", { label: "cute" });
	style("pix", "pix.mono", { label: "mono" });

	extendCardStyleLine(rows);

	const values = rows.filter((row) => row.choice?.setting === HOST_CARD_STYLE_SETTING).slice(2);
	assert.equal(values.length, 2);
	for (const row of values) {
		assert.equal(typeof row.preview, "function", `${String(row.choice?.value)} carries a preview`);
		const preview = row.preview?.();
		assert.equal(typeof preview?.title, "string");
		assert.ok((preview?.title.length ?? 0) > 0, "the title names the row");
		assert.equal(typeof preview?.sample, "string");
		assert.ok((preview?.sample.length ?? 0) > 0, "the sample says what the value does");
	}
	assert.equal(values[0]?.preview?.().title, "Cards · cute", "the value's own label is the depiction");
});

test("a style pick persists first and asks for one frame", async () => {
	const rows = rowsWithHostLine();
	installCardStyleRows();
	style("loon", "loon.cute", { label: "cute" });
	extendCardStyleLine(rows);
	frames = 0;

	await press(valueRow(rows, HOST_CARD_STYLE_SETTING, "cute"));

	assert.equal(getCardStyleSelection(), "loon.cute");
	assert.equal(frames, 1, "ONE frame for a pick that changed something");
	await press(valueRow(rows, HOST_CARD_STYLE_SETTING, "cute"));
	assert.equal(frames, 1, "and a press that changes nothing costs none");
});

test("a disposed style leaves the line and the rest keep working", () => {
	const rows = rowsWithHostLine();
	installCardStyleRows();
	const dispose = style("loon", "loon.cute", { label: "cute" });
	style("pix", "pix.mono", { label: "mono" });
	extendCardStyleLine(rows);
	assert.match(settingLines(rows, HOST_CARD_STYLE_SETTING)[0] ?? "", /cute/u);

	dispose();
	// The host rebuilds its rows array on every menu open, which is why the splice runs per build.
	const reopened = rowsWithHostLine();
	extendCardStyleLine(reopened);

	assert.deepEqual(settingLines(reopened, HOST_CARD_STYLE_SETTING), [
		"Card style ○ neon ● float ○ mono",
	]);
});

// ---------------------------------------------------------------------------------------------
// S5: the collisions two owners can reach, and what happens instead of a silent merge
// ---------------------------------------------------------------------------------------------

test("two owners, one id, different labels: both values, one bullet, and the shadowed value is reported", async () => {
	const rows = rowsWithHostLine();
	installCardStyleRows();
	// The same id under two owners is two registrations (the contract keys `(owner, id)`), and the
	// labels differ because a duplicate label is refused. The stored selection names an ID, so only one
	// of the two can ever be current: which one is decided by `(order, owner, id)`, never by load order.
	style("acme", "cute", { label: "acme cute" });
	style("beta", "cute", { label: "beta cute" });
	extendCardStyleLine(rows);

	assert.deepEqual(settingLines(rows, HOST_CARD_STYLE_SETTING), [
		"Card style ○ neon ● float ○ acme cute ○ beta cute",
	], "two values, no silent merge: the labels are the contract's unique ones");

	await press(valueRow(rows, HOST_CARD_STYLE_SETTING, "acme cute"));
	assert.deepEqual(settingLines(rows, HOST_CARD_STYLE_SETTING), [
		"Card style ○ neon ○ float ● acme cute ○ beta cute",
	], "one bullet, on the owner the contract resolves for that id");

	// The shadowed value cannot steal the selection silently: pressing it writes nothing and says why.
	await press(valueRow(rows, HOST_CARD_STYLE_SETTING, "beta cute"));
	assert.equal(getCardStyleSelection(), "cute", "the stored selection is unchanged");
	assert.deepEqual(settingLines(rows, HOST_CARD_STYLE_SETTING), [
		"Card style ○ neon ○ float ● acme cute ○ beta cute",
	], "the bullet did not move to a row the selection cannot address");
	assert.match(noticeText(), /"beta"/u, "the report names the owner whose value cannot be selected");
	assert.match(noticeText(), /"acme"/u, "and the owner who holds that id on the line");
});

test("two owners, one label: the second is refused and reported, never printed twice", () => {
	const rows = rowsWithHostLine();
	installCardStyleRows();
	style("acme", "acme.chrome", { label: "chrome" });
	style("beta", "beta.chrome", { label: "chrome" });

	extendCardStyleLine(rows);

	const refused = reportOf("beta").refused;
	assert.equal(refused.length, 1, "the duplicate label is refused");
	assert.equal(refused[0]?.code, "duplicate-value");
	assert.match(refused[0]?.detail ?? "", /"acme"/u, "the refusal names the owner that holds it");
	assert.deepEqual(settingLines(rows, HOST_CARD_STYLE_SETTING), [
		"Card style ○ neon ● float ○ chrome",
	], "one value on the line, never two that read the same");
	assert.equal(reportOf("acme").refused.length, 0, "the keeper never had to defend its own name");
});

// ---------------------------------------------------------------------------------------------
// Fallback: one separate line, reported
// ---------------------------------------------------------------------------------------------

test("without a host line the shell API contributes its own line: native plus every style", () => {
	const rows = rowsWithoutHostLine();
	installCardStyleRows();
	style("loon", "loon.cute", { label: "cute" });

	assert.equal(extendCardStyleLine(rows), "separate");
	assert.equal(cardStyleRowMode(), "separate");

	const provider = snapshotProviders().find((entry) => entry.id === CARD_STYLE_ROWS_PROVIDER_ID);
	assert.ok(provider !== undefined, "the fallback line is a provider on the host's Cards page");
	assert.deepEqual(provider.page, { host: "Cards" });
	const built = provider.rows({ theme: "dark", configHome }) as readonly Row[];
	assert.deepEqual(
		built.map((row) => `${row.choice?.current() === true ? "●" : "○"} ${row.choice?.value ?? ""}`.trim()),
		["● native", "○ cute"],
		"`native` first and current, then the registered styles",
	);
	assert.deepEqual(settingLines(rows, HOST_CARD_STYLE_SETTING), [], "the host's line does not exist here");
	assert.deepEqual(settingLines(rows, CARD_STYLE_FALLBACK_SETTING), []);
});

test("the fallback setting and label never collide with the host's own Card style", () => {
	installCardStyleRows();
	style("loon", "loon.cute", { label: "cute" });
	const provider = snapshotProviders().find((entry) => entry.id === CARD_STYLE_ROWS_PROVIDER_ID);
	const built = provider?.rows({ theme: "dark", configHome }) as readonly Row[];

	assert.notEqual(CARD_STYLE_FALLBACK_SETTING, HOST_CARD_STYLE_SETTING, "a second row on one setting would not join its line");
	assert.notEqual(CARD_STYLE_ROW_LABEL, HOST_CARD_STYLE_SETTING);
	const labels = built.map((row) => (typeof row.label === "function" ? row.label() : row.label));
	assert.deepEqual(labels, [CARD_STYLE_ROW_LABEL, "cute"], "the line's name, then the style's own");
	assert.deepEqual(
		built.map((row) => row.choice?.setting),
		[CARD_STYLE_FALLBACK_SETTING, CARD_STYLE_FALLBACK_SETTING],
		"one setting, so the host draws ONE line",
	);
});

test("in fallback mode native is the default and pressing it persists native", async () => {
	installCardStyleRows();
	style("loon", "loon.cute", { label: "cute" });
	const provider = snapshotProviders().find((entry) => entry.id === CARD_STYLE_ROWS_PROVIDER_ID);
	const built = provider?.rows({ theme: "dark", configHome }) as readonly Row[];
	const rowOf = (value: string): Row | undefined => built.find((row) => row.choice?.value === value);

	await rowOf("cute")?.action?.();
	assert.equal(getCardStyleSelection(), "loon.cute");
	await rowOf(CARD_STYLE_NATIVE)?.action?.();
	assert.equal(getCardStyleSelection(), CARD_STYLE_NATIVE);
	assert.equal(rowOf(CARD_STYLE_NATIVE)?.choice?.current(), true, "the way back is the shell API's own `native`");
});

test("an array that cannot be spliced degrades to the fallback instead of throwing", () => {
	style("loon", "loon.cute", { label: "cute" });
	installCardStyleRows();
	const rows = Object.freeze(rowsWithHostLine()) as HostCustomizeRow[];

	assert.equal(extendCardStyleLine(rows), "separate", "the outcome says which line the user got");
	assert.deepEqual(
		rows.filter((row) => row.choice?.setting === HOST_CARD_STYLE_SETTING).map((row) => row.choice?.value),
		["neon", "float"],
		"and the host's own rows were left exactly where they were",
	);
	assert.equal(getCardStyleSelection(), CARD_STYLE_NATIVE);
});

test("the fallback provider is registered only while the separate line is what the user sees", () => {
	installCardStyleRows();
	assert.deepEqual(providerIds(), [CARD_STYLE_ROWS_PROVIDER_ID], "wired, before any build");

	extendCardStyleLine(rowsWithHostLine());
	assert.deepEqual(providerIds(), [], "the host line won: our separate line is gone");

	extendCardStyleLine(rowsWithoutHostLine());
	assert.deepEqual(providerIds(), [CARD_STYLE_ROWS_PROVIDER_ID], "and comes back with it");
});

// ---------------------------------------------------------------------------------------------
// The rule: the package never paints a second line under the host's own setting name
// ---------------------------------------------------------------------------------------------

test("the package's own switch is withdrawn in the build that finds the host's own line", () => {
	installCardStyleRows();
	installCardStyleSwitchRows();
	style("loon", "loon.cute", { label: "cute" });
	assert.deepEqual(
		providerIds().sort(),
		[CARD_STYLE_ROWS_PROVIDER_ID, CARD_STYLE_SWITCH_ROWS_PROVIDER_ID].sort(),
		"both are wired while no build has looked at a host menu",
	);

	extendCardStyleLine(rowsWithHostLine());

	assert.deepEqual(
		providerIds(),
		[],
		"the host's own line carries the choice and the values, so neither package line is contributed",
	);
	// The host paints no line in a narrower session: the switch is the only way to reach neon/float.
	extendCardStyleLine(rowsWithoutHostLine());
	assert.deepEqual(
		providerIds().sort(),
		[CARD_STYLE_ROWS_PROVIDER_ID, CARD_STYLE_SWITCH_ROWS_PROVIDER_ID].sort(),
		"and it comes back when the host has no line of its own",
	);
});

test("a host line that cannot be spliced still keeps the switch off, and the fallback on", () => {
	// The host PAINTS its own `Card style` line (it is there, the array just refuses the edit), so a switch
	// line would be the second line under that same setting name this package never paints. The registered
	// style still reaches the user, on the bridge's own `API card style` line.
	installCardStyleRows();
	installCardStyleSwitchRows();
	style("loon", "loon.cute", { label: "cute" });

	assert.equal(extendCardStyleLine(Object.freeze(rowsWithHostLine()) as HostCustomizeRow[]), "separate");

	assert.deepEqual(providerIds(), [CARD_STYLE_ROWS_PROVIDER_ID], "the fallback line, and no second Card style line");
});

// ---------------------------------------------------------------------------------------------
// The package's own switch: float/neon, with the host coupling INJECTED, never required
// ---------------------------------------------------------------------------------------------

test("without a host the switch is editable between float and neon, and float is the default", () => {
	const rows = cardStyleSwitchRows();

	assert.deepEqual(
		rows.map((row) => `${row.choice?.current() === true ? "●" : "○"} ${row.choice?.value ?? ""}`.trim()),
		["○ neon", "● float"],
		"one line, the host's own order, and the float default marked current",
	);
	for (const row of rows) {
		assert.equal(typeof row.preview, "function", "every offered value carries its depiction");
		assert.equal(row.choice?.applyOnMove, false, "Enter applies; walking the values does not");
		assert.equal(row.choice?.setting, CARD_STYLE_SWITCH_SETTING);
	}
	assert.equal(rows.some((row) => row.choice === undefined), false, "no host: nothing to mirror");
});

test("a pick with no host writer installed reports one sentence and applies nothing", async () => {
	const rows = cardStyleSwitchRows();
	await rows.find((row) => row.choice?.value === "neon")?.action?.();

	assert.equal(noticeText().split("\n").filter((line) => line !== "").length, 1, "one plain sentence");
	assert.match(noticeText(), /was not changed/u, "it says the choice did not land");
	assert.match(noticeText(), /no host writer/u, "and names what is missing");
	assert.equal(rows.find((row) => row.choice?.value === "neon")?.choice?.current(), false, "nothing applied");
});

test("an injected preference persists the pick and the next read names it current", async () => {
	const written: string[] = [];
	let applied = "float";
	const preference: CardStylePreference = {
		resolveCardStyle: () => ({ style: applied, source: "global_file" }),
		writeCardStyle: (value) => {
			written.push(value);
			applied = value;
			return "card-style.json";
		},
	};
	installCardStylePreference(preference);
	const rows = cardStyleSwitchRows();

	await rows.find((row) => row.choice?.value === "neon")?.action?.();

	assert.deepEqual(written, ["neon"], "the host's own writer ran, with the value the user picked");
	assert.deepEqual(snapshotNotices().entries, [], "a landed write needs no notice");
	assert.deepEqual(
		rows.map((row) => `${row.choice?.current() === true ? "●" : "○"} ${row.choice?.value ?? ""}`.trim()),
		["● neon", "○ float"],
		"the next read answers from the document, with no refresh of its own",
	);
});

test("with a host the switch mirrors the host's style, read-only, and names where it changes", async () => {
	holder()[HOST_CARD_STYLE_SLOT] = "neon";
	const rows = cardStyleSwitchRows();

	assert.deepEqual(rows.filter((row) => row.choice !== undefined), [], "no editable line while the host owns the choice");
	assert.equal(rows.length, 1, "the mirror row is drawn instead");
	const mirror = rows[0];
	assert.ok(mirror !== undefined);
	assert.equal(labelText(mirror), "Card style neon", "it shows the host's current style");
	const preview = mirror.preview();
	assert.equal(preview.title, "Card style neon");
	assert.match(preview.sample, /changed in the host's Customize/u, "the note names the host's Customize");
	assert.match(CARD_STYLE_HOST_NOTE, /changed in the host's Customize/u);

	await mirror.action?.();
	assert.equal(noticeText().split("\n").filter((line) => line !== "").length, 1, "one plain sentence, not a stream");
	assert.match(noticeText(), /Customize/u);

	// The label reads the host live, so a style the host switches is named on the next render.
	holder()[HOST_CARD_STYLE_SLOT] = "float";
	assert.equal(labelText(rows[0] ?? { label: "" }), "Card style float");
});

test("a refused write reports the host's own reason and keeps showing the style that applies", async () => {
	installCardStylePreference({
		resolveCardStyle: () => ({ style: "float", source: "global_file" }),
		writeCardStyle: () => {
			throw new Error("Cannot update malformed or unreadable card style preference: /tmp/card-style.json");
		},
	});
	const rows = cardStyleSwitchRows();

	await rows.find((row) => row.choice?.value === "neon")?.action?.();

	assert.match(noticeText(), /was not changed/u);
	assert.match(noticeText(), /malformed or unreadable/u, "the host's own sentence is carried, not paraphrased");
	assert.deepEqual(
		rows.map((row) => `${row.choice?.current() === true ? "●" : "○"} ${row.choice?.value ?? ""}`.trim()),
		["○ neon", "● float"],
		"the line shows the style that actually applies, which is unchanged",
	);
});

test("installing the switch twice leaves one line", () => {
	installCardStyleSwitchRows();
	installCardStyleSwitchRows();

	assert.deepEqual(providerIds(), [CARD_STYLE_SWITCH_ROWS_PROVIDER_ID], "one provider, replaced in place");
	const provider = snapshotProviders().find((entry) => entry.id === CARD_STYLE_SWITCH_ROWS_PROVIDER_ID);
	const built = provider?.rows({ theme: "dark", configHome }) as readonly Row[];
	assert.equal(built.length, HOST_CARD_STYLE_VALUES.length, "one row per value, not one per install");
});

test("the switch's line and the fallback line are two different selections", () => {
	installCardStyleRows();
	installCardStyleSwitchRows();
	style("loon", "loon.cute", { label: "cute" });

	assert.notEqual(CARD_STYLE_SWITCH_ROWS_PROVIDER_ID, CARD_STYLE_ROWS_PROVIDER_ID, "each line keeps its own provider");
	assert.notEqual(CARD_STYLE_SWITCH_SETTING, CARD_STYLE_FALLBACK_SETTING, "and its own setting");
	assert.deepEqual(providerIds().sort(), [CARD_STYLE_ROWS_PROVIDER_ID, CARD_STYLE_SWITCH_ROWS_PROVIDER_ID].sort());
});
