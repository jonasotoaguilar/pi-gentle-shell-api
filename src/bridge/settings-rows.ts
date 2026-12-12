// The rows a host's own settings panel would draw: every page's rows, built on demand.
//
// The original shipped this as the row function of odd-worktree's `/odd-settings` panel. The panel
// itself is the consumer's, not this package's, so what is ported is the part the package owns: the
// fan-out over the pages the registry declares, read at CALL time so a page registered after the
// first build is in the next one.
//
// The package's own `Card style` switch rows are NOT here yet: they belong to `./card-style-rows.ts`
// (T21), which owns the style document and its wiring, and they are appended here when that unit
// lands. A host that owns a settings panel calls this; the package does not ship the panel itself.

import { resolvePages } from "../contract/pages.ts";
import { buildRows } from "../contract/rows.ts";
import type { BuiltRow, RowContext } from "../contract/types.ts";
import { snapshotProviders } from "./bus.ts";

/**
 * Every row the panel shows, in page order: each declared page's build, then the host pages a provider
 * joins, in code-unit order so the panel cannot depend on load order. `theme` and `configHome` are
 * handed to the providers exactly as the host hands them.
 */
export function settingsPanelRows(ctx: RowContext): readonly BuiltRow[] {
	const rows: BuiltRow[] = [];
	for (const page of resolvePages()) {
		rows.push(...buildRows({ owner: page.owner, id: page.id }, ctx).rows);
	}
	for (const host of hostPages()) {
		rows.push(...buildRows({ host }, ctx).rows);
	}
	return rows;
}

/** The host page names providers join, deduplicated and sorted by code unit. */
function hostPages(): readonly string[] {
	const names = new Set<string>();
	for (const provider of snapshotProviders()) {
		const page = provider.page;
		if ("host" in page) names.add(page.host);
	}
	return [...names].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}
