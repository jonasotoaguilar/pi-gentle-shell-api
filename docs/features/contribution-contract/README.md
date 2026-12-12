---
title: Contribution contract
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/plugin-contract.ts
  - reference/b-plugin-contract-pr3248/lib/plugin-order.ts
  - reference/b-plugin-contract-pr3248/docs/plugin-api.md
  - src/**
verified: 5accd3f
status: draft
---

# Contribution contract

A plugin adds to Gentle Shell by putting a `Contribution` in one shared `Map`. The host
reads that map at use time through `readContributions`, which validates every entry, refuses
what is wrong with a stable code and applies the owner's declared order; `forwardToShellApi`
takes that validated list and calls the additive seam the host implements. This is the
contract of `reference/b-plugin-contract-pr3248/` (Gentle Shell PR #3248), ported to this
package, plus that forwarder (spec S9).

This page describes the **v1** box. The package's current contract is **v2** — `./contract`,
`createShellApi({ owner })`, keys `(owner, id)` — described in
[identity and collisions](../../design/identity-and-collisions.md) and reached from v1 in
[migration](../../operations/migration.md). Both ship: v1 stays readable, and `adopt()` reports a
v1 payload instead of delivering it to a v2 seam.

**Who uses it:** plugin authors (write side), the Gentle Shell extension that reads the
box (read side), and the host code that implements the seam interface the forwarder
drives.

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
    order["parsePluginOrderText()<br/>src/order.ts (T5)"]
    fwd["forwardToShellApi()<br/>src/forward.ts (T6)"]
    seam["Host implementation of ShellSeams<br/><i>addRows, addSidebarSection</i>"]
    contribute -->|"always through adoption"| slot
    readc --> slot
    readc --> normalize --> report
    order --> readc
    readc --> fwd --> seam
    guard -.->|"wraps plugin callbacks"| fwd
```

## External dependencies

None at runtime (S2). The host supplies the file read for `plugins.json` and calls the
reader; it also implements the additive seam (`ShellSeams`: `addRows`, `addSidebarSection`)
the `./forward` entry drives. The package defines that seam interface and nothing about how
a host paints it.

**No installed host implements `ShellSeams` today.** The installed Gentle Shell (5.3.0)
builds customize rows in a local array inside its `/gentle:customize` command, and its
sidebar rail paints only the core keys `todo`, `jobs`, `agents` and `footer`; any other key
stored in `parts` is never drawn, and reusing a core key would replace a core section
(forbidden by S8). A host change is therefore required before the forwarder has anything
to drive; until then this entry is tested against fake seams. The owner decided the seam
belongs here as a plain interface (O1, 2026-12-11).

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
| Only validated contributions are forwarded, each id once, in declared order | `src/forward.ts:forwardToShellApi` |
| The forwarder exposes `addRows` and `addSidebarSection` only, never an authority surface | `src/forward.ts:ShellSeams` (S10) |

## The v2 contract beside it

v1 and v2 are separate entries over separate boxes. The only thing that touches both is `adopt()`:
it reads the v1 box through its own adoption path and reports its payloads instead of delivering them
to a v2 seam.

| Concern | v1 (this page) | v2 (`./contract`) |
| --- | --- | --- |
| Write side | `contribute(contribution)`; the id is a bare string the plugin prefixes by hand | `createShellApi({ owner, contract })`, then `pages`, `rows`, `sections`, `cardStyles`, `transforms`, `toolDesigns`, `messageDesigns`, the owner's own `store` (its own preferences file, not a registration), `repaint()` and `report()`; every key is `(owner, id)` |
| Meeting point | `Symbol.for("gentle-pi.contributions/v1")`, a `Map<string, Contribution>` | `Symbol.for("gentle-pi.shell-api/v2")`: entries per surface, a claim count per named surface, one mutation log per owner |
| Read side | `readContributions()` answers validated entries and a report | each surface answers the projection a host paints (`buildRows`, `renderSections`, `resolvePages`, `cardStyleValues`, `applyTransforms`, `toolDesignLines`, `messageDesignLines`) |
| User choices | none | one selection store, `Symbol.for("gentle-pi.shell-api/v2/selections")`: the host installs one reader and every owner's switch reads it |
| Host seam | `ShellSeams`: `addRows`, `addSidebarSection` | `ShellHost`: a `contract` version plus one optional method per surface, delivered by `adopt()` |
| Version | `CONTRACT_VERSION` = `1`, from `./` | `CONTRACT_VERSION` = `2`, from `./contract` |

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
- **No installed host implements `ShellSeams`.** The forwarder is real and tested, but a
  host must add the seam before plugins appear in it. `forwardToShellApi` reports what it
  could not forward: `palette` and `header` have no seam even in the interface, and a
  missing `addRows` or `addSidebarSection` marks that payload `unsupported`.
- **No installed host implements `ShellHost` either.** The v2 host entry is written against a
  seam the Gentle Shell checkout does not supply yet; what the package does reach in that host
  it reaches through `./bridge` and the seams the host does expose (its `ctx.ui.custom`
  factory, the rail map, `ctx.ui.setStatus`, the tool and message renderer hooks), never
  through `adopt()`.
- **The host's seam must stay additive.** The protocol refuses a repeated id; the
  forwarder never replaces a value the box already kept, so a host seam's own replace
  behaviour is never reached by a refused contribution.
- **The inlining claim is proven on the tarball.** `tests/packed-artifact.test.ts` (T7)
  packs the package, installs it into two scratch plugin projects, bundles both with
  esbuild, and asserts that no bare `pi-gentle-shell-api` or `node:` specifier survives and
  that the two inlined copies share one box. It also refuses a tarball whose `exports` name a
  file the tarball does not carry, and requires the host-side `./bridge` entry to be exported.

## Files

[data](data.md) · [states](states.md) · [flows](flows.md)
