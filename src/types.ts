// The contribution contract's types, shared by the plugin entry and the reader
// entry. Nothing here has runtime behaviour, so both entries can re-export it
// without one pulling the other.

export interface PluginRowPreview {
	title: string;
	sample: string;
}

export interface PluginRowChoice {
	setting: string;
	value: string;
	current(): boolean;
	hint?: string;
	applyOnMove?: boolean;
}

/**
 * The public row contract, deliberately not the internal `CustomizeRow` type.
 * The customize read point adapts it, so this slice can grow without exposing
 * gentle-pi internals to plugin authors.
 */
export interface PluginRow {
	category: string;
	label: string | (() => string);
	preview?: () => PluginRowPreview;
	choice?: PluginRowChoice;
	visible?: () => boolean;
	action(): void | Promise<void>;
}

/** The component stays runtime-opaque here, but its public shape is typed, so a plugin author stops guessing. */
export interface PluginRail {
	render(width: number): readonly string[];
	digest?(): string;
	invalidate?(): void;
}

export interface PluginSidebarSection {
	key: string;
	bottom: boolean;
	rail: PluginRail;
}

/** Where the shell paints the header right now, and the room it has there. */
export interface PluginHeaderContext {
	/** Columns the header may use at this width. */
	width: number;
	placement: "top" | "below-input" | "split";
}

export interface PluginHeader {
	/** Static rows, or a function called on each render with the live header context. */
	rows: readonly string[] | ((context: PluginHeaderContext) => readonly string[]);
}

export interface PluginPaletteCommand {
	command: string;
	/** Optional: missing, empty or blank means the palette derives a group from the owner. */
	group?: string;
}

export interface Contribution {
	id: string;
	owner: string;
	contract: number;
	rows?: PluginRow[];
	sidebar?: PluginSidebarSection;
	palette?: PluginPaletteCommand;
	header?: PluginHeader;
}

export type ContributionIssueCode =
	| "invalid-contribution"
	| "incompatible-contract"
	| "invalid-id"
	| "duplicate-id"
	| "malformed-rows"
	| "malformed-sidebar"
	| "malformed-palette"
	| "malformed-header";

/** One thing the reader refused, with the id it was stored under. */
export interface ContributionIssue {
	id: string;
	code: ContributionIssueCode;
	detail: string;
}

/** What the last read refused and which ids a later set was refused for. */
export interface ContributionReport {
	skipped: ContributionIssue[];
	replaced: string[];
}

/** Audit sink: called once per read, never by default. */
export type ContributionReporter = (report: ContributionReport) => void;

export interface ContributionReadOptions {
	/** Owners to place first, in this order; everything else keeps insertion order. */
	order?: readonly string[];
}
