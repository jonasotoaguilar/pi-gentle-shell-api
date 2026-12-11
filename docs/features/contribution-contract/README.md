---
title: Contribution contract
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/plugin-contract.ts
  - reference/b-plugin-contract-pr3248/lib/plugin-order.ts
  - reference/b-plugin-contract-pr3248/docs/plugin-api.md
verified: 2fa5461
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
    subgraph write["Plugin side (entry .)"]
        contribute["contribute()"]
        types["Contribution types<br/>CONTRACT_VERSION, CONTRIBUTIONS"]
    end
    subgraph read["Host side (entry ./reader)"]
        slot["contributionSlot()<br/>adopt or create, wrap set"]
        readc["readContributions(order)"]
        normalize["normalize<br/>version, identity, per-slot checks"]
        guard["guard()<br/>callback fallback"]
        report["ContributionReport<br/>skipped, replaced"]
    end
    order["parsePluginOrderText()<br/>plugins.json text"]
    fwd["forwardToShellApi() (O1)"]
    contribute --> slot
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
| Box key `Symbol.for("gentle-pi.contributions/v1")`, version `1` | `plugin-contract.ts:CONTRIBUTIONS`, `CONTRACT_VERSION` |
| Id is `<owner>.<name>`, equals the key, owner equals the prefix | `plugin-contract.ts:validIdentity` |
| A second set for a held id is refused, first wins | `plugin-contract.ts:prepare` (wraps `set`) |
| A foreign plain `Map` is adopted, not replaced | `plugin-contract.ts:contributionSlot` |
| Eight issue codes, never an exception | `plugin-contract.ts:ContributionIssueCode`, `normalize` |
| Owners in `plugins.json` come first; the rest keep insertion order | `plugin-contract.ts:readContributions`, `plugin-order.ts:parsePluginOrderText` |
| A throwing or rejecting callback degrades to a fallback | `plugin-contract.ts:guard` |
| Stored entries are never mutated; a read copies | `plugin-contract.ts:cloneRow`, `copyHeader` |

## Limits to know before relying on it

- **First-wins starts at adoption.** `prepare()` wraps `set` only once the host or a
  `contributionSlot()` caller has touched the box. A plugin that assigns a bare `Map` to
  the symbol and calls `set` before that point can still be overwritten by a later bare
  `set`, and nothing records it. The package's `contribute()` always goes through
  `contributionSlot()`, which is why plugins must use it and not write the symbol by hand.
  This limit was recorded in the November 2026 session; see open question O6 in the feature
  document.
- **The report describes the last read only.** `readContributions` replaces `report` on
  every call.
- **A contribution whose every slot is malformed still loads**, with no payload and a
  `malformed-*` issue per slot. See [states](states.md).

## Files

[data](data.md) · [states](states.md) · [flows](flows.md)
