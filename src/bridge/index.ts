// The `./bridge` entry: the host-side half of the package.
//
// What belongs here: the code that attaches the contract's registrations to Gentle Shell — presence,
// the diagnostics channel, the repaint host half, config resolution, section visibility, the row-name
// rules and the bus adapter the later units build on. Node builtins are allowed on this entry (it is
// host-side); the plugin-facing `./contract` entry stays a leaf.
//
// What does NOT belong here yet: the session entry (`extension.ts`/`arm.ts`) and the backends (capture,
// hook, sidebar, rail rendering, card style, tool/message designs). They import each other, so they are
// ported leaves-first in the later units; the entry comes last.
//
// Importing this module has NO side effect: `package.json` declares `sideEffects: false`, so an entry
// that registered or armed anything at module load would be dropped by a bundler that trusts it.
// Installing a seam (`installSectionVisibilityOverride`) is the session entry's job.

export {
	getConfigHome,
	getShellApiConfigHome,
	resolveConfigHome,
	resolveShellApiConfigHome,
} from "./config.ts";
export type { ConfigEnv, ResolveConfigHomeInput } from "./config.ts";

export {
	MAX_NOTICES,
	flushNotices,
	recordNotice,
	snapshotNotices,
} from "./notices.ts";
export type { NoticeEntry, NoticeLevel, NoticeSnapshot } from "./notices.ts";

export {
	GENTLE_SHELL_COMMAND,
	checkGentleShell,
	gentleShellPresence,
	getGentleShellPresence,
	hasGentleShell,
	missingGentleShellWarning,
	warnMissingGentleShell,
} from "./presence.ts";
export type {
	GentleShellAbsenceReason,
	GentleShellCheck,
	GentleShellPresence,
	GentleShellPresenceRecord,
} from "./presence.ts";

export {
	HOST_SIDEBAR_CACHE,
	PAINT_SURFACES,
	getRepaintDiagnostics,
	getRepaintHost,
	getSurfaceReach,
	recordSurfaceReach,
	requestRepaint,
	requestSurfaceRepaint,
	setRepaintHost,
} from "./repaint.ts";
export type {
	PaintSurface,
	RepaintDiagnostics,
	RepaintHost,
	RepaintTrigger,
	SurfaceReach,
} from "./repaint.ts";

export {
	RESERVED_CATEGORIES,
	RESERVED_CATEGORY_RULE,
	ROW_NAME_MARKS,
	clearRowNameRejections,
	getRowNameRejections,
	recordRowNameRejection,
	rejectReservedCategory,
	rejectRowName,
	reservedCategory,
	rowNameProblem,
} from "./row-names.ts";
export type { RowNameField, RowNameProblem, RowNameRejection, RowNameRule, RowNameSurface } from "./row-names.ts";

export { CARD_STYLE_LABEL_FALLBACK, cardStyleRowLabelText, deriveRowLabel } from "./row-labels.ts";

export {
	BRIDGE_STORE_OWNER,
	SECTIONS_COLLAPSED_KEY,
	SECTIONS_STORE_KEY,
	getSectionCollapsed,
	getSectionVisibility,
	installSectionVisibilityOverride,
	isSectionCollapsed,
	isSectionVisible,
	setSectionCollapsed,
	setSectionVisible,
} from "./visibility.ts";
export type { SectionFlags } from "./visibility.ts";

export {
	SHELL_API_ROWS_OWNER,
	getObservedHostCategories,
	getRowPlacementLandings,
	recordObservedHostCategories,
	recordRowPlacementLandings,
	registerShellApiRows,
	snapshotCardStyles,
	snapshotProviders,
	snapshotSections,
	snapshotTransforms,
} from "./bus.ts";
export type { BridgeRowProvider, RowPlacementLandingRecord } from "./bus.ts";

export { settingsPanelRows } from "./settings-rows.ts";

export type {
	HostCustomizeRow,
	HostInlineHelpers,
	HostSidebarState,
	ShellCommandEntry,
	ShellCommandList,
	ShellEventBus,
	ShellEventUnsubscribe,
	ShellExtensionApi,
	ShellSessionContext,
	ShellSessionHandler,
	ShellToolRendererResolver,
	ShellTuiLike,
	ShellUiSurface,
	ShellWidgetFactory,
} from "./host-types.ts";

// The backends and the render half, ported leaves-first. Each module keeps its own names; nothing
// here registers or arms at import time (the session entry does that).

export * from "./capture.ts";
export * from "./plugin-lines.ts";
export * from "./sidebar.ts";
export * from "./sidebar-render.ts";
export * from "./section-panel.ts";
export * from "./section-pointer.ts";
export * from "./card-style-line.ts";
export * from "./card-style-rows.ts";
export * from "./card-style-wiring.ts";
export * from "./tool-design-wiring.ts";
export * from "./tool-design-adoption.ts";
export * from "./tool-design-rows.ts";
export * from "./message-design-wiring.ts";
export * from "./message-design-adoption.ts";
export * from "./message-design-rows.ts";

// Two names exist in more than one module today: the width model is the one every backend must agree
// on, and the host's `Cards` category is declared by both the style line and the message rows. The
// package exposes one of each here; folding the duplicates into a single owner is a follow-up, not a
// silent choice.
export { clipToWidth, hostColumns } from "./card-style-wiring.ts";
export { HOST_CARD_STYLE_CATEGORY } from "./card-style-line.ts";

// The session entry: what a host's extension calls to arm everything above, and the old-bridge
// detection that keeps two bridges from fighting over one session. `resetBridgeArmStateForTests` is
// deliberately not exported: it is a test seam, like the other `reset*ForTests` names.

export {
	V1_BRIDGE_API_SLOT,
	V1_BRIDGE_CAPTURE_MARKER,
	armShellApi,
	oldBridgeOn,
} from "./arm.ts";
export type { ArmBackend, ArmOutcome, ArmReason, ArmResult, OldBridgeState } from "./arm.ts";

export { default as shellApiExtension } from "./extension.ts";
export { SIDEBAR_WIDGET_KEY, armSidebar, oldBridgeNotice } from "./extension.ts";
export type { SidebarArmOutcome, SidebarArmResult } from "./extension.ts";
