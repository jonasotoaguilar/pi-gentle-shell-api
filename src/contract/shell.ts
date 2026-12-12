// The plugin's entry into the v2 contract: `createShellApi({ owner, contract })`.
//
// The owner is validated here, once, because it is the identity every later
// registration and the owner's store file are built from. The contract is
// declared by the plugin and checked against the one this package implements,
// so a plugin built against a newer contract fails at once instead of halfway
// through a render.

import { cardStyleValues, registerCardStyle } from "./card-styles.ts";
import { messageDesignLines, registerMessageDesigns } from "./message-designs.ts";
import { nameConflictsOf } from "./names.ts";
import { assertOwner } from "./owner.ts";
import { definePage, pageIssuesOf } from "./pages.ts";
import { CONTRACT_VERSION, shellRegistry } from "./registry.ts";
import { repaint } from "./repaint.ts";
import { registerRows, rowIssuesOf } from "./rows.ts";
import { registerSection, sectionIssuesOf } from "./sections.ts";
import { createStoreSurface } from "./store.ts";
import { registerToolDesigns } from "./tool-designs.ts";
import { resolveCardStyleSelection, resolveMessageDesignSelection, resolveToolDesignSelection } from "./selections.ts";
import { registerTransform } from "./transforms.ts";
import type {
	CardStyleInput,
	CardStylesSurface,
	MessageDesignInput,
	MessageDesignsSurface,
	OwnerReport,
	PageInput,
	PagesSurface,
	ReplacedEntry,
	RefusedEntry,
	RowProviderInput,
	RowsSurface,
	SectionInput,
	SectionsSurface,
	ShellApi,
	ShellApiInput,
	ToolDesignInput,
	ToolDesignsSurface,
	TransformInput,
	TransformsSurface,
} from "./types.ts";

/**
 * The handle for one plugin. Two calls with the same owner in one process return
 * two frozen handles over the one registry that lives on the versioned symbol
 * slot, so an inlined bundle evaluating this module twice still writes to the
 * same state. The handle is frozen: a plugin cannot rewrite its own identity.
 */
export function createShellApi(input: ShellApiInput): ShellApi {
	assertOwner(input.owner);
	if (input.contract !== CONTRACT_VERSION) {
		throw new Error(
			`unsupported shell api contract ${String(input.contract)}: this package implements ${CONTRACT_VERSION} (contract-mismatch)`,
		);
	}
	const owner = input.owner;
	// The surfaces carry the handle's owner, so a plugin never repeats the identity it declared once.
	const pages: PagesSurface = Object.freeze({ define: (page: PageInput) => definePage(owner, page) });
	const rows: RowsSurface = Object.freeze({ register: (provider: RowProviderInput) => registerRows(owner, provider) });
	const sections: SectionsSurface = Object.freeze({ register: (section: SectionInput) => registerSection(owner, section) });
	// A design line is a join point, so both design surfaces carry the owner for the KEY and resolve
	// across owners: the switch a host paints is the union of every owner's values, never one owner's.
	// Resolution reads the user's selection through the one seam in `./selections.ts`, so every owner's
	// handle answers the same value for the same line.
	const toolDesigns: ToolDesignsSurface = Object.freeze({
		register: (input: ToolDesignInput | readonly ToolDesignInput[]) => registerToolDesigns(owner, input),
		resolve: (tool: string, args?: unknown) => resolveToolDesignSelection(tool, args),
	});
	const messageDesigns: MessageDesignsSurface = Object.freeze({
		register: (input: MessageDesignInput | readonly MessageDesignInput[]) => registerMessageDesigns(owner, input),
		resolve: (customType: string) => resolveMessageDesignSelection(customType),
	});
	// A card style is one value on the host's own `Card style` line, so the surface also answers which
	// values the host paints there: two owners' styles both appear, in the contract's order.
	const cardStyles: CardStylesSurface = Object.freeze({
		register: (input: CardStyleInput) => registerCardStyle(owner, input),
		resolve: () => resolveCardStyleSelection(),
		lines: () => cardStyleValues(),
	});
	// A transform is one step of the one ordered pass, so the surface carries only the registration:
	// the pass itself is `applyTransforms`, read by the host at frame time.
	const transforms: TransformsSurface = Object.freeze({
		register: (input: TransformInput) => registerTransform(owner, input),
	});
	// The owner's own document, built from the owner declared once above, so a plugin cannot open a
	// second owner's file: `createStoreSurface` takes an owner and this handle has only one. The path
	// is resolved here, when the plugin declares itself, the way every `StoreSurface` resolves it once;
	// no file content is cached, so a handle always reads the file on disk.
	const store = Object.freeze(createStoreSurface(owner));
	return Object.freeze({
		owner,
		contract: CONTRACT_VERSION,
		pages,
		rows,
		sections,
		toolDesigns,
		messageDesigns,
		cardStyles,
		transforms,
		store,
		// The frame request carries no owner: the handles of every plugin in this process ask the one
		// host seam for one process-wide frame, so one frame paints everyone. That is the feature, not
		// a collision: a plugin that asks second still gets its change on screen.
		repaint,
		report: (): OwnerReport => reportOf(owner),
	});
}

/**
 * One owner's diagnostics as a frozen snapshot: a host may paint it and a later
 * registration cannot rewrite what it read. No other owner's registration is
 * copied in, and the name conflicts and unhonoured placements are derived from
 * the live state, so both owners of a collision see the same record as soon as
 * it exists and a problem that is gone stops being reported.
 */
export function reportOf(owner: string): OwnerReport {
	const log = shellRegistry().logs.get(owner);
	const accepted: Record<string, number> = {};
	if (log !== undefined) {
		for (const [surface, count] of log.accepted) accepted[surface] = count;
	}
	const replaced: readonly ReplacedEntry[] = Object.freeze((log?.replaced ?? []).map((entry) => Object.freeze({ ...entry })));
	const refused: readonly RefusedEntry[] = Object.freeze([
		...(log?.refused ?? []).map((entry) => Object.freeze({ ...entry })),
		...pageIssuesOf(owner),
		...rowIssuesOf(owner),
		...sectionIssuesOf(owner),
	]);
	const nameConflicts = Object.freeze(nameConflictsOf(owner).map((conflict) => Object.freeze({ ...conflict })));
	return Object.freeze({ owner, accepted: Object.freeze(accepted), replaced, refused, nameConflicts });
}
