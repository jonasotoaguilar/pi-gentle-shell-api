---
title: 0003 — Leaf plugin entry and a separate reader entry
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/plugin-contract.ts
  - reference/b-plugin-contract-pr3248/lib/plugin-order.ts
verified: 2fa5461
status: draft
---

# 0003. A leaf plugin entry and a separate `./reader` entry

- **Status:** proposed
- **Date:** 2026-12-11
- **Deciders:** jonasotoaguilar (to confirm)
- **Affects:** the package `exports` map, plugin bundle size

## Context

PR #3248's `plugin-contract.ts` mixes the write side (types, the box key) and the read side
(`readContributions`, `guard`, the report). Its `plugin-order.ts` reads a file through
`node:fs` and a host config-home resolver. A plugin only needs the write side, and inlining
the reader into every plugin copies code the plugin never calls.

## Decision

We propose two entries: `.` (plugin side, a leaf) and `./reader` (host side, the slot, the
read, the guard and the report). The pure `parsePluginOrderText` ships; `readPluginOrder`
and the config-home resolver stay in the host. A test fails the build if the plugin entry
imports the reader or any `node:` module.

## Alternatives considered

| Option | Why not |
| --- | --- |
| One entry | Every plugin inlines the reader; the `node:fs` import would break the leaf rule. |
| Ship `readPluginOrder` | Couples the package to a host path convention. |

## Consequences

- **Good:** smaller plugin bundles; the leaf rule is checkable.
- **Bad:** the split is a judgment about which functions a plugin may need; a wrong cut forces a minor bump.
- **Follow-ups:** T3; open questions O1 to O3.
