// The structural shapes of the host this bridge attaches to.
//
// The package's REGISTRATION types (rows, pages, sections, designs) live in
// `src/contract/types.ts` and are not redefined here. What is declared here is only the other side:
// the objects Pi and Gentle Shell hand an extension, as far as the bridge reads them. They are
// structural, never imported from the host, because Pi loads every extension through its own loader
// and this package cannot depend on the host's modules.
//
// Every shape below is verified against upstream `/home/jona/dev/upstream/gentle-shell`; the citation
// is on the member that needs it. A shape the explorer could not confirm is marked UNCONFIRMED.

import type { RowChoice, RowLabel, RowPreview } from "../contract/types.ts";

// ---------------------------------------------------------------------------------------------
// Pi's extension API
// ---------------------------------------------------------------------------------------------

/** One entry of Pi's command list; only the name is ever inspected. */
export interface ShellCommandEntry {
	readonly name?: string;
}

/**
 * Pi's command list. The host is a TRUST BOUNDARY — `./presence.ts` re-validates every shape — so this
 * type describes what a conforming host returns, never what the code trusts.
 */
export type ShellCommandList = readonly ShellCommandEntry[];

/**
 * The two members of Pi's cross-extension bus. Both are optional so a host without a bus is a normal
 * case: no bus means the `Symbol.for` slot is the only channel.
 *
 * Host coupling: Gentle Shell itself subscribes this way
 * (`/home/jona/dev/upstream/gentle-shell/extensions/gentle-agent-status.ts:67`,
 * `extensions/gentle-design.ts:96`) and emits this way (`extensions/gentle-shell.ts:3300`).
 */
export type ShellEventUnsubscribe = () => void;

export interface ShellEventBus {
	emit?(channel: string, data: unknown): void;
	on?(channel: string, handler: (data: unknown) => void): ShellEventUnsubscribe | void;
}

/** The part of the session context the bridge reads. */
export interface ShellSessionContext {
	/** False outside the TUI; without a UI there is no menu to reach and no `notify` to show a notice. */
	hasUI?: boolean;
	ui?: unknown;
}

export type ShellSessionHandler = (event: unknown, ctx: ShellSessionContext) => unknown;

/**
 * Pi's tool-renderer hook: the sanctioned way to choose how a tool's card is drawn.
 *
 * Host coupling: `/home/jona/dev/upstream/gentle-shell/extensions/quiet-tools.ts:816-818` registers a
 * resolver with exactly this shape (and treats its absence as a normal host).
 */
export type ShellToolRendererResolver = (toolName: string, next: () => unknown) => unknown;

/** The part of Pi's `ExtensionAPI` the bridge uses. */
export interface ShellExtensionApi {
	on(event: "session_start" | "session_shutdown", handler: ShellSessionHandler): void;
	/** Pi's command list, the runtime evidence of which extensions are loaded. Absent in a bare harness. */
	getCommands?(): ShellCommandList;
	/** Pi's cross-extension bus; absent only in a bare harness. */
	events?: ShellEventBus;
	/**
	 * Pi's tool-renderer hook. Optional, so a bare harness stays a valid host — a missing hook is a
	 * reported outcome, never a throw inside `session_start`.
	 */
	registerToolRenderer?(resolver: ShellToolRendererResolver): void;
}

// ---------------------------------------------------------------------------------------------
// `ctx.ui`: the surfaces a session hands an extension
// ---------------------------------------------------------------------------------------------

/** One widget factory hand-out: the only documented way an extension receives a `tui`. */
export type ShellWidgetFactory = (tui: unknown, theme?: unknown) => unknown;

/**
 * The `ctx.ui` members the bridge reads.
 *
 * Host coupling:
 * - `notify(message, level)` — `extensions/gentle-shell.ts:1592,1884,2071`;
 * - `setStatus(key, text?)` — `extensions/gentle-agents.ts:2010`;
 * - `setWidget(key, factory | undefined)` — `extensions/gentle-agents.ts:2572` (factory),
 *   `extensions/gentle-program-identity.ts:56` (cleared with `undefined`).
 */
export interface ShellUiSurface {
	notify?(message: string, level?: "info" | "warning" | "error"): void;
	setStatus?(key: string, text?: string): void;
	setWidget?(key: string, factory: ShellWidgetFactory | undefined): void;
}

/**
 * The `tui` a widget factory receives, as far as the bridge reads it: one frame request and the
 * terminal the host stores its own cache revision on.
 *
 * Host coupling: `tui.requestRender()` — `extensions/gentle-agents.ts:1173`,
 * `lib/shell-sidebar-layout.ts:521,549`; `tui.terminal` carrying
 * `Symbol.for("gentle-pi.experimental-sidebar.cache")` — `lib/shell-sidebar-layout.ts:97-107`.
 */
export interface ShellTuiLike {
	readonly terminal?: unknown;
	requestRender?(): void;
}

// ---------------------------------------------------------------------------------------------
// Gentle Shell's own rows and rail state
// ---------------------------------------------------------------------------------------------

/**
 * The inline helpers a row's `action` receives, so a row never opens a nested native dialog.
 *
 * Host coupling: `/home/jona/dev/upstream/gentle-shell/lib/visual-customize-view.ts:126-135`
 * (`CustomizeInline`).
 */
export interface HostInlineHelpers {
	input(request: { prompt: string; value: string }): Promise<string | undefined>;
	capture(prompt: string): Promise<string | undefined>;
	confirm(message: string): Promise<boolean>;
}

/**
 * A row as the host's own renderer understands it.
 *
 * Host coupling: `/home/jona/dev/upstream/gentle-shell/lib/visual-customize-view.ts:107-124`.
 * `category` is a closed union in the host's own type (`:105`); it is a `string` here on purpose,
 * because the bridge contributes rows to PLUGIN pages, and the original shipped arbitrary page names
 * through the same renderer.
 */
export interface HostCustomizeRow {
	readonly category?: string;
	readonly label: RowLabel;
	preview?(): RowPreview;
	readonly choice?: RowChoice;
	visible?(): boolean;
	readonly keyhint?: string;
	action?(inline: HostInlineHelpers): void | Promise<void>;
}

/**
 * Gentle Shell's fullscreen rail state, as far as the bridge reads it.
 *
 * Host coupling: `/home/jona/dev/upstream/gentle-shell/lib/shell-sidebar.ts:6-37` — the state is
 * stored on the terminal under `Symbol.for("gentle-pi.experimental-sidebar.state")`, and `parts` maps
 * a rail part name to the component the host paints for it.
 */
export interface HostSidebarState {
	readonly active: boolean;
	readonly parts: Map<string, unknown>;
	readonly ownsHost?: () => boolean;
	readonly railColumns?: number;
	readonly layoutAttached?: () => boolean;
}
