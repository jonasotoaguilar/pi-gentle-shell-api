---
title: Contribution contract — states
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/plugin-contract.ts
verified: 6cbf5bb
status: draft
---

# States

A contribution has no status field; its lifecycle is the path one `set` and one read take
through the reader.

```mermaid
stateDiagram-v2
    [*] --> Offered: plugin calls set(id, contribution)
    Offered --> Stored: id is free
    Offered --> Refused: id already held by a different value
    Offered --> Stored: same object re-set (recorded, no conflict)
    Stored --> Skipped: read finds a fault on the whole entry
    Stored --> Loaded: read finds no fault
    Stored --> LoadedPartial: read drops a malformed slot
    Refused --> [*]: first value kept, duplicate-id on every read
    Skipped --> [*]: reported, never painted
    Loaded --> [*]: copy handed to the host
    LoadedPartial --> [*]: copy handed to the host, issue reported
```

## Transitions

| From | To | Trigger | Guard | Code |
| --- | --- | --- | --- | --- |
| Offered | Stored | `set` | `!store.has(id)` | `plugin-contract.ts:prepare` |
| Offered | Refused | `set` | `store.has(id)` and a different value | `plugin-contract.ts:prepare` (adds to `duplicates`) |
| Offered | Stored | `set` | `store.has(id)` and the same object | `plugin-contract.ts:prepare` (adds to `replaced` only) |
| Stored | Skipped | read | not an object, `contract !== 1`, bad identity, or a getter throws | `plugin-contract.ts:normalize` (`invalid-contribution`, `incompatible-contract`, `invalid-id`) |
| Stored | LoadedPartial | read | a slot fails its check | `plugin-contract.ts:normalize` (`malformed-*`) |
| Stored | Loaded | read | all present slots valid | `plugin-contract.ts:normalize` |

## Findings

- **Inferred:** a contribution whose every present slot is malformed ends in `LoadedPartial`
  with no payload, so the host receives an empty `Contribution`. If the intent is "skip a
  contribution that contributes nothing", this transition is missing. Decide in T2 and pin
  it with a test either way.
- **Inferred:** a refused duplicate is reported on every read (`duplicates` is never
  cleared), not once. A host that logs each read will log it repeatedly.
- The same-object re-set is deliberately not a conflict (comment in `prepare`), so
  idempotent registration from a hot reload does not report `duplicate-id`.
