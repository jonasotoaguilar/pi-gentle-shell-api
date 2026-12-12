---
title: Glossary
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/plugin-contract.ts
  - reference/b-plugin-contract-pr3248/lib/plugin-order.ts
  - src/types.ts
  - src/order.ts
  - src/forward.ts
verified: fcb86fc
status: draft
---

# Glossary

| Term | Meaning |
| --- | --- |
| **PR #3248** | The contribution contract proposed for Gentle Shell in PR #3248: box `gentle-pi.contributions/v1`, `owner.name` ids, `duplicate-id` refusal, declared order, fail-closed reads. Closed unmerged on 2026-11-21; no installed host reads its box. Snapshot in `reference/b-plugin-contract-pr3248/`. |
| **Box** | The `Map<string, Contribution>` stored on `globalThis` under `Symbol.for("gentle-pi.contributions/v1")`. The only place two module instances meet. |
| **Contribution** | One plugin's payload: `id`, `owner`, `contract`, and any of `rows`, `sidebar`, `palette`, `header`. |
| **Contract version** | The integer `1` in `Contribution.contract`. Anything else is skipped as `incompatible-contract`. |
| **Declared order** | The owner list in `plugins.json`, schema `gentle-pi.plugins/v1`. Owners are placed first, in that order. The package parses it purely (`parsePluginOrderText`, `parsePluginOrderFile`, reasons `none`, `not-json`, `wrong-schema`, `wrong-shape`); the host reads the file. |
| **Devdependency, inlined** | The consuming plugin lists this package in `devDependencies`; its build copies the code into `dist/`; the published package declares no dependency on it. |
| **Forwarder** | `forwardToShellApi` in the `./forward` entry: reads every contribution that passed validation, guards its callbacks, calls `addRows`/`addSidebarSection` on the host's seam, reports payloads no seam can take, and returns a disposer. |
| **Guard** | The wrapper that turns a throwing or rejecting plugin callback into a fallback value plus a report. |
| **Host** | Gentle Shell. It reads the box and paints. It owns file reads, including `plugins.json`. |
| **Leaf** | A module with no filesystem, no Pi API and no host internals. The v1 plugin entry `.` is one. The v2 plugin entry `./contract` is not a leaf: it reaches `node:fs`, `node:os` and `node:path` through the owner's own store (`shell.store`) for the plugin's own file, and still nothing of the host's. |
| **Owner** | The id prefix and the `owner` field of a contribution; the unit `plugins.json` orders. |
| **Reader** | The host-side half: `contributionSlot`, `readContributions`, `guard`, the report. Shipped as `./reader`. |
| **Seam** | The additive hook a host implements to receive contributions: `ShellSeams` with `addRows` and `addSidebarSection`, defined in `./forward`. No installed Gentle Shell exposes it (rows are built in a local array inside `/gentle:customize`, and the sidebar rail paints only `todo`, `jobs`, `agents`, `footer`), so a host change is required ([ADR 0002](adr/0002-collision-rules-from-b-over-a.md)). |
| **Slot** | A `Symbol.for` key on `globalThis` holding state shared across module copies. |
