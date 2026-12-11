import assert from "node:assert/strict";
import test from "node:test";
import { CONTRACT_VERSION, CONTRIBUTIONS, contributionSlot } from "../src/reader.ts";
import type { Contribution, PluginRow, PluginRowPreview, PluginSidebarSection } from "../src/reader.ts";
import { forwardToShellApi } from "../src/forward.ts";
import type { ForwardResult, ShellSeams } from "../src/forward.ts";

const noop = (): void => {};

function reset(): void {
	delete (globalThis as unknown as { [key: symbol]: unknown })[CONTRIBUTIONS];
}

function row(overrides: Partial<PluginRow> = {}): PluginRow {
	return { category: "Acme", label: "Hello", action: noop, ...overrides };
}

function contribution(overrides: Partial<Contribution> = {}): Contribution {
	const owner = overrides.owner ?? "acme";
	return {
		id: `${owner}.hello`,
		owner,
		contract: CONTRACT_VERSION,
		rows: [row()],
		...overrides,
	};
}

function section(key = "acme"): PluginSidebarSection {
	return { key, bottom: false, rail: { render: () => ["rail"] } };
}

/** A deliberately malformed payload, as a foreign package could store it. */
function raw(value: Record<string, unknown>): Contribution {
	return value as unknown as Contribution;
}

test("rows and a sidebar section reach the seams in declared order with their ids", () => {
	reset();
	const slot = contributionSlot();
	slot.set("beta.rows", contribution({ id: "beta.rows", owner: "beta", rows: [row({ category: "Beta" })] }));
	slot.set("alpha.rows", contribution({ id: "alpha.rows", owner: "alpha", rows: [row({ category: "Alpha" })] }));
	slot.set("alpha.sidebar", contribution({ id: "alpha.sidebar", owner: "alpha", rows: undefined, sidebar: section("alpha") }));

	const calls: string[] = [];
	const rowsSeen: Array<[string, string]> = [];
	const sectionsSeen: Array<[string, string]> = [];
	const result = forwardToShellApi(
		{
			addRows(id, rows) {
				calls.push(`rows:${id}`);
				rowsSeen.push([id, rows[0]!.category]);
			},
			addSidebarSection(id, forwarded) {
				calls.push(`sidebar:${id}`);
				sectionsSeen.push([id, forwarded.key]);
			},
		},
		{ order: ["alpha", "beta"] },
	);

	assert.deepEqual(calls, ["rows:alpha.rows", "sidebar:alpha.sidebar", "rows:beta.rows"]);
	assert.deepEqual(rowsSeen, [["alpha.rows", "Alpha"], ["beta.rows", "Beta"]]);
	assert.deepEqual(sectionsSeen, [["alpha.sidebar", "alpha"]]);
	assert.deepEqual(result.forwarded, ["alpha.rows", "alpha.sidebar", "beta.rows"]);
	assert.deepEqual(result.unsupported, []);
});

test("a repeated id is refused by the box and forwarded once, with the value the box kept", () => {
	reset();
	const slot = contributionSlot();
	const first = contribution({ id: "acme.rows", rows: [row({ category: "First" })] });
	slot.set("acme.rows", first);
	slot.set("acme.rows", contribution({ id: "acme.rows", rows: [row({ category: "Second" })] }));

	const categories: string[] = [];
	const result = forwardToShellApi({
		addRows(_id, rows) {
			categories.push(rows[0]!.category);
		},
	});
	assert.deepEqual(categories, ["First"], "only the first value reaches the seam");
	assert.deepEqual(result.forwarded, ["acme.rows"]);
	assert.deepEqual(result.unsupported, []);
});

test("an incompatible contract version or a malformed contribution is not forwarded", () => {
	reset();
	const slot = contributionSlot();
	slot.set("acme.v2", contribution({ id: "acme.v2", contract: 2 }));
	slot.set("acme.broken", raw({ id: "acme.broken", owner: "acme", contract: CONTRACT_VERSION, rows: [{ category: "Acme", action: noop }] }));
	slot.set("acme.not-an-object", raw({ id: "acme.not-an-object", owner: "acme", contract: CONTRACT_VERSION, palette: "acme" }));

	const calls: string[] = [];
	const result = forwardToShellApi({
		addRows(id) {
			calls.push(id);
		},
		addSidebarSection(id) {
			calls.push(id);
		},
	});
	assert.deepEqual(calls, []);
	assert.deepEqual(result.forwarded, []);
	assert.deepEqual(result.unsupported, []);
});

test("a payload no seam can take is reported unsupported and nothing throws", () => {
	reset();
	const slot = contributionSlot();
	slot.set("acme.rows", contribution({ id: "acme.rows" }));
	slot.set("acme.sidebar", contribution({ id: "acme.sidebar", rows: undefined, sidebar: section() }));
	slot.set("acme.palette", contribution({ id: "acme.palette", rows: undefined, palette: { command: "acme:go" } }));
	slot.set("acme.header", contribution({ id: "acme.header", rows: undefined, header: { rows: ["acme"] } }));

	let result: ForwardResult | undefined;
	assert.doesNotThrow(() => {
		result = forwardToShellApi({});
	});
	assert.deepEqual(result!.forwarded, []);
	assert.deepEqual(result!.unsupported, [
		{ id: "acme.rows", kind: "rows" },
		{ id: "acme.sidebar", kind: "sidebar" },
		{ id: "acme.palette", kind: "palette" },
		{ id: "acme.header", kind: "header" },
	]);

	const full = forwardToShellApi({ addRows: noop, addSidebarSection: noop });
	assert.deepEqual(full.forwarded, ["acme.rows", "acme.sidebar"]);
	assert.deepEqual(full.unsupported, [
		{ id: "acme.palette", kind: "palette" },
		{ id: "acme.header", kind: "header" },
	], "palette and header have no seam yet, even on a complete seam object");
});

test("a seam method that throws does not break the call and that id is not forwarded", () => {
	reset();
	const slot = contributionSlot();
	slot.set("acme.boom", contribution({ id: "acme.boom", rows: [row({ category: "Boom" })] }));
	slot.set("acme.ok", contribution({ id: "acme.ok", rows: [row({ category: "Ok" })] }));

	const tried: string[] = [];
	const result = forwardToShellApi({
		addRows(id, rows) {
			tried.push(id);
			if (rows[0]!.category === "Boom") throw new Error("seam boom");
		},
	});
	assert.deepEqual(tried, ["acme.boom", "acme.ok"], "the later id is still tried");
	assert.deepEqual(result.forwarded, ["acme.ok"]);
	assert.deepEqual(result.unsupported, []);
});

test("a throwing label, preview, visible, choice.current or action degrades and never throws", () => {
	reset();
	const stored = contribution({
		id: "acme.guarded",
		rows: [
			row({
				label: (): string => {
					throw new Error("label");
				},
				preview: (): PluginRowPreview => {
					throw new Error("preview");
				},
				visible: (): boolean => {
					throw new Error("visible");
				},
				choice: {
					setting: "Switch",
					value: "on",
					current: (): boolean => {
						throw new Error("current");
					},
				},
				action: (): void => {
					throw new Error("action");
				},
			}),
		],
		sidebar: {
			key: "acme",
			bottom: false,
			rail: {
				render: (): readonly string[] => {
					throw new Error("render");
				},
				digest: (): string => {
					throw new Error("digest");
				},
				invalidate: (): void => {
					throw new Error("invalidate");
				},
			},
		},
	});
	contributionSlot().set(stored.id, stored);

	let forwardedRows: readonly PluginRow[] | undefined;
	let forwardedSection: PluginSidebarSection | undefined;
	const result = forwardToShellApi({
		addRows(_id, rows) {
			forwardedRows = rows;
		},
		addSidebarSection(_id, forwarded) {
			forwardedSection = forwarded;
		},
	});

	const guarded = forwardedRows![0]!;
	assert.notEqual(guarded, stored.rows![0], "the stored row is never handed to the seam");
	assert.equal(typeof guarded.label, "function");
	assert.equal((guarded.label as () => string)(), "", "a throwing label degrades to an empty string");
	assert.deepEqual(guarded.preview!(), { title: "", sample: "" });
	assert.equal(guarded.visible!(), false);
	assert.equal(guarded.choice!.current(), false);
	assert.doesNotThrow(() => guarded.action());
	assert.equal(guarded.action(), undefined);

	const rail = forwardedSection!.rail;
	assert.deepEqual(rail.render(10), []);
	assert.equal(rail.digest!(), "");
	assert.doesNotThrow(() => rail.invalidate!());
	assert.deepEqual(result.forwarded, ["acme.guarded"]);
});

test("an async action stays awaited: a rejection degrades and a resolution still resolves", async () => {
	reset();
	let resolved = false;
	const stored = contribution({
		id: "acme.async",
		rows: [
			row({
				action: async (): Promise<void> => {
					throw new Error("rejected");
				},
			}),
			row({
				action: async (): Promise<void> => {
					resolved = true;
				},
			}),
		],
	});
	contributionSlot().set(stored.id, stored);

	let forwardedRows: readonly PluginRow[] | undefined;
	forwardToShellApi({
		addRows(_id, rows) {
			forwardedRows = rows;
		},
	});
	assert.equal(await forwardedRows![0]!.action(), undefined);
	await forwardedRows![1]!.action();
	assert.equal(resolved, true);
});

test("dispose() calls every disposer once, swallows a throwing one, and is idempotent", () => {
	reset();
	const slot = contributionSlot();
	slot.set("acme.rows", contribution({ id: "acme.rows" }));
	slot.set("acme.sidebar", contribution({ id: "acme.sidebar", rows: undefined, sidebar: section() }));

	const counts = { rows: 0, sidebar: 0 };
	const result = forwardToShellApi({
		addRows: () => () => {
			counts.rows += 1;
		},
		addSidebarSection: () => () => {
			counts.sidebar += 1;
			throw new Error("broken disposer");
		},
	});
	assert.doesNotThrow(() => result.dispose());
	assert.deepEqual(counts, { rows: 1, sidebar: 1 });
	assert.doesNotThrow(() => result.dispose());
	assert.deepEqual(counts, { rows: 1, sidebar: 1 }, "a second dispose() is a no-op");
});

test("forwarding never writes the box and never mutates stored entries", () => {
	reset();
	const slot = contributionSlot();
	const rowsStored = contribution({ id: "acme.rows" });
	const sidebarStored = contribution({ id: "acme.sidebar", rows: undefined, sidebar: section() });
	slot.set(rowsStored.id, rowsStored);
	slot.set(sidebarStored.id, sidebarStored);
	const before = [...slot.entries()];

	forwardToShellApi({ addRows: noop, addSidebarSection: noop });

	assert.equal(contributionSlot(), slot, "the box is neither replaced nor re-created");
	assert.deepEqual([...slot.entries()], before, "the box holds the same entries, by identity and content");
	assert.equal(slot.size, 2);
	assert.equal(rowsStored.rows?.length, 1);
	assert.equal(typeof rowsStored.rows?.[0]?.action, "function");
	assert.equal(sidebarStored.sidebar?.key, "acme");
});

test("the forwarder only reads and calls the two additive seam methods", () => {
	reset();
	const slot = contributionSlot();
	slot.set("acme.rows", contribution({ id: "acme.rows" }));
	slot.set("acme.everything", contribution({ id: "acme.everything", rows: [row()], sidebar: section() }));

	const touched: PropertyKey[] = [];
	const calls: string[] = [];
	const proxy = new Proxy({} as ShellSeams, {
		get(target, property, receiver) {
			touched.push(property);
			if (property === "addRows") {
				return (id: string) => {
					calls.push(`rows:${id}`);
				};
			}
			if (property === "addSidebarSection") {
				return (id: string) => {
					calls.push(`sidebar:${id}`);
				};
			}
			return Reflect.get(target, property, receiver);
		},
		has(target, property) {
			touched.push(property);
			return Reflect.has(target, property);
		},
		set(target, property, value, receiver) {
			touched.push(property);
			return Reflect.set(target, property, value, receiver);
		},
	});

	forwardToShellApi(proxy);

	assert.deepEqual(calls, ["rows:acme.rows", "rows:acme.everything", "sidebar:acme.everything"]);
	const names = touched.filter((key): key is string => typeof key === "string");
	assert.deepEqual([...new Set(names)].sort(), ["addRows", "addSidebarSection"]);
	assert.deepEqual(touched.filter((key) => typeof key === "symbol"), [], "no symbol property was read");
});
