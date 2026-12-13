// The v2 shell api contract's public types. Nothing here has runtime behaviour,
// so the entry can re-export them all without pulling a module in: the one
// import below is `import type`, which is erased.

import type { StoreSurface } from "./store.ts";

/** Removes the registration that returned it. Idempotent: a second call changes nothing. */
export type Disposer = () => void;

/** Why an owner string was refused. Every value names one rule, so a report is actionable. */
export type OwnerIssueCode =
	| "owner-not-a-string"
	| "owner-empty"
	| "owner-too-long"
	| "owner-path-separator"
	| "owner-traversal"
	| "owner-characters"
	| "owner-separator-edge";

/** One failed owner rule: the code a host can switch on and the detail a maintainer reads. */
export interface OwnerIssue {
	readonly code: OwnerIssueCode;
	readonly detail: string;
}

/**
 * Why a registration, a block or a single row did not reach the shell. `invalid-owner`,
 * `invalid-id`, `invalid-name`, `invalid-page`, `invalid-provider`, `invalid-design`,
 * `invalid-tools`, `invalid-types`, `invalid-scope`, `invalid-follows`, `reserved-label`,
 * `duplicate-claim` and `duplicate-type` refuse the registration itself; `invalid-category-placement`,
 * `invalid-placement`, `invalid-default-visible`, `invalid-row`, `duplicate-value`,
 * `provider-threw` and `unresolved-join` refuse one field, one row or one block while the rest of the
 * registration stands, because costing a plugin its rows over a detail costs the user a feature.
 * Every code names one rule, so a report is actionable and never a silent no-op.
 */
export type RefusalCode =
	| "invalid-owner"
	| "invalid-id"
	| "invalid-name"
	| "invalid-page"
	| "invalid-provider"
	| "invalid-design"
	| "invalid-tools"
	| "invalid-types"
	| "invalid-scope"
	| "invalid-follows"
	| "reserved-label"
	| "duplicate-claim"
	| "duplicate-type"
	| "invalid-category-placement"
	| "invalid-placement"
	| "invalid-default-visible"
	| "invalid-row"
	| "duplicate-value"
	| "provider-threw"
	| "unresolved-join";

/** One entry the owner re-registered under a key that was already his. */
export interface ReplacedEntry {
	readonly surface: string;
	/** The key inside the surface: an `(owner, id)` id, or a visible name on a named surface. */
	readonly key: string;
}

/** One registration that did not happen, with the rule that refused it. */
export interface RefusedEntry {
	readonly surface: string;
	readonly key: string;
	readonly code: RefusalCode;
	readonly detail: string;
}

/**
 * Two owners producing the same visible name on one surface. `keeper` renders
 * the plain name; `claimant` renders `display`, which carries his owner. Both
 * owners' reports carry the same record: a keeper needs to see that his plain
 * name now collides, and naming the other owner is information, not that
 * owner's entries.
 */
export interface NameConflict {
	readonly surface: string;
	readonly name: string;
	readonly keeper: string;
	readonly claimant: string;
	readonly display: string;
}

/**
 * One owner's diagnostics. `accepted` counts every successful registration per
 * surface (a replacement counts too, and is listed in `replaced`); the report is
 * a frozen snapshot, so a host that paints it cannot edit what the next read sees.
 */
export interface OwnerReport {
	readonly owner: string;
	readonly accepted: Readonly<Record<string, number>>;
	readonly replaced: readonly ReplacedEntry[];
	readonly refused: readonly RefusedEntry[];
	readonly nameConflicts: readonly NameConflict[];
}

/** One stored registration as its owner sees it: the owner, the id and the value. */
export interface RegistryEntry {
	readonly owner: string;
	readonly id: string;
	readonly value: unknown;
}

/** One visible name claimed on a surface, resolved against every other claim on that surface. */
export interface ResolvedName {
	readonly name: string;
	readonly owner: string;
	readonly display: string;
}

/** What a plugin declares once. The library never infers either field. */
export interface ShellApiInput {
	readonly owner: string;
	readonly contract: number;
}

/**
 * The handle a plugin keeps. It carries the declared identity, the read side of the diagnostics and
 * one surface per capability.
 */
export interface ShellApi {
	readonly owner: string;
	readonly contract: number;
	readonly pages: PagesSurface;
	readonly rows: RowsSurface;
	readonly sections: SectionsSurface;
	readonly toolDesigns: ToolDesignsSurface;
	readonly messageDesigns: MessageDesignsSurface;
	readonly cardStyles: CardStylesSurface;
	readonly transforms: TransformsSurface;
	/**
	 * The owner's own document: the one file that owner owns under the config home, read and written
	 * atomically. It takes no owner, because the handle already carries the one the plugin declared,
	 * so another owner's file is not addressable from here by construction.
	 */
	readonly store: StoreSurface;
	/**
	 * Ask the host for one differential frame, so a change is visible now instead of on the next
	 * unrelated rebuild. It takes no owner: the handle already carries one, and the frame request is
	 * process-wide, so one frame paints every owner.
	 */
	repaint(): RepaintResult;
	report(): OwnerReport;
}

/**
 * A registration whose visible name is claimed too. `surface` is the keyed
 * surface the entry lives on (`sections`), `nameSurface` the named surface the
 * visible text is claimed on (`section.title`), so the two never share a key space.
 */
export interface NamedRegistration {
	readonly surface: string;
	readonly nameSurface: string;
	readonly owner: string;
	readonly id: string;
	readonly name: string;
	readonly value: unknown;
}

/**
 * One owned page, written the way a reference needs it: a `join` and a `categoryPlacement` anchor
 * both name a page by `(owner, id)`, never by title. A title is exactly the string two owners can
 * share by accident, so it is never an identity.
 */
export interface PageJoin {
	readonly owner: string;
	readonly id: string;
}

/**
 * A page the HOST builds, named by the title the host prints for it. This is the one anchor a plugin
 * may write as a name, because a host page is the host's and has no `(owner, id)`.
 */
export interface HostPageAnchor {
	readonly host: string;
}

/**
 * The page a placement follows: an owned page by `(owner, id)` or a host page by its own name. The
 * union keeps the two identities apart, so a host title can never be read as an owned reference.
 */
export type PageAnchor = PageJoin | HostPageAnchor;

/**
 * Where a page sits among the pages. Absent means `"end"`, after every page that names no anchor.
 * An owned anchor is a reference for the same reason a join is: page titles are disambiguated, so a
 * title cannot address an owned page. A host anchor names a page the host builds, which this package
 * never owns; the bridge places the page right after that host page's rows when it builds the menu.
 */
export type CategoryPlacement = "end" | { readonly after: PageAnchor };

/** What a plugin declares to define one page. The owner comes from the handle. */
export interface PageInput {
	readonly id: string;
	/** The heading a human reads. Two owners may use one title: the later one reads `<title> · <owner>`. */
	readonly title: string;
	readonly order?: number;
	readonly categoryPlacement?: CategoryPlacement;
}

/** One page as a host reads it: the owner that defined it, and the title already resolved for print. */
export interface ResolvedPage {
	readonly owner: string;
	readonly id: string;
	readonly title: string;
	readonly order?: number;
	/**
	 * The host page this page asked to follow. Present only for `after: { host }`; the bridge places the
	 * page right after that host page's own rows, and falls back to the end when the host has no page
	 * with this name.
	 */
	readonly hostAnchor?: string;
}

/** The handle's page surface. */
export interface PagesSurface {
	/** Define a page, or redefine the one this owner already declared. */
	define(input: PageInput): Disposer;
}

/** The handle's row surface. */
export interface RowsSurface {
	register(input: RowProviderInput): Disposer;
}

/**
 * Handed to a provider's `rows(ctx)` once per build. `theme` is the host's opaque theme object,
 * passed through untouched; `configHome` is the host's resolved config home, so a plugin places
 * per-user state without re-deriving the path.
 */
export interface RowContext {
	readonly theme: unknown;
	readonly configHome: string;
}

/** Row text; a function is evaluated once per build, when the menu is built. */
export type RowLabel = string | (() => string);

/** The read-only depiction of a row's value: one short title and one sample line. */
export interface RowPreview {
	readonly title: string;
	readonly sample: string;
}

/**
 * One value of a setting. Consecutive rows of one owner sharing `setting` share one rendered line;
 * the setting is keyed `(owner, setting)`, so two owners can never join one line by coincidence.
 */
export interface RowChoice {
	readonly setting: string;
	readonly value: string;
	current(): boolean;
	readonly hint?: string;
	readonly applyOnMove?: boolean;
}

/**
 * A settings row as the host's renderer understands it. A row with a `choice` is a value on a
 * setting line; a row without one is a button whose whole visible text is its `label`.
 *
 * `preview()` is REQUIRED: a value nobody can preview is not offered. `visible()` is asked once per
 * build and a throw hides that row and nothing else. `action()` is what Enter runs on a button row.
 */
export interface Row {
	readonly label: RowLabel;
	preview(): RowPreview;
	readonly choice?: RowChoice;
	visible?(): boolean;
	readonly keyhint?: string;
	action?(): void | Promise<void>;
	/**
	 * `true` when this row's change only takes effect after `/reload` (and a new session): the bridge then
	 * shows ONE `info` reminder through the host's `notify`, after the action actually changed the value.
	 * Absent means silent. A value that applies on the move (`choice.applyOnMove: true`) never reminds,
	 * because its change is already live — and a button row, having no value to compare, reminds whenever
	 * its action returns.
	 */
	readonly requiresReload?: boolean;
}

/**
 * Where a provider's block sits inside its page. Absent means `"end"`. `{ after }` names another
 * row provider's id **on the same page**: an id two owners can share is refused rather than guessed.
 */
export type RowPlacement = "start" | "end" | { readonly after: string };

/**
 * The page a row provider draws into. It is a union on purpose, so joining is always explicit:
 * `own` defines a page this owner declares here, `join` draws into a page another owner defined,
 * and `host` names a page the host declares through the host seam, which never exists here.
 */
export type RowPage =
	| { readonly own: { readonly id: string; readonly title: string } }
	| { readonly join: PageJoin }
	| { readonly host: string };

/** What a plugin declares to contribute rows to one page. The owner comes from the handle. */
export interface RowProviderInput {
	readonly id: string;
	/** The plugin's single INTEGRATIONS line name; it goes through the name policy. */
	readonly name?: string;
	readonly page: RowPage;
	readonly order?: number;
	readonly placement?: RowPlacement;
	/**
	 * Where the page sits, when `page.own` defines it. Refused and reported on a `join` or a `host`:
	 * a page that already exists keeps its position, and this owner does not own it.
	 */
	readonly categoryPlacement?: CategoryPlacement;
	rows(ctx: RowContext): readonly Row[];
}

/**
 * A page as a build or a report addresses it: an owned `(owner, id)` page, or a page the host
 * declares. A host page is only ever a name here; nothing in this package creates one.
 */
export type PageReference =
	| { readonly owner: string; readonly id: string }
	| { readonly host: string };

/** One value on a coalesced choice line, with the owner that contributed it. */
export interface BuiltValue {
	readonly owner: string;
	readonly label: string;
	readonly value: string;
	preview(): RowPreview;
	current(): boolean;
	readonly hint?: string;
	readonly applyOnMove?: boolean;
	/** Carried from the row that contributed this value; see `Row.requiresReload`. */
	readonly requiresReload?: boolean;
	/**
	 * What the host runs when the value is chosen. A sided switch applies on Enter (or on move when
	 * `applyOnMove`), and that press has to reach the plugin: dropping it here leaves a switch that
	 * looks right and does nothing.
	 */
	action?(): void | Promise<void>;
}

/** A button row in a built page: no `choice`, so its whole text is `label`. */
export interface BuiltButtonRow {
	readonly kind: "row";
	readonly owner: string;
	readonly provider: string;
	readonly label: string;
	preview(): RowPreview;
	readonly keyhint?: string;
	action?(): void | Promise<void>;
	/** Carried from the row that contributed this button; see `Row.requiresReload`. */
	readonly requiresReload?: boolean;
}

/**
 * One setting line in a built page: every value the owner contributed consecutively for one setting.
 * A line never spans two owners, because the setting is keyed `(owner, setting)`.
 */
export interface BuiltChoiceRow {
	readonly kind: "choice";
	readonly owner: string;
	readonly provider: string;
	readonly setting: string;
	readonly values: readonly BuiltValue[];
}

/** One entry of a built page, in final draw order. */
export type BuiltRow = BuiltButtonRow | BuiltChoiceRow;

/** A provider that threw while its rows were built; exactly its own rows were dropped. */
export interface RowProviderFailure {
	readonly owner: string;
	readonly provider: string;
	readonly detail: string;
}

/**
 * One visible row label printed by two different owners on one page. Both rows are kept, because a
 * label is UI text and identity stays `(owner, id)`; naming both owners here is what keeps the
 * duplication from ever being silent.
 */
export interface LabelDuplicate {
	readonly page: PageReference;
	readonly label: string;
	readonly owners: readonly string[];
}

/**
 * One build of one page. A build reads the registry and never writes it, so two builds of one state
 * are equal; everything the build could not honour is in `refused` instead of on the console, and
 * the diagnostics a host paints come from here.
 */
export interface RowBuild {
	readonly page: PageReference;
	readonly rows: readonly BuiltRow[];
	readonly refused: readonly RefusedEntry[];
	readonly failures: readonly RowProviderFailure[];
	readonly duplicates: readonly LabelDuplicate[];
}

/**
 * The rail parts the host paints itself, in paint order. They are the only parts a plugin can hang a
 * card beside without owning them, so a section's placement may name one — that is how a plugin says
 * "after agents" instead of shipping a ready component and hoping the host puts it there.
 */
export type RailPart = "todo" | "jobs" | "agents" | "footer";

/**
 * What a section sits after: a part the host paints, or one section by its identity. Never a section
 * title: a title is exactly the string two owners can share by accident, so it cannot address a card.
 */
export type SectionAnchor = RailPart | { readonly owner: string; readonly id: string };

/**
 * Where a section asks to sit in the rail. Absent means `"end"`, the default: after every painted
 * part. `"start"` sits before the first part. It is registration data, like `order`, and never a
 * persisted setting.
 */
export type SectionPlacement = "start" | "end" | { readonly after: SectionAnchor };

/**
 * Handed to a section's `lines(ctx)` and `meta(ctx)` once per render. The host owns the painting, so
 * a section receives the theme's NAME and the room it has, not the host's theme object: a plugin that
 * read colours out of the theme would be deciding something the host decided already.
 */
export interface SectionContext {
	readonly theme: string;
	readonly width: number;
}

/**
 * The semantic roles a section row may paint with, as the list the code enforces (`SECTION_TONES`
 * in `./sections.ts`). A row says what it MEANS and the theme decides the colour; a raw colour is
 * refused, never coerced, because a row the theme cannot paint would reach the terminal as plain
 * text the author believed was styled.
 */
export type SectionTone = "text" | "muted" | "dim" | "accent" | "success" | "error" | "warning";

/**
 * One structured body row: what the host's own rail rows carry and nothing more. `meta` is the
 * right-aligned secondary column, `glyph` a one-character mark, `tone` a semantic role, and
 * `onClick` is what makes the row CLICKABLE — a row without one is inert, because the hover slot
 * belongs to the host and an inert row must never claim it.
 */
export interface SectionRow {
	readonly label: string;
	readonly meta?: string;
	readonly glyph?: string;
	readonly tone?: SectionTone;
	readonly onClick?: () => void;
}

/** One body row: a plain string (kept byte-identical) or a structured row. */
export type SectionLine = string | SectionRow;

/**
 * What a plugin declares to contribute one rail card. The owner comes from the handle, and the body
 * is a function so the host sees live state on every render without a redraw API.
 */
export interface SectionInput {
	readonly id: string;
	/** The heading a human reads; two owners may use one title, and the later one reads `<title> · <owner>`. */
	readonly title: string;
	/** The plugin's INTEGRATIONS line name, claimed like a row provider's; it goes through the name policy. */
	readonly name?: string;
	/**
	 * The text this section's `Sections` toggle reads. Shape-checked, then claimed on its own surface.
	 * Absent means derived from `title` over the whole render, so two derived labels never collide.
	 */
	readonly rowLabel?: string;
	/** The state a section starts in; a stored choice wins where one exists. Absent means visible. */
	readonly defaultVisible?: boolean;
	readonly order?: number;
	readonly placement?: SectionPlacement;
	/** The body, evaluated once per render. A throw drops this body, and only this body. */
	lines(ctx: SectionContext): readonly SectionLine[];
	/** The right-aligned caption, evaluated once per render. A throw drops this caption only. */
	meta?(ctx: SectionContext): string | undefined;
}

/** One section whose `lines()` or `meta()` misbehaved in the render that produced it. */
export interface SectionFailure {
	readonly phase: "lines" | "meta";
	readonly detail: string;
}

/**
 * One section as a host paints it: the identity, the two visible names already resolved, the
 * visibility decision, the placement it really landed in, and the body it may draw. A render is a
 * pure read of the registry, so two renders of one state carry the same descriptors.
 */
export interface RenderedSection {
	readonly owner: string;
	readonly id: string;
	/** The heading, resolved through the name policy: `Sections`, then `Sections · owner`. */
	readonly title: string;
	/** The toggle text, resolved and unique in this render. */
	readonly rowLabel: string;
	/** Where the card landed. A fallback is reported and reads `"end"`, never an unknown anchor. */
	readonly placement: SectionPlacement;
	readonly visible: boolean;
	/** `lines(ctx)` output, validated. Empty for a hidden section and after a failure. */
	readonly lines: readonly SectionLine[];
	readonly meta?: string;
	readonly order?: number;
	readonly failure?: SectionFailure;
}

/** The handle's section surface. */
export interface SectionsSurface {
	register(input: SectionInput): Disposer;
}

/** One stored section's visibility as the host's store reads it, or `undefined` when it holds none. */
export type SectionVisibilityOverride = (owner: string, id: string) => boolean | undefined;

/**
 * The one function a host installs to be asked for a differential frame. It takes no argument and
 * returns nothing: the request is what the result describes, so a host reports a refusal by throwing
 * and the caller reads that as `handler-threw`.
 */
export type RepaintHandler = () => void;

/**
 * Why a request for a frame produced no frame. Every value names one cause, so a plugin can act on
 * the outcome without matching a message.
 */
export type RepaintUnavailableReason = "no-handler" | "handler-threw";

/**
 * What a request for a frame did: the host ran a frame, or it did not and the reason says why. A
 * result object, never a throw, so asking for a frame can never break the plugin that asked.
 */
export type RepaintResult =
	| { readonly repainted: true }
	| { readonly repainted: false; readonly reason: RepaintUnavailableReason };

// ---------------------------------------------------------------------------------------------
// Transforms: one ordered pass over the conversation's lines
// ---------------------------------------------------------------------------------------------

/**
 * One host child that drew a line. `index` is the line it drew, and `toolName` names the tool whose
 * child it was, when it was one. The list is the host's, so a transform reads it and never edits it.
 */
export interface TransformRow {
	readonly index: number;
	readonly toolName?: string;
}

/**
 * Handed to a transform on every pass: the terminal's columns and, when the host can say, which child
 * drew each line. `rows` is dropped whole when any member is malformed, so a transform never has to
 * defend itself against a half-read mapping of the frame.
 */
export interface TransformContext {
	readonly width: number;
	readonly rows?: readonly TransformRow[];
}

/**
 * What a plugin declares to rewrite one frame. `transform` is required and is called once per pass,
 * never at registration: a host rebuilds the panel, so a static line list could not reflect state.
 * The same owner re-registering the same id replaces the declaration in place.
 */
export interface TransformInput {
	readonly id: string;
	/** The plugin's INTEGRATIONS line name; it goes through the visible-name policy. */
	readonly name?: string;
	readonly order?: number;
	/** The host's lines in, the lines to draw out. Called once per pass, never at registration. */
	transform(lines: readonly string[], ctx: TransformContext): readonly string[];
}

/**
 * One live transform: the declaration plus the identity every pass and every report needs. A host
 * paints it, so it carries `owner` and `id`: a failure lands on the report of the plugin that wrote
 * the function, never on a stranger's.
 */
export interface Transform {
	readonly owner: string;
	readonly id: string;
	readonly name?: string;
	readonly order?: number;
	transform(lines: readonly string[], ctx: TransformContext): readonly string[];
}

/** The handle's transform surface. */
export interface TransformsSurface {
	/** Register a transform, or replace the one this owner already declared under the same id. */
	register(input: TransformInput): Disposer;
}

// ---------------------------------------------------------------------------------------------
// The selection store: the user's choice on one switch
// ---------------------------------------------------------------------------------------------

/**
 * The switch spaces a selection belongs to. `card-style` is accepted here on purpose: the card-style
 * surface is a later task, and a host that already stores those choices keeps one reader shape.
 */
export type SelectionKind = "tool" | "message" | "card-style";

/**
 * The one function a host installs to answer what ONE switch is set to. The answer is a design id,
 * or `undefined` for "nobody selected anything", and the reserved labels `native` / `default` mean
 * "the host's own output". A selection is USER state: one person picks one value on one line, and
 * every owner's plugin reads that same answer, so it cannot live in a per-owner store.
 */
export type SelectionReader = (kind: SelectionKind, key: string) => string | undefined;

/**
 * Why a read of the selection store produced no selection. `no-reader` is a host that installed no
 * seam, `reader-threw` a store that failed, and `invalid-answer` a value that is not a usable id.
 */
export type SelectionProblemKind = "no-reader" | "reader-threw" | "invalid-answer";

/**
 * One failed read of the selection store: which switch space was asked, which switch key, and why the
 * answer was not a selection. It is reported from the library rather than from an owner's report
 * because the store belongs to the user: a switch is read for every owner, so charging one owner's
 * report for it would name the wrong plugin.
 */
export interface SelectionProblem {
	readonly selection: SelectionKind;
	/** The switch that was read: a tool name or a registered line id, or a custom type / line id. */
	readonly key: string;
	readonly kind: SelectionProblemKind;
	readonly detail: string;
}

// ---------------------------------------------------------------------------------------------
// Tool designs: the values of one card line
// ---------------------------------------------------------------------------------------------

/**
 * One tool call as a design's scope sees it: the tool name and the host's arguments, and nothing
 * else. A scope is asked about ONE call, which is what lets a design own `bash` only under
 * `skills/` while another design owns every other call of the same tool.
 */
export interface ToolDesignCall {
	readonly tool: string;
	readonly args: unknown;
}

/**
 * The calls one design's claim owns. `description` is the single line a menu shows beside the value,
 * and `matches` answers `true` or `false` synchronously: a paint cannot await, so any other answer
 * counts as "this design does not own the call" and is reported in the owner's diagnostics.
 */
export interface ToolDesignScope {
	/** One short line, literally one: the menu renders it inside an existing row. */
	readonly description: string;
	matches(call: ToolDesignCall): boolean;
}

/**
 * Handed to a design's `apply` on every pass: what the host is drawing, how wide, and for which
 * tool. `theme` is the host's opaque theme object, passed through untouched.
 */
export interface ToolDesignContext {
	readonly width: number;
	readonly tool: string;
	readonly theme?: unknown;
	/** The pass this card belongs to, so a design can draw the call and its result differently. */
	readonly part: "call" | "result";
}

/**
 * The tool-design switch another design follows instead of having a value of its own. It names a
 * tool-design line and the design id on it: while that design is live AND selected on that line, the
 * following design is the one in force. A live target nobody selected turns nothing on.
 */
export interface MessageDesignFollow {
	/** The tool-design line whose switch decides this design. */
	readonly line: string;
	/** The tool design id that must be live and selected on that line for this design to be active. */
	readonly id: string;
}

/**
 * What a plugin declares to paint one card line: either one tool's own line (`tool`), or a line
 * several tools share (`line` + `tools`). Exactly one shape; mixing them refuses the registration.
 *
 * `line` is a join point, so two owners may contribute values to one switch and that is a feature.
 * What is guarded is the text a human reads (`label` must be unique on the line) and the claim a
 * tool has (one unscoped claim, any number of scoped ones).
 */
export interface ToolDesignInput {
	/** The tool this design draws, for an ungrouped registration: it gets its own `Card <tool>` line. */
	readonly tool?: string;
	/** The line this design joins, for a grouped registration, whose tools are the union of `tools`. */
	readonly line?: string;
	/** The tools a grouped design paints. Non-empty and deduplicated. */
	readonly tools?: readonly string[];
	/** Unique per `(line, id)` within one owner: the key a re-registration replaces. */
	readonly id: string;
	/** Optional display name for the plugin's INTEGRATIONS line. */
	readonly name?: string;
	/** The text a human reads on the switch as this design's value; unique on the line. */
	readonly label: string;
	/** One line a preview or a menu can show about what the design does. */
	readonly description?: string;
	/** Optional depiction of this value, drawn in the customize preview. */
	preview?(): RowPreview;
	/** The host's lines in, the lines to draw out. Called once per pass. */
	apply(lines: readonly string[], ctx: ToolDesignContext): readonly string[];
	/** Where the line sits among the lines, like every other ordered surface. */
	readonly order?: number;
	/**
	 * Optional: this design follows another tool design instead of being a value of its own. A
	 * following design contributes no value, so it takes no label and no tool claim.
	 */
	readonly follows?: MessageDesignFollow;
	/**
	 * The scope of EVERY tool of a grouped registration: the same object on each claim. One line is one
	 * switch per call of a tool, so the values sharing a `(line, tool)` must pass the SAME object here, or
	 * the later registration is refused whole.
	 */
	readonly scope?: ToolDesignScope;
	/** The scope of each tool of a grouped registration, keyed by tool name. */
	readonly scopes?: Readonly<Record<string, ToolDesignScope>>;
}

/**
 * What one tool call's card is drawn by right now. `native` means the host's own card, because the
 * switch holds no selection; `design` is the live design the user selected on the line; `missing` is
 * a selection whose design the plugin withdrew — also when no live design claims the call any more,
 * since the value outlives the design; and `not-covered` a selected value that IS live on the line but
 * never claimed this call. Every answer is a value, so a caller can act on it without matching a
 * message.
 */
export type ToolDesignSelection =
	| { readonly kind: "native" }
	| { readonly kind: "design"; readonly design: ToolDesignInput }
	| { readonly kind: "missing"; readonly id: string }
	| { readonly kind: "not-covered" };

/** One value on a card line, as a host paints it on the switch. */
export interface ToolDesignValue {
	readonly owner: string;
	readonly id: string;
	readonly label: string;
}

/** One card line: a switch over the values every owner contributed to it. */
export interface ToolDesignLine {
	/** `tool` for a tool's own implicit line, `line` for a line several designs joined. */
	readonly scope: "tool" | "line";
	/** The line's id: the tool name, or the registered line name. */
	readonly line: string;
	/** Every tool the line paints, in the switch's own order. */
	readonly tools: readonly string[];
	/** The switch's values, in `(order, owner, id)` order and never in load order. */
	readonly values: readonly ToolDesignValue[];
}

/** The handle's tool-design surface. */
export interface ToolDesignsSurface {
	/** Register one design or a batch of them; a batch is all-or-nothing. */
	register(input: ToolDesignInput | readonly ToolDesignInput[]): Disposer;
	/**
	 * What draws this tool's card for this call, read from the user's selection on the claiming lines.
	 * Never throws: a throwing scope counts as no match.
	 */
	resolve(tool: string, args?: unknown): ToolDesignSelection;
}

// ---------------------------------------------------------------------------------------------
// Message designs: the values of one message line
// ---------------------------------------------------------------------------------------------

/**
 * What Pi's render context says about ONE custom message, read on every pass. The message is the
 * HOST's own object, forwarded by reference: treat it as read-only.
 */
export interface MessageDesignRender {
	readonly expanded: boolean;
	readonly outputPad: number;
	readonly message: unknown;
}

/** Handed to a message design's `apply` on every pass. */
export interface MessageDesignContext {
	readonly width: number;
	/** The custom type this design paints: one of its `types`, or its `customType`. */
	readonly customType: string;
	readonly theme?: unknown;
	readonly render: MessageDesignRender;
}

/**
 * What a plugin declares to paint one custom message type: either the type's own line
 * (`customType`), or a line several types share (`line` + `types`). Exactly one shape.
 *
 * One LINE owns a type across owners, because two switches that could both paint one message leave
 * the user with a choice that cannot be honoured. Several values of that one line may cover the same
 * type: they are the values of that switch.
 */
export interface MessageDesignInput {
	/** The custom type this design paints, for an ungrouped registration. */
	readonly customType?: string;
	/** The line this design joins, for a grouped registration, whose types are the union of `types`. */
	readonly line?: string;
	/** The custom types a grouped design paints. Non-empty and deduplicated. */
	readonly types?: readonly string[];
	/** Unique per `(line, id)` within one owner: the key a re-registration replaces. */
	readonly id: string;
	/** Optional display name for the plugin's INTEGRATIONS line. */
	readonly name?: string;
	/** The text a human reads on the switch as this design's value; unique on the line. */
	readonly label: string;
	/** One line a preview or a menu can show about what the design does. */
	readonly description?: string;
	/** Optional depiction of this value, drawn in the customize preview. */
	preview?(): RowPreview;
	/** The host's rows in, the rows to draw out. Called once per pass. */
	apply(lines: readonly string[], ctx: MessageDesignContext): readonly string[];
	/** Where the line sits among the lines, like every other ordered surface. */
	readonly order?: number;
	/**
	 * Optional: this design follows a tool design instead of being a value of its own. A following
	 * design contributes no value, so it takes no label and no type claim.
	 */
	readonly follows?: MessageDesignFollow;
}

/**
 * What paints one custom type right now. `native` means the host's own output, because the switch
 * holds no selection; `design` is the live design the user selected on the type's line; `missing` is a
 * selection whose design the plugin withdrew — also when no live design claims the type any more,
 * since the value outlives the design; and `not-covered` a selected value that IS live on the line but
 * never claimed this type.
 */
export type MessageDesignSelection =
	| { readonly kind: "native" }
	| { readonly kind: "design"; readonly design: MessageDesignInput }
	| { readonly kind: "missing"; readonly id: string }
	| { readonly kind: "not-covered" };

/** One value on a message line, as a host paints it on the switch. */
export interface MessageDesignValue {
	readonly owner: string;
	readonly id: string;
	readonly label: string;
}

/** One message line: a switch over the values every owner contributed to it. */
export interface MessageDesignLine {
	/** `type` for a type's own implicit line, `line` for a line several designs joined. */
	readonly scope: "type" | "line";
	/** The line's id: the custom type, or the registered line name. */
	readonly line: string;
	/** Every custom type the line covers, in the switch's own order. */
	readonly types: readonly string[];
	/** The switch's values, in `(order, owner, id)` order and never in load order. */
	readonly values: readonly MessageDesignValue[];
}

/** What one follow answers right now: the line, whether it is live, and whether it turned the design on. */
export interface MessageDesignFollowAnswer {
	readonly line: string;
	/** Whether a live, selectable tool design answers that line and id at all. */
	readonly found: boolean;
	/**
	 * Whether the followed design is the value the user selected on that line, which is what activates
	 * a following design. A live target nobody selected is `found` and not `active`.
	 */
	readonly active: boolean;
}

/** The handle's message-design surface. */
export interface MessageDesignsSurface {
	/** Register one design or a batch of them; a batch is all-or-nothing. */
	register(input: MessageDesignInput | readonly MessageDesignInput[]): Disposer;
	/** What paints this custom type right now, read from the user's selection on its line. Never throws. */
	resolve(customType: string): MessageDesignSelection;
}

// ---------------------------------------------------------------------------------------------
// Card styles: the values of the host's one `Card style` line
// ---------------------------------------------------------------------------------------------

/**
 * What a card style draws with: the width the host MEASURED, plus the pieces of the host's own frame
 * it extracted once. A style never parses a line back apart and never measures anything itself.
 */
export interface CardStyleContext {
	readonly width: number;
	/** The card's title as the host printed it, without the glyph; absent when it had none. */
	readonly title?: string;
	/** The right-aligned hint as the host printed it, e.g. `ctrl+o`; absent when it had none. */
	readonly hint?: string;
}

/** One body row of the card the host already drew. */
export interface CardStyleLineContext extends CardStyleContext {
	readonly text: string;
	/** `true` for the first body row of the card, `false` for every continuation row. */
	readonly first: boolean;
}

/**
 * The three functions a style draws with, and the whole of what the host calls. Each one is optional
 * on its own, but a style declaring none of them would paint nothing and is refused.
 */
export interface CardStyleFrame {
	top?(ctx: CardStyleContext): string;
	line?(ctx: CardStyleLineContext): string;
	bottom?(ctx: CardStyleContext): string;
}

/** What a plugin declares to draw chrome around a card the host already measured and drew. */
export interface CardStyleInput {
	/** Unique per owner: the key a re-registration replaces, and the value the user's selection names. */
	readonly id: string;
	/** The value a human reads on the one `Card style` line; unique across owners on that line. */
	readonly label: string;
	/** The toggle text; it goes through the visible-name policy like every other name. */
	readonly rowLabel?: string;
	/** The plugin's INTEGRATIONS line name; it goes through the name policy too. */
	readonly name?: string;
	readonly order?: number;
	readonly frame: CardStyleFrame;
	/**
	 * Optional depiction of this value, drawn in the customize preview. It is asked when the menu is
	 * rendered, never at registration, and it fails closed like a `frame` callback: a throw or an answer
	 * that is not `{ title, sample }` costs this value its picture and nothing else, and is reported on
	 * the owner's report. Absent is not a failure: the consumer draws its own literal instead.
	 */
	preview?(): RowPreview;
}

/**
 * One live style: the declaration plus the identity every resolve and every report needs. A host
 * paints it, so it carries `owner` and `id`: a refused or dropped frame must land on the report of
 * the plugin that wrote the callback, never on a stranger's.
 */
export interface CardStyle {
	readonly owner: string;
	readonly id: string;
	readonly label: string;
	readonly rowLabel?: string;
	readonly name?: string;
	readonly order?: number;
	readonly frame: CardStyleFrame;
	/** The author's own depiction, kept by reference so it stays live. Absent when nobody declared one. */
	preview?(): RowPreview;
}

/**
 * What draws a card right now. `native` is the host's own framing, `design` the live style the user
 * selected, and `missing` a selection whose style the plugin withdrew.
 *
 * Unlike the tool and message resolvers there is no `not-covered`: the host always paints a
 * `Card style` line, so this switch cannot fail to exist and the answer set is native / design /
 * missing and nothing else.
 */
export type CardStyleSelection =
	| { readonly kind: "native" }
	| { readonly kind: "design"; readonly style: CardStyle }
	| { readonly kind: "missing"; readonly id: string };

/** One value on the host's `Card style` line, as the host paints it. */
export interface CardStyleValue {
	readonly owner: string;
	readonly id: string;
	/** The value on the line. */
	readonly label: string;
	/** The toggle text, resolved through the name policy, so it is unique on this line. */
	readonly rowLabel: string;
}

/** The handle's card-style surface. */
export interface CardStylesSurface {
	register(input: CardStyleInput): Disposer;
	/** Which style draws the card right now, read from the user's selection. Never throws. */
	resolve(): CardStyleSelection;
	/** The values the host paints on its `Card style` line, in `(order, owner, id)` order. */
	lines(): readonly CardStyleValue[];
}

/**
 * One card as a host hands it to a style: already measured, already drawn. `lines` is the host's own
 * body, unchanged, which is what a dropped frame falls back to.
 */
export interface CardPaint {
	readonly width: number;
	readonly lines: readonly string[];
	readonly title?: string;
	readonly hint?: string;
}
