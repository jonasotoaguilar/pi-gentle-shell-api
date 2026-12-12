// The v2 shell api contract's public types. Nothing here has runtime behaviour,
// so the entry can re-export them all without pulling a module in.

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
 * `invalid-id`, `invalid-name`, `invalid-page` and `invalid-provider` refuse the registration
 * itself; `invalid-category-placement`, `invalid-placement`, `invalid-default-visible`,
 * `invalid-row`, `duplicate-value`, `provider-threw` and `unresolved-join` refuse one field, one
 * row or one block while the rest of the registration stands, because costing a plugin its rows over
 * a detail costs the user a feature.
 * Every code names one rule, so a report is actionable and never a silent no-op.
 */
export type RefusalCode =
	| "invalid-owner"
	| "invalid-id"
	| "invalid-name"
	| "invalid-page"
	| "invalid-provider"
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
 * Where a page sits among the pages. Absent means `"end"`, after every page that names no anchor.
 * The anchor is an owned reference for the same reason a join is: page titles are disambiguated, so
 * a title cannot address a page.
 */
export type CategoryPlacement = "end" | { readonly after: PageJoin };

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
