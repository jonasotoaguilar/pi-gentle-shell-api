---
title: 0004 — State only in Symbol.for slots, read at use time
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/plugin-contract.ts
  - src/slot.ts
  - tests/n-copies.test.ts
verified: d06108b
status: draft
---

# 0004. Shared state only in `Symbol.for` slots, read at use time

- **Status:** accepted
- **Date:** 2026-12-11
- **Deciders:** jonasotoaguilar
- **Affects:** every exported function of the package

## Context

Pi evaluates extensions with `moduleCache: false`; inlining makes N copies of the module in
one process (ADR 0001). A module-scope `Map`, counter, timer or cache is therefore N
separate objects. The contract this package ports states the same reason in its header
comment (`reference/b-plugin-contract-pr3248/lib/plugin-contract.ts`): shared state lives in
a `Symbol.for` slot on `globalThis` and is read on every call. The restore-live-rendering
work recorded "two package copies sharing diagnostics" as a residual defect.

## Decision

We will keep **no mutable module-scope state** in any exported path. Everything shared goes
in a `Symbol.for` slot on `globalThis`, and each function **reads the slot when called**,
never at import. Per-load state is reset by the factory, because a slot outlives its load.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Module-scope `Map` with a version check | N copies each hold their own; collisions go unseen. |
| Read the slot once at import | A copy that loads before the host adopts the box caches `undefined` and stays dead all session. |

## Consequences

- **Good:** copies cooperate by construction; S5 is testable by evaluating the module N times.
- **Bad:** a lint-level discipline: a stray module-scope `let` is a bug, so T4 adds a check.
- **Verification:** `tests/n-copies.test.ts` evaluates N fresh copies (and a private `tsc`
  build in a temp directory) and asserts one box, one `set` wrapper, no lost ids,
  first-wins, use-time reads, and no module-scope mutable state or timer in `src/`.
- **Follow-ups:** none; `tests/n-copies.test.ts` enforces the invariant.
