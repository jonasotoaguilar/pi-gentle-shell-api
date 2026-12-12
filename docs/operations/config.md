---
title: Configuration
owner: jonasotoaguilar
sources:
  - package.json
  - src/index.ts
  - src/contract/index.ts
  - src/contract/store.ts
  - src/adopt.ts
  - src/bridge/index.ts
  - src/bridge/config.ts
  - src/bridge/tool-design-wiring.ts
  - src/reader.ts
  - src/forward.ts
  - src/order.ts
verified: 5accd3f
status: draft
---

# Configuration

The v1 entries read **no environment variable and no file**. The v2 entries resolve one config home
and keep their own state under it, in one JSON file per owner; nothing else is read. Everything below
is how a consumer wires it.

## Entries

| Import | Side | Contents |
| --- | --- | --- |
| `pi-gentle-shell-api` | Plugin (a leaf) | The v1 write side: `CONTRACT_VERSION`, `CONTRIBUTIONS`, `contribute()` and the types. |
| `pi-gentle-shell-api/contract` | Plugin | The v2 write side: `createShellApi({ owner, contract })`, the surfaces (`pages`, `rows`, `sections`, `cardStyles`, `transforms`, `toolDesigns`, `messageDesigns`), the owner's own `store` (one file per owner, described below), `repaint`, `report`, the resolvers a host echoes (`buildRows`, `renderSections`, `resolvePages`, `cardStyleValues`, `cardStylePreview`, `applyTransforms`, `toolDesignLines`, `messageDesignLines`), the selection seam (`setSelectionStore`, `selectionProblems`) and the `ShellHost` types. It reaches no Pi API and no host internal; its `node:` modules (`node:fs`, `node:os`, `node:path`) come from the per-owner store, for the owner's own file. |
| `pi-gentle-shell-api/adopt` | Host | `adopt(host)`, `getShellHost()`, `SHELL_HOST` and the seam types: what a host implements and what it is told when it cannot take a payload. |
| `pi-gentle-shell-api/bridge` | Host | The code that attaches the contract to Gentle Shell: `shellApiExtension` (the session entry), `armShellApi`, capture, the rail backend and its rendering, card styles, tool and message designs, the INTEGRATIONS line, presence, notices, the repaint host half, config resolution, section visibility, row names, the bus adapter and settings rows. |
| `pi-gentle-shell-api/reader` | Host | The v1 read side: `contributionSlot`, `readContributions`, `readContributionReport`, `setContributionReporter`, `guard`, `PLUGINS_SCHEMA`, `parsePluginOrderText`, `parsePluginOrderFile` and the types. |
| `pi-gentle-shell-api/forward` | Host | `forwardToShellApi` and the `ShellSeams` interface a host implements. |

`package.json` declares `engines.node >=22.18.0`, `sideEffects: false` and `dependencies: {}`. A plugin lists the package under `devDependencies` and bundles it; its published `package.json` keeps `dependencies: {}`.

## The shared boxes

Four versioned `Symbol.for` slots, each read at use time, plus the v1 reporter kept on the box's own
state:

| Item | Value |
| --- | --- |
| v1 box | `globalThis[Symbol.for("gentle-pi.contributions/v1")]`, a `Map<string, Contribution>`; version `1` |
| v1 reporter | `setContributionReporter(fn)`; unset by default, so a read writes nothing to stdout |
| v2 registry | `globalThis[Symbol.for("gentle-pi.shell-api/v2")]`: one entry `Map` per surface keyed `JSON.stringify([owner, id])`, a claim count per named surface, one mutation log per owner; version `2` |
| v2 selection store | `globalThis[Symbol.for("gentle-pi.shell-api/v2/selections")]`: the one reader a host installs with `setSelectionStore(reader)` and the deduplicated failures of reading it |
| v2 host | `globalThis[Symbol.for("gentle-pi.shell-api/v2/host")]`: the host attached by `adopt()`, read by `getShellHost()` |

## Where the v2 state lives

The `./contract` entry reads nothing on import; the store is `src/contract/store.ts`, reached by a plugin through
`shell.store` (its own owner's file) and exported from `./contract` as `createStoreSurface` plus the types.
`./bridge` imports the same module for its own state.

| Item | Value |
| --- | --- |
| Config home | The injectable `configHome` option, else `GENTLE_PI_CONFIG_HOME` (only the empty string counts as unset), else `<home>/.pi/gentle-ai` |
| Directory | `<configHome>/gentle-shell` |
| File | `<owner>.json`, one per owner; the owner is validated (no separator, no `..`, lowercase letters, digits, `.`, `-`, `_`, at most 64 characters) before any path is built, so no owner can address another owner's file |
| Document | `{ "schemaVersion": 1, "values": { … } }`; `values` is an envelope, so an owner's key can never collide with `schemaVersion` |
| Write | Serialise first, then write a temp file in the same directory and rename it; last writer wins between processes, and no lock file is taken |
| Read | The file on every call, never a cache. A document this module cannot use (`invalid-json`, `not-an-object`, `unsupported-schema-version`, `unreadable`) is reported through `problems()` and the caller's fallback answers instead |

The bridge's own state uses the same store under the owner `gentle-shell-bridge`, so it lives in
`<configHome>/gentle-shell/gentle-shell-bridge.json` and holds three keys:

| Key | What it holds |
| --- | --- |
| `sections` | `{ "[\"<owner>\",\"<sectionId>\"]": boolean }`: one flag per section, the `(owner, id)` pair encoded with `JSON.stringify`, so a section key can contain any character |
| `collapsed` | the same encoding, one flag per section: whether its body is collapsed |
| `selections` | one document, one map per switch space: `{ "tool": { <line>: <designId> }, "message": { <line>: <designId> }, "card-style": { "$": <designId> } }`. It is written by `writeStoredSelection` and read by `readStoredSelection`, which `installToolDesignSelectionStore()` installs as the contract's one selection reader |

A card style is one value, not one value per line, so its space holds the single key `$` and any
switch key the contract asks with reads that one entry back. The host's own words for "no design
chosen", `native` and `default`, read as no selection on every space and are not reported.

## Declared order (`plugins.json`)

The **host** reads the file; the package only parses the text.

```json
{ "schema": "gentle-pi.plugins/v1", "order": ["owner-a", "owner-b"] }
```

Exactly those two keys; owners only, never ids. Anything else reads as no order, with a reason (`not-json`, `wrong-schema`, `wrong-shape`), never an exception and never a rewrite.
