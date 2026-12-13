---
title: Containers (C4 level 2)
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/**
  - src/**
  - package.json
verified: 3ebad3e
status: draft
---

# Containers

The package has no deployable. Its "containers" are the six entries a consumer imports, the
process-wide slots they share, and the two seam interfaces a host may implement. All six entries
exist: the v1 write side `.` and read side `./reader` (which re-exports the order parser) plus
`./forward`, and the v2 plugin entry `./contract` with its host entries `./adopt` and `./bridge`.
No installed host implements either seam: not `ShellSeams`, which `./forward` drives
([ADR 0002](../adr/0002-collision-rules-from-b-over-a.md)), and not `ShellHost`, which `./adopt`
delivers to.

```mermaid
flowchart LR
    subgraph pkg["pi-gentle-shell-api (published, compiled ESM + .d.ts)"]
        main["Entry . = src/index.ts<br/><i>v1 plugin side: CONTRACT_VERSION, CONTRIBUTIONS, contribute()</i>"]
        contribute["src/contribute.ts<br/><i>contribute() = slot.set(id, contribution)</i>"]
        slot["src/slot.ts (internal)<br/><i>v1 STATE symbol, adopt a foreign Map, first-wins set</i>"]
        types["src/types.ts<br/><i>v1 Contribution and row/sidebar/header/palette types</i>"]
        reader["Entry ./reader = src/reader.ts<br/><i>readContributions, guard, reporter, report</i>"]
        order["src/order.ts<br/><i>pure: parsePluginOrderText</i>"]
        fwd["Entry ./forward = src/forward.ts<br/><i>forwardToShellApi, ShellSeams</i>"]
        contract["Entry ./contract = src/contract/index.ts<br/><i>v2 plugin side: createShellApi({ owner }), rows, sections, pages, designs, card styles, transforms, the owner's store, selections</i>"]
        ctypes["src/contract/types.ts, host.ts<br/><i>registry shapes and the ShellHost seam types</i>"]
        adopt["Entry ./adopt = src/adopt.ts<br/><i>adopt(host), getShellHost(), SHELL_HOST</i>"]
        bridge["Entry ./bridge = src/bridge/index.ts<br/><i>host side: session entry, capture, rail and its rendering, designs, status lines, presence, repaint, config, visibility, bus</i>"]
        store["src/contract/store.ts<br/><i>one JSON file per owner under the config home, reached as shell.store</i>"]
    end
    v1box[("globalThis slot<br/>Symbol.for gentle-pi.contributions/v1")]
    v2slot[("globalThis slot<br/>Symbol.for gentle-pi.shell-api/v2")]
    selslot[("globalThis slot<br/>Symbol.for gentle-pi.shell-api/v2/selections")]
    files[("one JSON file per owner<br/>under the config home")]
    plugin["Plugin dist<br/><i>inlined entry</i>"]
    host["Gentle Shell extension<br/><i>imports ./bridge, ./adopt, ./reader</i>"]
    seams["Host implementation of a seam<br/><i>ShellSeams (v1) or ShellHost (v2)</i>"]
    absent["No installed host implements either seam<br/><i>a host change is required</i>"]
    main --> contribute --> slot
    main --> types
    reader --> slot
    reader --> types
    contract --> ctypes
    contract -->|"register (owner, id)"| v2slot
    adopt -->|"entriesOf"| v2slot
    bridge -->|"projections and bus"| v2slot
    bridge -->|"one reader"| selslot
    bridge --> store
    contract -->|"shell.store"| store
    store -->|"atomic write"| files
    plugin -->|"import { contribute } or createShellApi"| main
    host -->|"import from ./reader"| reader
    host -->|"fs read, then parse"| order
    slot -->|"adopt or create"| v1box
    fwd -->|"readContributions"| reader
    fwd -->|"guarded payloads"| seams
    adopt -->|"keyed registrations"| seams
    host --> fwd
    host --> adopt
    host --> bridge
    seams -.->|"still to build"| absent
```

| Container | Technology | Responsibility | Code | Deployed as |
| --- | --- | --- | --- | --- |
| Entry `.` | TypeScript, ESM | `CONTRACT_VERSION`, `CONTRIBUTIONS`, `contribute()` and the v1 types. A leaf: no `node:` module, no Pi API, no reader. | `src/index.ts` (T3), entering `src/contribute.ts`, `src/slot.ts`, `src/types.ts`; ported from `reference/b-plugin-contract-pr3248/lib/plugin-contract.ts` | inlined into each plugin |
| Entry `./reader` | TypeScript, ESM | `contributionSlot`, `readContributions`, `readContributionReport`, `setContributionReporter`, `guard`, `PLUGINS_SCHEMA`, the order parser and the v1 types. | `src/reader.ts` (T3), over `src/slot.ts`, `src/order.ts` and `src/types.ts` | imported by the host |
| Box (v1) | `Map` on `globalThis` | The single meeting point between module copies, and the first-wins `set` wrapper every write goes through. | `src/slot.ts` (T3), created or adopted on demand by `contributionSlot()` | process memory |
| Types (v1) | TypeScript, erased at runtime | The contribution, row, sidebar, header, palette and report shapes the v1 entries share. | `src/types.ts` (T3) | compiled `.d.ts` only |
| Order parser | TypeScript | Pure parse of `plugins.json` text. The file read stays in the host. | `src/order.ts` (T5), from `reference/b-plugin-contract-pr3248/lib/plugin-order.ts`, re-exported from `./reader` | inside `./reader` |
| Entry `./forward` | TypeScript, ESM | `forwardToShellApi`: forward the contributions that passed validation to the host's additive seam (`addRows`, `addSidebarSection`), guard every plugin callback, report payloads no seam can take, and return a disposer. It defines the seam interface `ShellSeams`; it does not implement it. | `src/forward.ts` (T6), over `src/reader.ts` and the types | imported by the host extension (O1 resolved 2026-12-11); inert until a host implements `ShellSeams` |
| Entry `./contract` | TypeScript, ESM | The v2 write side a plugin declares itself with: `createShellApi({ owner, contract })`, then one surface per capability — `pages`, `rows`, `sections`, `cardStyles`, `transforms`, `toolDesigns`, `messageDesigns` and the owner's own `store` — plus `repaint()` and `report()`. Every registration is `(owner, id)`. No Pi API, no host internals, no reader; the `node:` modules it reaches — `node:fs`, `node:os` and `node:path` — all come through the per-owner store, so a bundle carries the builtins the plugin's own preferences file needs and no host capability. | `src/contract/index.ts`, over `src/contract/{shell,registry,owner,names,pages,rows,sections,card-styles,transforms,tool-designs,message-designs,selections,store,repaint,input,order,types}.ts` | inlined into each plugin |
| Registry (v2) | `Map`s on `globalThis` | The v2 meeting point: entries per surface keyed `JSON.stringify([owner, id])`, a claim count per named surface, and one mutation log per owner. Read at use time, so N inlined copies write into one registry. | `src/contract/registry.ts` | process memory |
| Seam types (v2) | TypeScript, erased at runtime | `ShellHost`, `ShellHostRegistration`, `HostRefusal`, `AdoptResult`: what a host may implement and what it is told when it cannot take a payload. | `src/contract/host.ts`, re-exported by `./contract` and `./adopt` | compiled `.d.ts` only |
| Entry `./adopt` | TypeScript, ESM | `adopt(host)`: deliver every registration the v2 registry holds to the matching `ShellHost` method, one payload at a time, and report each payload that could not reach the host. Reads the v1 box and reports its payloads as `incompatible-contract`; replaces no box and throws at nothing. | `src/adopt.ts`, over `src/contract/host.ts`, `src/contract/registry.ts`, `src/contract/input.ts`, `src/reader.ts` and `src/slot.ts` | imported by the host |
| Entry `./bridge` | TypeScript, ESM (Node builtins allowed) | The host-side half that attaches the contract to Gentle Shell itself: the session entry (`shellApiExtension`, `armShellApi`) and the one order it installs, which begins with the section visibility reader (`installSectionVisibilityOverride`) so the rail and the `Sections` rows answer the same "is this section shown" question, then row capture through `ctx.ui.custom`, the rail backend and its rendering, card-style and tool/message design wiring, the INTEGRATIONS status line, presence, the diagnostics channel, the repaint host half, config resolution, section visibility, row-name rules and the bus adapter. It attaches to the host's extension surface; it does not call `adopt()`. | `src/bridge/index.ts` and its modules (`arm`, `extension`, `capture`, `sidebar`, `sidebar-render`, `section-panel`, `section-pointer`, `card-style-*`, `tool-design-*`, `message-design-*`, `plugin-lines`, `sections-rows`, `sections-preview`, `settings-rows`, `visibility`, `row-names`, `row-labels`, `presence`, `notices`, `repaint`, `config`, `bus`, `host-types`) | imported by the host extension |
| Selection store | `Symbol.for` slot | The one function a host installs with `setSelectionStore(reader)` so every switch in the process — tool designs, message designs, card styles — answers the same user choice. Unset, throwing or answering a non-id reads as "the host's own output" and is reported once per switch. | `src/contract/selections.ts`; the bridge installs `readStoredSelection` from `src/bridge/tool-design-wiring.ts` | process memory |
| Per-owner store | JSON files | One file per owner, `<owner>.json`, in `<configHome>/gentle-shell`; the config home is the injectable option, then `GENTLE_PI_CONFIG_HOME`, then `<home>/.pi/gentle-ai`. Writes are atomic (temp file plus rename in the same directory) and every read goes to the file, so no cache exists. | `src/contract/store.ts`, reached by a plugin as `shell.store` and exported from `./contract` (`createStoreSurface` and the types); `./bridge` imports the same module for its own state | the user's disk |

## Invariants

- No module-scope mutable state in any exported path (S5, [ADR 0004](../adr/0004-state-only-in-symbol-for-slots.md)).
- The plugin entries do not import a host entry (S2, [ADR 0003](../adr/0003-leaf-entry-and-reader-entry.md)). `tests/entries.test.ts` walks the v1 entries' relative imports and fails the run otherwise.
- `./contract` pulls no Pi API, no host internal and no reader; its `node:` modules — `node:fs`, `node:os` and `node:path` — are reached through the per-owner store (`shell.store`), which owns the plugin's own file and nothing else.
- `contribute()` is the supported v1 write path: it enters through box adoption, so first-wins and duplicate recording apply even on the first write in a process.
- `./forward` is additive only: it exposes `addRows` and `addSidebarSection`, nothing the host could use as an authority surface (S10), and it never writes the box or mutates a stored entry.
- Every v2 registration is keyed `(owner, id)` on the versioned slot and read at use time, so a second evaluation of the entry writes into the registry the first one created.
- `adopt()` is a snapshot and a report: it never replaces a box, never rebuilds the registry, and turns every host or payload mistake into a `HostRefusal` instead of an exception.
- Importing `./bridge` registers and arms nothing (`sideEffects: false`); the exported session factory is what installs.
- The tarball ships `dist/` only; `reference/`, `odd/`, `docs/`, `tests/` and `scripts/` stay out (checked by `scripts/release-preflight`, and every `exports` target is a file the packed tarball carries).

## Open questions

- O1 is **resolved** (owner, 2026-12-11): the forwarder is an exported pure function in its own entry here, not code inside Gentle Shell.
- Whether Gentle Shell adopts `ShellSeams` or `ShellHost` is an upstream question, not a task in this repository. The checkout this package was verified against implements neither: its customize rows are built in a local array inside the `/gentle:customize` command, and its sidebar rail paints only the `todo`, `jobs`, `agents` and `footer` parts. That is why `./bridge` attaches through the seams the host does expose (`ctx.ui.custom`, the rail map, `ctx.ui.setStatus`, the tool and message renderer hooks) and why `./adopt` is written against a seam no installed host supplies ([ADR 0002](../adr/0002-collision-rules-from-b-over-a.md)).
