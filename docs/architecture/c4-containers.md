---
title: Containers (C4 level 2)
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/**
  - odd/tasks/shell-contract-package.md
verified: 6cbf5bb
status: draft
---

# Containers

The package has no deployable. Its "containers" are the entries a consumer imports and
the process-wide slot they share, plus the seam interface a host must implement. All three
entries exist: `.` and `./reader` (T2, T3), the order parser re-exported from `./reader`
(T5) and `./forward` (T6). No installed host implements the seam `./forward` drives yet
(see [ADR 0002](../adr/0002-collision-rules-from-b-over-a.md)).

```mermaid
flowchart LR
    subgraph pkg["pi-shell-contract (published, compiled ESM + .d.ts)"]
        main["Entry . = src/index.ts<br/><i>plugin side: CONTRACT_VERSION, CONTRIBUTIONS, contribute()</i>"]
        contribute["src/contribute.ts<br/><i>contribute() = slot.set(id, contribution)</i>"]
        slot["src/slot.ts (internal)<br/><i>STATE symbol, adopt a foreign Map, first-wins set</i>"]
        types["src/types.ts<br/><i>Contribution and row/sidebar/header/palette types</i>"]
        reader["Entry ./reader = src/reader.ts<br/><i>readContributions, guard, reporter, report</i>"]
        order["src/order.ts<br/><i>pure: parsePluginOrderText</i>"]
        fwd["Entry ./forward = src/forward.ts<br/><i>forwardToShellApi</i>"]
    end
    slotmap[("globalThis slot<br/>Symbol.for gentle-pi.contributions/v1")]
    plugin["Plugin dist<br/><i>inlined entry .</i>"]
    host["Gentle Shell extension<br/><i>calls ./reader, reads plugins.json</i>"]
    seams["Host implementation of ShellSeams<br/><i>addRows, addSidebarSection</i>"]
    absent["No installed host implements ShellSeams<br/><i>a host change is required</i>"]
    main --> contribute --> slot
    main --> types
    reader --> slot
    reader --> types
    plugin -->|"import { contribute }"| main
    host -->|"import from ./reader"| reader
    host -->|"fs read, then parse"| order
    slot -->|"adopt or create"| slotmap
    fwd -->|"readContributions"| reader
    fwd -->|"guarded payloads"| seams
    host --> fwd
    seams -.->|"still to build"| absent
```

| Container | Technology | Responsibility | Code | Deployed as |
| --- | --- | --- | --- | --- |
| Entry `.` | TypeScript, ESM | `CONTRACT_VERSION`, `CONTRIBUTIONS`, `contribute()` and the types. A leaf: no `node:` module, no Pi API, no reader. | `src/index.ts` (T3), entering `src/contribute.ts`, `src/slot.ts`, `src/types.ts`; ported from `reference/b-plugin-contract-pr3248/lib/plugin-contract.ts` | inlined into each plugin |
| Entry `./reader` | TypeScript, ESM | `contributionSlot`, `readContributions`, `readContributionReport`, `setContributionReporter`, `guard`, the types. | `src/reader.ts` (T3), over `src/slot.ts` and `src/types.ts` | imported by the host |
| Box | `Map` on `globalThis` | The single meeting point between module copies, and the first-wins `set` wrapper every write goes through. | `src/slot.ts` (T3), created or adopted on demand by `contributionSlot()` | process memory |
| Types | TypeScript, erased at runtime | The contribution, row, sidebar, header, palette and report shapes both entries share. | `src/types.ts` (T3) | compiled `.d.ts` only |
| Order parser | TypeScript | Pure parse of `plugins.json` text. The file read stays in the host. | `src/order.ts` (T5), from `reference/b-plugin-contract-pr3248/lib/plugin-order.ts`, re-exported from `./reader` | inside `./reader` |
| Entry `./forward` | TypeScript, ESM | `forwardToShellApi`: forward the contributions that passed validation to the host's additive seam (`addRows`, `addSidebarSection`), guard every plugin callback, report payloads no seam can take, and return a disposer. It defines the seam interface `ShellSeams`; it does not implement it. | `src/forward.ts` (T6), over `src/reader.ts` and the types | imported by the host extension (O1 resolved 2026-12-11); inert until a host implements `ShellSeams` |

## Invariants

- No module-scope mutable state in any exported path (S5, [ADR 0004](../adr/0004-state-only-in-symbol-for-slots.md)).
- The plugin entry does not import the reader (S2, [ADR 0003](../adr/0003-leaf-entry-and-reader-entry.md)). `tests/entries.test.ts` walks both entries' relative imports and fails the run otherwise.
- `contribute()` is the supported write path: it enters through box adoption, so first-wins and duplicate recording apply even on the first write in a process.
- `./forward` is additive only: it exposes `addRows` and `addSidebarSection`, nothing the host could use as an authority surface (S10), and it never writes the box or mutates a stored entry.
- The tarball ships `dist/` only; `reference/`, `odd/`, `docs/`, `tests/` and `scripts/` stay out (checked by `scripts/release-preflight`).

## Open questions

- O1 is **resolved** (owner, 2026-12-11): the forwarder is an exported pure function in its own entry here, not code inside Gentle Shell.
- Whether Gentle Shell adopts `ShellSeams` is an upstream question, not a task in this repository: every installed host still builds customize rows in a local array and its sidebar rail paints only the core keys, so nothing reads this seam today ([ADR 0002](../adr/0002-collision-rules-from-b-over-a.md)).
