---
title: 0003 — Leaf plugin entry and a separate reader entry
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/plugin-contract.ts
  - reference/b-plugin-contract-pr3248/lib/plugin-order.ts
  - src/index.ts
  - src/reader.ts
  - src/slot.ts
  - tests/entries.test.ts
verified: d06108b
status: draft
---

# 0003. A leaf plugin entry and a separate `./reader` entry

- **Status:** accepted
- **Date:** 2026-12-11
- **Deciders:** jonasotoaguilar
- **Affects:** the package `exports` map, the package's source files, plugin bundle size

## Context

PR #3248's `plugin-contract.ts` mixes the write side (types, the box key) and the read side
(`readContributions`, `guard`, the report). Its `plugin-order.ts` reads a file through
`node:fs` and a host config-home resolver. A plugin only needs the write side, and inlining
the reader into every plugin copies code the plugin never calls.

## Decision

We ship two entries, split into one file per responsibility:

| Entry | Files | Surface |
| --- | --- | --- |
| `.` (plugin side, a leaf) | `src/index.ts`, `src/contribute.ts`, `src/slot.ts`, `src/types.ts` | `CONTRACT_VERSION`, `CONTRIBUTIONS`, `contribute()`, every contract type |
| `./reader` (host side) | `src/reader.ts` | `contributionSlot`, `readContributions`, `readContributionReport`, `setContributionReporter`, `guard`, the same types |

`contribute(contribution)` is `contributionSlot().set(contribution.id, contribution)`, so the
supported write path always enters through box adoption. That is why the plugin entry carries
`src/slot.ts` — the `globalThis` slot, the adoption of a foreign plain `Map`, and the
first-wins `set` wrapper — instead of leaving the slot in `./reader`: the wrapper has to be
installed on `set` before a plugin's first write, or a repeated id cannot be refused at all.
This refines the first draft of this ADR, which put the whole slot in the reader.

`src/slot.ts` is internal to the package. It exports what the reader needs (`stateOf`,
`contributionSlot`) but neither public entry re-exports its internals; the plugin entry
reaches it only through `contribute()`.

The reader keeps the read side: normalize and validate, the issue report and the reporter
sink, `cloneRow`/`copyHeader`, and `guard`. It re-exports `contributionSlot`,
`CONTRACT_VERSION`, `CONTRIBUTIONS` and the types, so a host needs one import.

The pure `parsePluginOrderText` ships; `readPluginOrder` and the config-home resolver stay in
the host. `tests/entries.test.ts` walks the relative `import`/`export ... from` specifiers of
each entry and fails if the plugin entry reaches `reader.ts`, any `node:` module or a bare
package, or if either entry grows a runtime export the split did not name.

## Alternatives considered

| Option | Why not |
| --- | --- |
| One entry | Every plugin inlines the reader; the `node:fs` import would break the leaf rule. |
| Two entries, the slot only in `./reader` | First-wins would start only after the host's first read, so a plugin could overwrite another's id before that point with nothing recorded. |
| Ship `readPluginOrder` | Couples the package to a host path convention. |

## Consequences

- **Good:** smaller plugin bundles; the leaf rule is checkable from the sources.
- **Bad:** the split is a judgment about which functions a plugin may need; a wrong cut forces a minor bump. The plugin entry carries adoption code it never calls directly.
- **Follow-ups:** T3 delivered this split; open questions O1 to O3 remain. Open question O6 is closed for the `contribute()` path (see [the contribution contract](../features/contribution-contract/README.md)); a writer that puts a bare `Map` under the symbol and calls its own `set` before adoption remains a documented limit.
