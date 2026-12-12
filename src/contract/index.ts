// The v2 contract entry: the shell api a plugin inlines and declares itself with.
//
// Leaf on purpose: no filesystem, no Pi API, no host internals, so a plugin
// bundle carries only what it calls. The registry lives on the versioned
// `Symbol.for` slot (`SHELL_API`), never on module scope, because a bundle may
// evaluate this source twice.

export { CONTRACT_VERSION, SHELL_API, entriesOf, setEntry } from "./registry.ts";
export { checkOwner, assertOwner } from "./owner.ts";
export { claimName, disambiguate, displayName, nameConflictsOf, registerNamed, release, resolveNames } from "./names.ts";
export { createShellApi, reportOf } from "./shell.ts";
export { REPAINT_HANDLER, repaint, setRepaintHandler } from "./repaint.ts";
export { definePage, resolvePages } from "./pages.ts";
export { buildRows, registerRows } from "./rows.ts";
export { registerToolDesigns, toolDesignLines } from "./tool-designs.ts";
export { messageDesignLines, registerMessageDesigns } from "./message-designs.ts";
export { RESERVED_CARD_STYLES, cardStylePreview, cardStyleValues, frameCard, registerCardStyle } from "./card-styles.ts";
export { applyTransforms, registerTransform } from "./transforms.ts";
export {
	SELECTION_STORE,
	resolveCardStyleSelection,
	resolveMessageDesignFollow,
	resolveMessageDesignSelection,
	resolveToolDesignSelection,
	selectionProblems,
	setSelectionStore,
} from "./selections.ts";
export {
	RAIL_PARTS,
	SECTION_TONES,
	registerSection,
	renderSections,
	sectionIssuesOf,
	setSectionVisibilityOverride,
} from "./sections.ts";
export type * from "./types.ts";
export type * from "./host.ts";
