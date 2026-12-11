---
title: 0002 — PR #3248's collision rules plus a forwarder to a seam this package defines
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/plugin-contract.ts
  - odd/tasks/shell-contract-package.md
verified: 6cbf5bb
status: draft
---

# 0002. Encode PR #3248's collision rules and forward through a seam this package defines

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
- **The seams the installed host happens to expose** (`lib/shell-sidebar.ts`): the sidebar
  state stored on the TUI under `Symbol.for("gentle-pi.experimental-sidebar.state")` with a
  `parts: Map<string, SidebarRail>`, plus the customize row providers. A plugin can write
  there today, but a plain `parts.set` replaces in place, so two plugins using the same key
  overwrite each other and nothing records it — and T6 found the host draws none of those
  keys except the four core ones, and reads the customize rows from a local array, so
  neither is an additive seam a plugin could rely on.

## Decision

We will encode **PR #3248's collision rules** as the package's protocol (`gentle-pi.contributions/v1`,
`owner.name` ids, `duplicate-id` refusal, declared order, fail-closed reads) and add a
**forwarder** — `forwardToShellApi` in its own entry, `./forward` — that drives a
**minimal additive seam the package defines** (`ShellSeams`: `addRows` and
`addSidebarSection`), so a host that implements the seam shows every contribution written
against this package, in the owner's declared order.

The verified state of the installed Gentle Shell (5.3.0) rules out the earlier
assumption that the host already offers an additive seam:

- There is no additive customize-row seam. Rows are built in a local array inside the
  `/gentle:customize` command, and nothing reads
  `Symbol.for("gentle-pi.contributions/v1")`.
- The sidebar state on the TUI (`Symbol.for("gentle-pi.experimental-sidebar.state")`,
  `parts: Map<string, SidebarRail>`) paints only the fixed keys `todo`, `jobs`, `agents`
  and `footer`. Any other key is stored and never drawn; reusing one of those four would
  replace a core section, which S8 forbids. A duplicate key in that map is silently
  replaced.

Owner decision (2026-12-11, O1): the forwarder is an **exported pure function in its own
entry in this package**, not code inside Gentle Shell. The package therefore defines the
seam interface, the host implements it, and the forwarder is tested with fake seams. The
host seam's replace behaviour never overrides the protocol's refusal: only contributions
that passed validation are forwarded, each id at most once.

It is documented plainly, and must stay documented, that **no installed host implements
`ShellSeams` today and a host change is required** before the forwarder has anything to
drive. S9 is reworded accordingly.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Only the PR as written | Nothing in an installed host reads the box, so a plugin would register into the void. |
| Only write directly into the host seams, per plugin | Every plugin carries its own copy of the plumbing, which drifts; a plain `set` replaces in place, so two plugins overwrite each other with nothing recorded. |
| Ship no forwarder and wait for upstream | Leaves the contract with no consumer path and no testable API shape; the interface is exactly what upstream needs to implement. |

## Consequences

- **Good:** collisions are refused and reported; every plugin that speaks this package has
  one additive surface to reach, and the host's side is a small, bounded interface with no
  authority surface (S10).
- **Bad:** **no installed host implements `ShellSeams`, so the forwarder is inert until a
  host change lands.** The package ships a protocol plus a forwarder whose consumer does
  not exist yet; the interface is a proposal, and if upstream shapes it differently this
  vocabulary may need a v2.
- **Risk, recorded:** the gap between "the contract works" and "a plugin appears in Gentle
  Shell" is now a host change, not package work. Nothing in this repository can close it,
  and the forwarder is proven against fake seams only.
- **Follow-ups:** a Gentle Shell change that implements `ShellSeams` (additive customize
  rows and an additive sidebar section); ask upstream why #3248 was closed, before
  freezing v1; keep S9 and the docs saying plainly that a host change is required.
