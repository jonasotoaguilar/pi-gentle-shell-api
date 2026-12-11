---
title: Glossary
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/plugin-contract.ts
  - reference/b-plugin-contract-pr3248/lib/plugin-order.ts
verified: 6cbf5bb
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
| **Forwarder** | Code that takes accepted contributions and registers them through the seams the installed host exposes itself (`lib/shell-sidebar.ts`: the sidebar rail map and the customize row providers), so the host shows them. |
| **Guard** | The wrapper that turns a throwing or rejecting plugin callback into a fallback value plus a report. |
| **Host** | Gentle Shell. It reads the box and paints. It owns file reads, including `plugins.json`. |
| **Leaf** | A module with no filesystem, no Pi API and no host internals. The plugin-side entry must be one. |
| **Owner** | The id prefix and the `owner` field of a contribution; the unit `plugins.json` orders. |
| **Reader** | The host-side half: `contributionSlot`, `readContributions`, `guard`, the report. Shipped as `./reader`. |
| **Seam** | A hook the installed host exposes: the customize row providers and the sidebar rail map. |
| **Slot** | A `Symbol.for` key on `globalThis` holding state shared across module copies. |
