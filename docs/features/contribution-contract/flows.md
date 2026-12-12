---
title: Contribution contract — flows
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/plugin-contract.ts
  - reference/b-plugin-contract-pr3248/lib/plugin-order.ts
  - src/slot.ts
  - src/reader.ts
  - src/order.ts
  - src/forward.ts
verified: fcb86fc
status: draft
---

# Flows

## Two plugins, same id

```mermaid
sequenceDiagram
    participant P1 as Plugin one (own inlined copy)
    participant P2 as Plugin two (own inlined copy)
    participant Slot as globalThis slot
    participant Host as Gentle Shell reader
    P1->>Slot: contributionSlot(), set("acme.rows", c1)
    Slot-->>P1: stored
    P2->>Slot: contributionSlot() adopts the same Map
    P2->>Slot: set("acme.rows", c2)
    Slot-->>P2: refused, first value kept
    Host->>Slot: readContributions({ order })
    Slot-->>Host: [c1] and report.skipped has duplicate-id for acme.rows
```

Failure path: if the second plugin had written a bare `Map` to the symbol before any
`contributionSlot()` call, its `set` would not be refused (see the limit in the
[feature README](README.md)).

## Host read with declared order

```mermaid
sequenceDiagram
    participant Host as Gentle Shell extension
    participant FS as plugins.json
    participant Order as parsePluginOrderText
    participant Reader as readContributions
    Host->>FS: read text (host owns the file read)
    FS-->>Host: text, or ENOENT
    Host->>Order: parse(text)
    Order-->>Host: order, or reason not-json / wrong-schema / wrong-shape
    Host->>Reader: readContributions({ order })
    Reader-->>Host: ordered contributions and the report
    Note over Host,Reader: A missing or malformed file means insertion order, no exception, no rewrite
```

Code: `src/order.ts:parsePluginOrderText`, re-exported from `./reader`.
`parsePluginOrderFile(raw)` returns only the `order` part, `undefined` when the text is
rejected. The text always arrives from the host, which owns `node:fs` and the config home; the
package never reads the file, so a missing or unreadable one is a host-side outcome with no
reason of its own here. The reasons are `none`, `not-json`, `wrong-schema` and `wrong-shape`.

## A plugin callback throws

```mermaid
sequenceDiagram
    participant Host as Gentle Shell
    participant Guard as guard(run, fallback, onError)
    participant Cb as plugin label() or action()
    Host->>Guard: run callback
    Guard->>Cb: call
    Cb--xGuard: throws or rejects
    Guard->>Host: onError(error), fallback value
    Note over Guard: a throwing onError is swallowed too, the panel keeps painting
```

Code: `reference/b-plugin-contract-pr3248/lib/plugin-contract.ts:guard`.
