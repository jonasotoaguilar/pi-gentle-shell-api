// The automatic `Sections` toggle rows: the half of the sidebar feature a user actually clicks.
//
// Ported from `odd-worktree/lib/shell-api/sections-rows.ts` (12e9b9a) and adjusted to the v2 contract.
// A plugin that registers a section never writes a `setting`, a `value`, a `current()`, an `action()`
// or a `preview()`, and never names the `Sections` category: this module derives all of it from the
// section the contract renders. Registering the section is the whole integration.
//
// What the contract owns and this module does not repeat:
// - the list: `snapshotSections(ctx)` is the contract's `renderSections`, so the order, the resolved
//   `title`, the unique `rowLabel` and the visibility decision are read, never derived again;
// - identity: a section is `(owner, id)`, so both halves key the visibility store and the preview;
// - the page: a row provider names `page: { host: "Sections" }`; the host's page is not ours to declare.
//
// Two consecutive rows share one `choice.setting` — the line's name, which the host prints — with
// values `shown` and `hidden`, so the renderer draws one line: `music  ● shown  ○ hidden`. The setting
// is the row LABEL the contract resolved (an id there would put `section: acme.music` in front of the
// user). `current()` reads the persisted value live, `action()` writes it before asking for a frame,
// and `preview()` returns the host's ONE shared `Sections` list (`./sections-preview.ts`) instead of a
// picture of the card: every `Sections` row previews the same list.
//
// Rows are built per menu build from the live render, so a section registered later appears (and a
// disposed section's rows disappear) without re-registering this provider. Nothing is cached.
//
// Host coupling, re-verified against `/home/jona/dev/upstream/gentle-shell` (the oracle's citations
// had drifted): the `Sections` category is `extensions/gentle-shell.ts:3672`, the two-row
// `title`/`sample` preview shape this module extends is `:3679`, and the preview-first choice shape
// (`setting`, `value`, `current`, `applyOnMove: false`) is `:3349`. The shape did not change.

import type { Disposer, RenderedSection, Row, SectionContext } from "../contract/types.ts";
import { registerShellApiRows, snapshotSections } from "./bus.ts";
import { requestRepaint } from "./repaint.ts";
import { sharedSectionsPreview } from "./sections-preview.ts";
import { getSectionVisibility, isSectionVisible, setSectionVisible } from "./visibility.ts";

/** The internal provider's id; it is the shell API's own registration, never a plugin's. */
export const SECTION_ROWS_PROVIDER_ID = "shell-api.sections";

/** The host category the rows join; it already exists and the shell API cannot create one. */
export const SECTIONS_CATEGORY = "Sections";

export const SECTION_SHOWN = "shown";
export const SECTION_HIDDEN = "hidden";

/** One of a toggle's two values. */
export type SectionValue = typeof SECTION_SHOWN | typeof SECTION_HIDDEN;

/**
 * Marks a row this module created. `Sections` is the host's category and the shell API's own rows share
 * it, so the shared-preview patch (`./sections-preview.ts`) needs a way to tell the two apart: a
 * shell API row is skipped, because its preview is already the merged list.
 */
export const SECTION_TOGGLE_ROW: symbol = Symbol.for("gentle-pi.shell-api/v2/bridge/sections-rows.toggle");

/**
 * The context the label list is rendered with. Only `rowLabel` and `visible` are read, and both are
 * context-free, while a menu build has no rail width to hand a section body. A neutral context is the
 * honest one: it never makes a body depend on a made-up width, and the contract isolates a body that
 * throws instead of losing the row list.
 */
export const SECTION_LABEL_CONTEXT: SectionContext = Object.freeze({ theme: "", width: 0 });

function toggleRow(section: RenderedSection, label: string, value: SectionValue): Row {
	const shown = value === SECTION_SHOWN;
	// The descriptor's `visible` is the state the contract resolved (the stored flag through the
	// seam, else `defaultVisible`), so it is the fallback a missing stored flag keeps. The stored
	// value itself is read live below, never frozen at build time.
	const identity = { owner: section.owner, id: section.id, defaultVisible: section.visible };
	const current = (): boolean => isSectionVisible(getSectionVisibility(), identity) === shown;
	const row: Row = {
		label: () => label,
		choice: {
			setting: label,
			value,
			// Move the cursor, press Enter to apply: a Shell API row that applied on the move made the
			// user's focus land on a value they never confirmed (`lib/visual-customize-view.ts:565`).
			applyOnMove: false,
			current,
		},
		// The host's shared preview, with this row's own hypothetical applied.
		preview: () => sharedSectionsPreview(label, shown, { owner: section.owner, id: section.id }),
		// Persist FIRST and synchronously; the host's next frame re-reads `current()`, so the bullet
		// cannot land on a value that was never written. A press that would store the value already in
		// force changes nothing and asks for no frame.
		action: () => {
			if (current()) return;
			setSectionVisible(section.owner, section.id, shown);
			// ONE frame mechanism: the request behind `shell.repaint()`, so a section toggle and a
			// plugin's own repaint can never drift into two paths that paint different things.
			requestRepaint();
		},
	};
	Object.defineProperty(row, SECTION_TOGGLE_ROW, {
		value: true,
		enumerable: false,
		configurable: true,
	});
	return row;
}

/**
 * Register the shell API's own rows provider and return its disposer. Safe to call more than once: the
 * contract replaces a provider with the same `(owner, id)` in place, so one entry (and one `Sections`
 * line per section) always exists.
 */
export function installSectionRows(): Disposer {
	return registerShellApiRows({
		id: SECTION_ROWS_PROVIDER_ID,
		page: { host: SECTIONS_CATEGORY },
		rows: () => {
			const rows: Row[] = [];
			// Per build, from the live render: both values are emitted even while the section is
			// hidden, because that toggle is how a user brings it back.
			for (const section of snapshotSections(SECTION_LABEL_CONTEXT)) {
				rows.push(
					toggleRow(section, section.rowLabel, SECTION_SHOWN),
					toggleRow(section, section.rowLabel, SECTION_HIDDEN),
				);
			}
			return rows;
		},
	});
}
