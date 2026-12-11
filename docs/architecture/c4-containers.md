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
the process-wide slot they share. Names below are **planned** (tasks T2 to T6); none
exists in `src/` yet.

```mermaid
flowchart LR
    subgraph pkg["pi-shell-contract (published, compiled ESM + .d.ts)"]
        main["Entry .<br/><i>plugin side: types, constants, contribute()</i>"]
        reader["Entry ./reader<br/><i>host side: slot, readContributions, guard, report</i>"]
        order["Order parser<br/><i>pure: parsePluginOrderText</i>"]
        fwd["Entry ./forward (O1)<br/><i>forwardToShellApi</i>"]
    end
    slot[("globalThis slot<br/>Symbol.for gentle-pi.contributions/v1")]
    plugin["Plugin dist<br/><i>inlined main</i>"]
    host["Gentle Shell extension<br/><i>calls reader, reads plugins.json</i>"]
    seams["Host seams<br/><i>customize row providers, sidebar rail map</i>"]
    plugin -->|"set(id, contribution)"| slot
    host -->|"readContributions(order)"| slot
    host --> reader
    host -->|"fs read, then parse"| order
    reader --> slot
    fwd -->|"accepted contributions"| seams
    host --> fwd
```

| Container | Technology | Responsibility | Code | Deployed as |
| --- | --- | --- | --- | --- |
| Entry `.` | TypeScript, ESM | Types, `CONTRACT_VERSION`, `CONTRIBUTIONS`, `contribute()`. A leaf: no fs, no Pi API. | `src/` (T2, T3), ported from `reference/b-plugin-contract-pr3248/lib/plugin-contract.ts` | inlined into each plugin |
| Entry `./reader` | TypeScript, ESM | `contributionSlot`, `readContributions`, `guard`, reporter, report. | `src/` (T3) | imported by the host |
| Order parser | TypeScript | Pure parse of `plugins.json` text. The file read stays in the host. | `src/` (T5), from `reference/b-plugin-contract-pr3248/lib/plugin-order.ts` | in `./reader` |
| Entry `./forward` | TypeScript | Forward accepted contributions to the host's own seams. | `src/` (T6), against the seams the installed Gentle Shell exposes in `lib/shell-sidebar.ts` | imported by the host extension (O1) |
| Slot | `Map` on `globalThis` | The single meeting point between module copies. | created on demand by `contributionSlot()` | process memory |

## Invariants

- No module-scope mutable state in any exported path (S5, [ADR 0004](../adr/0004-state-only-in-symbol-for-slots.md)).
- The plugin entry does not import the reader (S2, [ADR 0003](../adr/0003-leaf-entry-and-reader-entry.md)).
- The tarball ships `dist/` only; `reference/`, `odd/`, `docs/`, `tests/` and `scripts/` stay out (checked by `scripts/release-preflight`).

## Open questions

- O1: does `./forward` ship in this package or in the host extension? Recommended: here, as a pure function. TBD (owner: jonasotoaguilar).
