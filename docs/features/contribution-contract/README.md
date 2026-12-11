---
title: Contribution contract
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/plugin-contract.ts
  - reference/b-plugin-contract-pr3248/lib/plugin-order.ts
  - reference/b-plugin-contract-pr3248/docs/plugin-api.md
verified: 6cbf5bb
status: draft
---

# Contribution contract

A plugin adds to Gentle Shell by putting a `Contribution` in one shared `Map`. The host
reads that map at use time, validates every entry, refuses what is wrong with a stable
code, and applies the owner's declared order. This is the contract of
`reference/b-plugin-contract-pr3248/` (Gentle Shell PR #3248), ported to this package,
plus a forwarder to the seams the installed host exposes itself (spec S9).

**Who uses it:** plugin authors (write side) and the Gentle Shell extension that reads
the box (read side).

```mermaid
flowchart LR
    subgraph write["Plugin side — entry . (src/index.ts)"]
        contribute["contribute()<br/>src/contribute.ts"]
        types["Contribution types<br/>src/types.ts"]
        keys["CONTRACT_VERSION, CONTRIBUTIONS<br/>src/index.ts"]
    end
    subgraph read["Host side — entry ./reader (src/reader.ts)"]
        readc["readContributions(order)"]
        normalize["normalize<br/>version, identity, per-slot checks"]
        guard["guard()<br/>callback fallback"]
        report["ContributionReport<br/>skipped, replaced"]
        slot["contributionSlot()<br/>src/slot.ts"]
    end
    order["parsePluginOrderText()<br/>plugins.json text (T5)"]
    fwd["forwardToShellApi() (O1)"]
    contribute -->|"always through adoption"| slot
    readc --> slot
    readc --> normalize --> report
    order --> readc
    readc --> fwd
    guard -.->|"wraps plugin callbacks"| fwd
```

## External dependencies

None at runtime (S2). The host supplies the file read for `plugins.json` and calls the
reader; the forwarder (O1) depends on the seam shapes the installed Gentle Shell exposes
(`lib/shell-sidebar.ts`), which are read at the start of T6 and are not copied into
this repository.

## Rules in one table

| Rule | Where it comes from |
| --- | --- |
| Two entries: `.` is a leaf, `./reader` holds the read side | `src/index.ts`, `src/reader.ts` ([ADR 0003](../../adr/0003-leaf-entry-and-reader-entry.md)) |
| Box key `Symbol.for("gentle-pi.contributions/v1")`, version `1` | `src/slot.ts:CONTRIBUTIONS`, `CONTRACT_VERSION` |
| Id is `<owner>.<name>`, equals the key, owner equals the prefix | `src/reader.ts:validIdentity` |
| A second set for a held id is refused, first wins | `src/slot.ts:prepare` (wraps `set`) |
| A foreign plain `Map` is adopted, not replaced | `src/slot.ts:contributionSlot` |
| `contribute()` is the supported write path and always adopts first | `src/contribute.ts` |
| Eight issue codes, never an exception | `src/types.ts:ContributionIssueCode`, `src/reader.ts:normalize` |
| Owners in `plugins.json` come first; the rest keep insertion order | `src/reader.ts:readContributions`, `parsePluginOrderText` (T5) |
| A throwing or rejecting callback degrades to a fallback | `src/reader.ts:guard` |
| Stored entries are never mutated; a read copies | `src/reader.ts:cloneRow`, `copyHeader` |

## Limits to know before relying on it

- **First-wins starts at adoption, and `contribute()` always adopts.** `prepare()` wraps
  `set` only once the box has been adopted. A plugin that assigns a bare `Map` to the symbol
  and calls its own `set` before that point can still be overwritten by a later bare `set`,
  and nothing records it; that remains the documented limit (pinned by the
  `a bare Map written before adoption` test in `tests/plugin-contract.test.ts`). Open
  question O6 is **closed for the `contribute()` path**: `contribute()` is
  `contributionSlot().set(...)`, so it adopts the box — foreign plain `Map` included —
  before the first write, and the first-wins wrapper is installed even when it is the very
  first call in the process (`tests/entries.test.ts`). Plugins must therefore use
  `contribute()` and not write the symbol by hand.
- **The report describes the last read only.** `readContributions` replaces `report` on
  every call.
- **A contribution whose every slot is malformed still loads**, with no payload and a
  `malformed-*` issue per slot. See [states](states.md).

## Files

[data](data.md) · [states](states.md) · [flows](flows.md)
