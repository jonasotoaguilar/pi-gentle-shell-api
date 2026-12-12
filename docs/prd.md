---
title: Product requirements
owner: jonasotoaguilar
sources:
  - reference/**
  - src/forward.ts
verified: fcb86fc
status: draft
---

# Product requirements

## Problem

Today there is no shared contract for adding to Gentle Shell's customize panel and
sidebar. A plugin that wants a row either patches `ctx.ui` setters or drives the
host's seams with its own copy of the plumbing. Two plugins that do this can
overwrite each other, and a pasted copy of the plumbing drifts.

Evidence:

- Plugins today gain a row by monkey-patching `ctx.ui.setHeader` and `setWidget`
  instead of asking the host for a supported surface (recorded in the November 2026
  plugin-contract session; PR
  [#3248](https://github.com/Gentleman-Programming/gentle-shell/pull/3248)).
- Driving the host's seams directly replaces in place on a repeated key, so a second
  plugin silently takes over the first plugin's row and nothing records it.
- The contribution contract that refuses a repeated id was written and reviewed, then
  its PR was closed unmerged on 2026-11-21 and **no installed host reads its box**.

> Inferred: the closure reason is unknown; nothing in the PR thread states it.

## Users

| User | Needs |
| --- | --- |
| Plugin author | Add rows or a sidebar section with a few lines, no host dependency, no collision with other plugins. |
| Plugin owner (the person who installs several plugins) | Order plugins, and see why one was refused. |
| Host maintainer | A bounded surface plugins can reach, with no authority surface exposed. |

## Goals

1. A plugin consumes the contract as a devDependency and publishes with `dependencies: {}` (S1).
2. Two plugins that each inline their own copy never collide (S4, S5).
3. A bad contribution is skipped and reported, never an exception in the host (S6).
4. A host can show contributions through one small additive seam the package defines (`ShellSeams`: `addRows`, `addSidebarSection`), so the protocol is not tied to one host build. **No installed host exposes that seam yet**: the forwarder ships and is tested with fake seams, and a Gentle Shell change is required (S9, reworded).

## Non-goals

- Replacing core panel keys, or a numeric priority scheme (S8).
- Exposing any authority surface: review, permission modes, YOLO/RDD, model routing and the rest of the list in S10.
- Implementing rendering. The package is protocol; rendering stays in the host.

## Requirements

The numbered requirements are the specs `S1` to `S12` in
[`odd/tasks/shell-api-package.md`](../odd/tasks/shell-api-package.md). That
file is the single source; this document does not copy them.

## Success measures

TBD (owner: jonasotoaguilar). No number is invented here. Candidates to decide: the
packed-artifact test passes on every supported Node version, and at least one real
plugin adopts the package.

## Risks

| Risk | Why it matters | Mitigation |
| --- | --- | --- |
| No host reads the box, and no installed host exposes an additive seam either | The package could ship with no consumer, and its forwarder would be inert | `./forward` defines `ShellSeams` and is tested with fake seams; a Gentle Shell change is required to implement it (S9 reworded, [ADR 0002](adr/0002-collision-rules-from-b-over-a.md)) |
| N inlined copies each hold state | Duplicated timers or caches | S5, [ADR 0004](adr/0004-state-only-in-symbol-for-slots.md) |
| The PR #3248 contract was closed unmerged | Its semantics may have been rejected for a reason we do not know | Ask upstream before freezing v1 (open question) |
| The npm name may be taken | Publication blocked | Resolved: the package is published as `pi-gentle-shell-api`, `latest` at `0.1.0`; the earlier name `pi-gentle-shell-contract` is unpublished and stays that way (O5). |

## Open questions

- Why was PR #3248 closed? (TBD, owner: jonasotoaguilar)
- O1 to O5 in the feature document.
