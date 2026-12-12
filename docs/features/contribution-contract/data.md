---
title: Contribution contract — data
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/lib/plugin-contract.ts
  - reference/b-plugin-contract-pr3248/lib/plugin-order.ts
  - src/types.ts
  - src/order.ts
verified: fcb86fc
status: draft
---

# Data

Nothing here is stored on disk by the package. The shapes live in memory in the box, and
`plugins.json` is the only file, owned and read by the host.

```mermaid
erDiagram
    CONTRIBUTION ||--o{ PLUGIN_ROW : "rows"
    CONTRIBUTION ||--o| SIDEBAR_SECTION : "sidebar"
    CONTRIBUTION ||--o| PALETTE_COMMAND : "palette"
    CONTRIBUTION ||--o| HEADER : "header"
    PLUGIN_ROW ||--o| ROW_CHOICE : "choice"
    CONTRIBUTION ||--o{ ISSUE : "refused for"
    REPORT ||--o{ ISSUE : "skipped"
    PLUGINS_FILE ||--o{ OWNER : "order"
    CONTRIBUTION }o--|| OWNER : "owner"
```

## Contribution

| Field | Type | Meaning | Valid values | Written by |
| --- | --- | --- | --- | --- |
| `id` | string | Identity and map key | `<owner>.<name>`, both non-empty, name may contain dots, equals the key | plugin |
| `owner` | string | The unit `plugins.json` orders | equals the id prefix | plugin |
| `contract` | number | Contract version | exactly `1` | plugin |
| `rows` | `PluginRow[]` | Customize rows | every row valid, else `malformed-rows` | plugin |
| `sidebar` | `PluginSidebarSection` | One sidebar section | `key` non-empty, `bottom` boolean, `rail` present | plugin |
| `palette` | `PluginPaletteCommand` | One palette command | `command` non-empty; `group` string if present | plugin |
| `header` | `PluginHeader` | Header rows | array of strings, or a function of `PluginHeaderContext` | plugin |

## PluginRow

| Field | Type | Meaning |
| --- | --- | --- |
| `category` | string, non-empty | Customize category the row appears under |
| `label` | string or function | Row label, evaluated by the reader through `guard` |
| `action` | function | Called on activation; may return a promise |
| `preview` | function, optional | Returns `{ title, sample }` |
| `visible` | function, optional | Hides the row when it returns false |
| `choice` | `PluginRowChoice`, optional | `setting`, `value`, `current()`, and optional `hint`, `applyOnMove` |

## Issue codes

`invalid-contribution`, `incompatible-contract`, `invalid-id`, `duplicate-id`,
`malformed-rows`, `malformed-sidebar`, `malformed-palette`, `malformed-header`. An issue is
`{ id, code, detail }`; a report is `{ skipped: Issue[], replaced: string[] }`.

## plugins.json

```json
{ "schema": "gentle-pi.plugins/v1", "order": ["owner-a", "owner-b"] }
```

Exactly two keys; `order` holds non-empty strings; owners only, never ids. Anything else is
read as no explicit order, with a reason of `not-json`, `wrong-schema` or `wrong-shape`.

The package ships the pure half of this file only, from the `./reader` entry:

| Export | Kind | Meaning |
| --- | --- | --- |
| `PLUGINS_SCHEMA` | `"gentle-pi.plugins/v1"` | The one schema value accepted |
| `parsePluginOrderText` | `(raw: string) => { order, reason }` | The owner order and the check that decided it |
| `parsePluginOrderFile` | `(raw: string) => string[] \| undefined` | Just the owner order |
| `PluginOrderReason` | `none \| not-json \| wrong-schema \| wrong-shape` | Why no order came out |
| `PluginOrderParse` | `{ order: string[] \| undefined, reason }` | The shape `parsePluginOrderText` returns |

Both functions take text the host already read; the file read, the config-home resolution and
the `missing` / `unreadable` cases stay in the host (this parser has no `node:` module of its own,
and the contract entry's Node builtins come from the owner's store, not from the order file). An
accepted file parses to `reason: "none"`; a rejected one parses to no order, the host falls
back to insertion order, and nothing is thrown or rewritten.
Source: `reference/b-plugin-contract-pr3248/lib/plugin-order.ts:parsePluginOrderText`.
