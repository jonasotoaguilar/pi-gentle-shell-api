---
title: Identity and collisions
owner: jonasotoaguilar
sources:
  - src/types.ts
  - src/slot.ts
  - src/forward.ts
verified: 0c9dc71
status: draft
---

# Identity and collisions

Why this document exists: `0.1.1` keys contributions by a bare `id` and has no policy for the
names a human reads. The original shell API in `odd-worktree` keys by a bare `id` too, protects
its own lines with a hardcoded list, and leaves every visible name (`section.title`,
`row.label`, `category`, store file) unguarded. Both are wrong in the same way: identity is
inferred and visible names have no owner.

## The model

**An owner is declared once and travels with every registration.**

```ts
const shell = createShellApi({ owner: "pi-odd-workspace", contract: 2 });
```

`owner` is a stable, reverse-DNS-ish string chosen by the plugin. The library never infers it:
not from the call stack, not from the nearest `package.json`, not from the bundle path. The
plugin is inlined into a bundle, so a stack frame is not an identity; a string the plugin writes
once is.

**Every key is `(owner, key)`.**

| Namespace | Keys | What a collision means |
| --- | --- | --- |
| keyed | row provider `id`, section `id`, card style `id`, transform `id`, tool/message design `id`, page `id`, store key | the same owner re-registering his own entry: **replaced in place**, position kept, recorded as `replaced` |
| join point | tool design `line`, tool design `tool`, message design `customType`, host page name | several owners contribute to one switch on purpose: a **feature**, not a collision; the value labels inside it are what must be unique |
| named | section `title`, row provider `name`, row `label`, design `label`, page `title`, `choice.value` | two owners would print the same words to a human: **disambiguated with the owner and reported** |

Nothing is merged silently and nothing is dropped silently. Each dimension below states the one
policy that applies to it.

## One rule for visible names

When two different owners produce the same visible name on the same surface, the library keeps
both entries and renders the later one with a deterministic disambiguator derived from its owner
(`Worktrees`, then `Worktrees · comments`), recording a `name-conflict`. Rationale:

- refusing the second registration deletes a working feature from the user's shell because of a
  string clash;
- silently keeping enough duplicates is what the original does today with section titles;
- renaming with an ordinal (`music 2`) is what the original does for toggle labels only, and it
  hides the cause.

The disambiguator is derived from the owner, so it is stable across reloads and it names the
culprit. The plugin can override the visible text explicitly (`titleSuffix`) when it wants to
control it. The same owner never gets a suffix: he is updating his own entry.

## Policy per dimension

| Dimension | Class | Policy |
| --- | --- | --- |
| row provider `id` | keyed | `(owner, id)` replaced in place, reported |
| row provider `name` (INTEGRATIONS line) | named | unique per shell; conflict → disambiguated + reported |
| page `id` / page `title` | keyed / named | pages are owned: `(owner, id)`. Same title from two owners → two pages, disambiguated |
| rows joining a page | join point | explicit `join: { owner, id }`; never "whatever page happens to share the string". Unknown target → `unresolved-join` and the rows are not drawn into a stranger's page |
| host page `Tools` | join point | the host declares its pages; `host: "Tools"` is the only way into one, and it never creates one |
| row `label` | named | may repeat across owners (it is UI text); identity stays `(owner, id)`, so two rows never merge, and the conflict is reported |
| `choice.setting` | keyed | `(owner, setting)`. Two owners can never share a setting; coalescing into one host line happens only inside one owner + one setting |
| `choice.value` | named, per line | must be unique per line across owners; a second owner claiming the same value label is refused and reported (two values reading the same on one switch is unusable) |
| section `id` | keyed | `(owner, id)` replaced in place, reported |
| section `title` | named | disambiguated + reported (two cards with the same heading is the damage) |
| section `rowLabel` | named | shape-checked, then the same disambiguation; derived labels never collide because derivation runs over the whole build |
| section `lines`/`meta` output | - | content, not identity; identical bodies are legitimate |
| card style `id` / `label` | keyed / named | id replaced; label must be unique across owners, conflict → refused + reported (a card style label is a value on one line) |
| transform `id` | keyed | replaced in place, reported |
| tool design `(line, scope, id)` | keyed | replaced, reported (the original already reports here) |
| tool design `label` | named, per line | a second owner using the same label on one line is refused + reported |
| tool design `tool` | join point | one unscoped design per tool; scoped designs coexist |
| message design `(customType, id)` | keyed | replaced, reported |
| message design `customType` / `types` | join point | one design line owns a type; a second **line** claiming it is refused + reported |
| message design `label` | named, per line | the label *is* the value on the switch: unique per line, else refused + reported |
| store file | keyed | one file per owner: `<configHome>/gentle-shell/<owner>.json`. An owner string is validated (no separators, no traversal) so it can never address another owner's file |
| store key | keyed | owner-local by construction; same key re-set by the same owner overwrites |
| order ties | - | always `(order, owner, id)`; load order never decides |
| `categoryPlacement` | join point | applies only to a page the owner just defined; joining an existing page keeps its position, and asking for both is refused + reported |

`refused` always means: the registration does not happen, the shell does not break, and the
reason lands in the diagnostics report and on the plugin's own line. A refused registration is
never a silent no-op.

## Diagnostics

One record per owner, built by the same boundary every registration passes through:

- `accepted` per surface, `replaced` ids, `refused` reasons, `name-conflicts` with both owners,
  `unresolved-joins`;
- the report is readable from the library (`shell.report()`), and each host decides how to show
  it: the original paints a `degraded` INTEGRATIONS line, and that is a host concern.

## Surface

```ts
const shell = createShellApi({ owner, contract: 2 });

shell.rows.register({ id, name?, page, order?, placement?, rows(ctx) }): () => void
shell.pages.define({ id, title, order?, categoryPlacement? }): () => void
shell.sections.register({ id, title, rowLabel?, defaultVisible?, order?, placement?, lines(ctx), meta?(ctx) }): () => void
shell.cardStyles.register({ id, label, frame }): () => void
shell.transforms.register({ id, order?, transform }): () => void
shell.toolDesigns.register(design | readonly design[]): () => void
shell.toolDesigns.resolve(tool, args?): ToolDesignSelection
shell.messageDesigns.register(design | readonly design[]): () => void
shell.store.get(key, fallback) / shell.store.set(key, value)
shell.repaint(): RepaintResult
shell.report(): OwnerReport
```

`rows(ctx)` is lazy on purpose: the host rebuilds the panel, so a static array cannot reflect
state. `page` is the union `{ own: { id, title } } | { join: { owner, id } } | { host: string }`.

## What stays outside the package

The library is inlined into each plugin's bundle. It cannot patch the host, so it cannot own:

- session arming, the presence gate, the widget capture (`Array.prototype.map` swap), the
  customize-row provider registry, sidebar rail interception, hover-slot claiming, card-style
  wiring, tool/message renderer adoption, `setStatus` painting, filesystem attribution.

Those live behind one seam the host implements:

```ts
interface ShellHost {
  addRows?(owner: string, page: PageRef, rows: readonly Row[]): () => void;
  addSection?(owner: string, section: SectionDescriptor): () => void;
  addCardStyle?(owner: string, style: CardStyle): () => void;
  addTransform?(owner: string, transform: Transform): () => void;
  bindToolRenderer?(owner: string, resolve: ToolResolver): () => void;
  adoptMessageRenderer?(owner: string, design: MessageDesign): () => void;
  repaint(): boolean;
  store?: StoreBackend;
}
```

`adopt(shell, host)` lives in the package's `./adopt` entry so the plugins and the host agree on
one shape. A host that implements no seam loses nothing but the features it does not support, and
the report says which payloads went unsupported.

## Migration

| From | To |
| --- | --- |
| `0.1.1` `contribute({ id, owner, contract, rows, sidebar, palette, header })` | `createShellApi({ owner })` + `shell.rows.register(...)` / `shell.sections.register(...)` |
| `0.1.1` `sidebar: { key, bottom, rail: { render(width) } }` | `shell.sections.register({ id, title, placement: { after: "agents" }, lines(ctx) })` the host renders |
| `0.1.1` `palette` / `header` | dropped: no host consumes them, so they ship nothing |
| original `api.registerRows(provider)` | `shell.rows.register(provider)` with `id`, `page`, `rows(ctx)` |
| original `api.createStore(pluginId)` | `shell.store` (owner already declared) |
| original `api.requestRepaint()` | `shell.repaint()` |
| original bare `id` identity | `(owner, id)`; the prefix disappears from ids |

The `gentle-pi.contributions/v1` box stays readable for one major so nothing breaks in silence;
The earlier package `pi-gentle-shell-contract` (`0.0.0-stage`, `0.1.0`, `0.1.1`) was unpublished by
the owner, so there is nothing to deprecate: this package starts at `0.1.0` under its new name.

## Open risks

- The disambiguator is derived from `owner`; two owners differing only in case or separators can
  still read similarly. The owner string is validated to one canonical form to keep it stable.
- `unresolved-join` keeps rows out of a page until the target exists. If the target never
  registers, those rows never appear; the report says so instead of guessing a page.
- Host-side coalescing of `choice` rows is modelled from the original's fake host, not observed
  in this repository. The library must not depend on coalescing for correctness.
