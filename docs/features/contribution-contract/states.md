---
title: Contribution contract — states
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/plugin-contract.ts
  - src/slot.ts
  - src/reader.ts
  - tests/plugin-contract.test.ts
verified: 54cfaf2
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

- **Decision (a), pinned by `a contribution whose every present slot is malformed loads with no
  payload and one malformed-* issue per slot`:** a contribution whose every present slot is
  malformed ends in `LoadedPartial` with no payload. It loads with only `id`, `owner` and
  `contract` — it is never skipped — and each failed slot leaves one `malformed-*` issue, so the
  report carries the diagnosis. Skipping it would drop a plugin author's broken payload without
  the code that says what was broken.
- **Decision (b), pinned by `a refused duplicate is reported on every read until the process ends
  and the first value stays`:** a refused duplicate is reported on every read (`duplicates` is
  never cleared), not once. The report describes the last read, and the refusal is part of it for
  the life of the process; a host that logs each read logs it repeatedly.
- The same-object re-set is deliberately not a conflict (comment in `prepare`), so
  idempotent registration from a hot reload does not report `duplicate-id`.
