---
title: 0002 — PR #3248's collision rules plus a forwarder to the host's seams
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/plugin-contract.ts
verified: 2fa5461
status: draft
---

# 0002. Encode PR #3248's collision rules and forward to the host's own seams

- **Status:** accepted
- **Date:** 2026-12-11
- **Deciders:** jonasotoaguilar
- **Affects:** the contribution contract, the forwarder

## Context

Two designs are on the table and they disagree (L6):

- **The contract of Gentle Shell PR #3248** (`gentle-pi.contributions/v1`): namespaced
  `owner.name` ids, `duplicate-id` refusal, declared order, fail-closed reads. **Closed
  unmerged** on 2026-11-21. Neither the repository `main` (`e4f8a4b29`) nor the installed
  v5.3.0 reads its box.
- **The seams the installed host exposes itself** (`lib/shell-sidebar.ts`): the sidebar
  state stored on the TUI under `Symbol.for("gentle-pi.experimental-sidebar.state")` with a
  `parts: Map<string, SidebarRail>`, plus the customize row providers. A plugin can write
  there today, but a plain `parts.set` replaces in place, so two plugins using the same key
  overwrite each other and nothing records it.

## Decision

We will encode **PR #3248's collision rules** as the package's protocol (`gentle-pi.contributions/v1`,
`owner.name` ids, `duplicate-id` refusal, declared order, fail-closed reads) and add a
**forwarder** that registers accepted contributions through the seams the installed host
exposes, so plugins written against this package appear in the host that is installed now.
The host seam's replace behaviour never overrides the protocol's refusal: only
contributions that passed validation are forwarded.

The exact seam shapes are read from the installed Gentle Shell at the start of T6; they are
not copied into this repository.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Only the PR as written | Nothing in an installed host reads the box, so a plugin would register into the void. |
| Only write directly into the host seams, per plugin | Every plugin carries its own copy of the plumbing, which drifts; a plain `set` replaces in place, so two plugins overwrite each other with nothing recorded. |

## Consequences

- **Good:** collisions are refused and reported; the package has a consumer on day one.
- **Bad:** the package now owns two vocabularies and a mapping between them; if upstream later merges a different contract, v1 here may need a v2.
- **Follow-ups:** O1 (where the forwarder lives) and asking upstream why #3248 was closed, before freezing v1.
