// A fake host for the bridge's Attachment backends: the host menu as Gentle Shell really builds it.
//
// Ported from `odd-worktree/tests/shell-api/fake-host.ts` (12e9b9a), keeping its shape so a ported
// test reads the same. Which units it serves:
// - T16 (`capture`): the menu is built by a single `rows.map(...)` inside the factory, and the adapter
//   hides the rows — the two facts the capture probe depends on;
// - T17-T24 (`hook`, `sidebar`, the rail rendering, the rows-bus host half and the card/tool/message
//   design row suites): they attach to the same session surfaces and observe the same menu, so they
//   reuse this model instead of growing a second one.
//
// The key driver is modelled too (`focus`, `arrow`, `enter`): the view lands a line on its current
// value, steps the cursor inside it, and runs `rows[next].action()` only while
// `choice.applyOnMove !== false` (`lib/visual-customize-view.ts:409-417,552-566,575-577`). The
// original's apply-on-move test built that driver in its own file; five host surfaces now share the
// fact, so it lives here once.
//
// Host coupling, re-verified against the Gentle Shell checkout:
// - `extensions/gentle-shell.ts:3775` hands the factory to `ctx.ui.custom(factory, options)`;
// - `extensions/gentle-shell.ts:3781` constructs the view from the `rows` array it closed over;
// - `lib/visual-customize-view.ts:387` derives its page list with ONE synchronous
//   `options.rows.map(row => row.category ?? "Settings")` inside the factory — the only reachable
//   moment;
// - `lib/visual-customize-view.ts:391-393` filters `options.rows` live per page;
// - `extensions/gentle-shell.ts:3786-3793` returns a plain adapter (`render`, `handleInput`,
//   `handleMouse`, `focus`, `invalidate`, `dispose`) that carries no rows.
//
// The adapter renders from the live array, so a test asserts what the user would see after an
// injection, not just what the backend captured.

import type { HostCustomizeRow, HostInlineHelpers } from "../../src/bridge/host-types.ts";
import type { RowLabel } from "../../src/contract/types.ts";

export type CustomFactory = (ui: unknown, theme: unknown, ...rest: unknown[]) => unknown;

/** The `custom` surface Pi hands extensions; own property or inherited, depending on the shape. */
export interface FakeUiTarget {
	custom?: (factory: CustomFactory, ...rest: unknown[]) => unknown;
}

export interface FakeAdapter {
	render: () => string[];
	handleInput: (data: string) => unknown;
	invalidate: () => void;
	dispose: () => void;
}

export type FakeRow = HostCustomizeRow;

export interface FakeHostOptions {
	/** The host's own menu rows. Must hold at least the capture threshold's worth of rows. */
	rows?: FakeRow[];
	/** `own` puts `custom` on the instance; `prototype` leaves the instance inheriting it. */
	customShape?: "own" | "prototype";
	/** `promise` makes the factory return a promise, as the real chain allows. */
	factoryResult?: "adapter" | "promise";
	/** Throw inside the factory after the page map ran. */
	throwInsideFactory?: boolean;
	/** Map only a non-row array inside the factory, never the rows array. */
	mapOnlyNonRows?: boolean;
	/** Theme handed to the factory as its second argument. */
	theme?: unknown;
	/** Extra factory arguments after the theme (the host passes keybindings and `close`). */
	extraFactoryArgs?: unknown[];
}

export interface FakeHost {
	readonly ui: FakeUiTarget;
	/** The factory itself, so a nesting test can re-enter a wrapped `custom` call. */
	readonly factory: CustomFactory;
	/**
	 * Call the `custom` the host currently has, with a factory of the test's own: what Pi does, from a
	 * test that needs its own factory (the nesting case). Throws when the surface lost its `custom`,
	 * which is itself the defect such a test is looking for.
	 */
	runCustom(factory: CustomFactory): unknown;
	/** What Pi does: `ui.custom(factory, options)`. */
	buildMenu(): unknown;
	/** The live array the adapter renders from (rows the host built plus anything injected). */
	liveRows(): FakeRow[];
	/** Pages the host derived from that array in the factory's single `rows.map(...)`. */
	categories(): string[];
	/** Labels the user would see right now. */
	rendered(): string[];
	invalidateCount(): number;
	disposeCount(): number;
	factoryCallCount(): number;
	/** Enter on the first visible row whose rendered label matches, including the view's repaint. */
	press(label: string): Promise<void>;
	/** Enter on the first visible row matching, so a test can target a choice value, not a label. */
	pressRow(match: (row: FakeRow) => boolean): Promise<void>;
	/**
	 * The `●`/`○` lines the real renderer draws: consecutive rows sharing `choice.setting` become one
	 * line (`lib/visual-customize-view.ts:583-595`), so this reads `current()` at render time.
	 */
	toggleLines(): string[];
	/**
	 * Focus one setting line, landing on the value that is current (`:409-417`). The cursor is what
	 * `arrow` moves and `enter` applies, exactly as the host's key driver does.
	 */
	focus(setting: string): void;
	/**
	 * ←/→ inside the focused line: move the cursor, then run the row's action ONLY if the row allows
	 * it (`:552-566`). A value with `choice.applyOnMove !== false` applies on the move; `false` defers
	 * to Enter.
	 */
	arrow(direction: -1 | 1): Promise<void>;
	/** Enter on the focused value: always runs its action (`:575-577`). */
	enter(): Promise<void>;
	/** The row the cursor sits on; throws when no line was focused. */
	focused(): FakeRow;
	/** How many row actions the host has run so far (moves and Enter included). */
	actions(): number;
}

const inlineHelpers: HostInlineHelpers = {
	input: async () => undefined,
	confirm: async () => true,
	capture: async () => undefined,
};

const labelText = (label: RowLabel | undefined): string => {
	if (typeof label === "function") return label();
	return label ?? "";
};

const isVisible = (row: FakeRow): boolean => {
	if (row.visible === undefined) return true;
	try {
		return row.visible();
	} catch {
		return false; // the renderer fails closed
	}
};

/**
 * Four rows: one more than the capture threshold, spread over three pages. Each carries the preview
 * the host's renderer requires; these rows are the host's own, so nothing here draws it.
 */
const hostRow = (category: string, label: string): FakeRow => ({
	category,
	label,
	preview: () => ({ title: label, sample: `the host's own ${category} row` }),
	action: () => {},
});

const defaultRows = (): FakeRow[] => [
	hostRow("Cards", "Card bash: builtin"),
	hostRow("Cards", "Card output: builtin"),
	hostRow("Banner", "Banner: builtin"),
	hostRow("Layout", "Layout: builtin"),
];

export function createFakeHost(options: FakeHostOptions = {}): FakeHost {
	const rows: FakeRow[] = options.rows ?? defaultRows();
	const theme = "theme" in options ? options.theme : { name: "fake-theme" };
	const extraFactoryArgs = options.extraFactoryArgs ?? [{ keybindings: "fake" }, () => {}];
	const customShape = options.customShape ?? "own";
	const factoryResult = options.factoryResult ?? "adapter";

	let invalidateCount = 0;
	let disposeCount = 0;
	let factoryCallCount = 0;
	let categories: string[] = [];
	let actionCount = 0;
	let focusState: { setting: string; index: number } | undefined;

	const visibleRows = (): FakeRow[] => rows.filter(isVisible);
	const render = (): string[] => visibleRows().map((row) => labelText(row.label));

	const runAction = async (row: FakeRow): Promise<void> => {
		actionCount += 1;
		await row.action?.(inlineHelpers);
		invalidateCount += 1; // the real view repaints after any action (`visual-customize-view.ts:579`)
	};

	/** The cursor's range inside one setting line, as the view derives it (`:552-566`). */
	const settingRange = (name: string): { first: number; count: number } => {
		const live = visibleRows();
		const first = live.findIndex((row) => row.choice?.setting === name);
		if (first < 0) throw new Error(`fake host: no setting line ${JSON.stringify(name)}`);
		let count = 1;
		while (first + count < live.length && live[first + count]?.choice?.setting === name) count += 1;
		return { first, count };
	};

	const focus = (setting: string): void => {
		const { first, count } = settingRange(setting);
		const live = visibleRows();
		let index = first;
		for (let candidate = first; candidate < first + count; candidate += 1) {
			try {
				if (live[candidate]?.choice?.current() === true) {
					index = candidate;
					break;
				}
			} catch {
				// An unreadable value lands on the first choice, exactly as the host does.
			}
		}
		focusState = { setting, index };
	};

	const arrow = async (direction: -1 | 1): Promise<void> => {
		if (focusState === undefined) throw new Error("fake host: focus a setting line first");
		const { first, count } = settingRange(focusState.setting);
		const next = focusState.index + direction;
		// Stepping out of the value range does nothing: the host leaves the cursor where it is.
		if (next < first || next >= first + count) return;
		focusState = { setting: focusState.setting, index: next };
		const row = visibleRows()[next];
		// THE rule under test (`visual-customize-view.ts:565`): an explicit `false` defers to Enter.
		if (row !== undefined && row.choice?.applyOnMove !== false) await runAction(row);
	};

	const focused = (): FakeRow => {
		if (focusState === undefined) throw new Error("fake host: focus a setting line first");
		const row = visibleRows()[focusState.index];
		if (row === undefined) throw new Error("fake host: the focused row is gone");
		return row;
	};

	const enter = async (): Promise<void> => {
		await runAction(focused());
	};

	const adapter = (): FakeAdapter => ({
		render,
		handleInput: (data: string) => (data === "enter" ? press(render()[0] ?? "") : undefined),
		invalidate: () => {
			invalidateCount += 1;
		},
		dispose: () => {
			disposeCount += 1;
		},
	});

	const pressRow = async (match: (row: FakeRow) => boolean): Promise<void> => {
		const row = rows.filter(isVisible).find(match);
		if (row === undefined) throw new Error("fake host: no visible row matched the predicate");
		await runAction(row);
	};

	const press = (label: string): Promise<void> => pressRow((candidate) => labelText(candidate.label) === label);

	const toggleLines = (): string[] => {
		const visible = rows.filter(isVisible);
		const lines: string[] = [];
		let index = 0;
		while (index < visible.length) {
			const current = visible[index];
			const setting = current?.choice?.setting;
			if (setting === undefined) {
				index += 1;
				continue;
			}
			let end = index;
			while (end + 1 < visible.length && visible[end + 1]?.choice?.setting === setting) end += 1;
			const marks = visible.slice(index, end + 1).map((row) => {
				const mark = row.choice?.current() === true ? "●" : "○";
				return `${mark} ${row.choice?.value ?? ""}`.trim();
			});
			lines.push(`${setting} ${marks.join(" ")}`);
			index = end + 1;
		}
		return lines;
	};

	const factory: CustomFactory = (_ui, _theme, ..._rest) => {
		factoryCallCount += 1;
		// The one reachable moment (`lib/visual-customize-view.ts:387`): the view derives its pages from
		// `options.rows` with a single synchronous `map` call inside the factory.
		if (options.mapOnlyNonRows === true) {
			[1, 2, 3].map((value) => value * 2); // a plain array of numbers: not a row array
		} else {
			categories = rows.map((row) => row.category ?? "Settings");
		}
		if (options.throwInsideFactory === true) throw new Error("factory exploded");

		const built = adapter();
		return factoryResult === "promise" ? Promise.resolve(built) : built;
	};

	const invoke = (factoryArg: CustomFactory): unknown => factoryArg(ui, theme, ...extraFactoryArgs);

	const ownShape: FakeUiTarget = {
		custom: (factoryArg: CustomFactory) => invoke(factoryArg),
	};
	const prototypeShape: FakeUiTarget = Object.create({
		custom(this: unknown, factoryArg: CustomFactory) {
			return invoke(factoryArg);
		},
	}) as FakeUiTarget;

	const ui: FakeUiTarget = customShape === "prototype" ? prototypeShape : ownShape;

	const runCustom = (factoryArg: CustomFactory): unknown => {
		const custom = ui.custom;
		if (typeof custom !== "function") throw new Error("fake host: ui.custom disappeared");
		return custom(factoryArg);
	};

	return {
		ui,
		factory,
		runCustom,
		buildMenu: () => runCustom(factory),
		liveRows: () => rows,
		categories: () => [...categories],
		rendered: render,
		invalidateCount: () => invalidateCount,
		disposeCount: () => disposeCount,
		factoryCallCount: () => factoryCallCount,
		press,
		pressRow,
		toggleLines,
		focus,
		arrow,
		enter,
		focused,
		actions: () => actionCount,
	};
}
