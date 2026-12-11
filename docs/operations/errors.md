---
title: Errors and issue codes
owner: jonasotoaguilar
sources:
  - src/types.ts
  - src/reader.ts
  - src/order.ts
  - src/forward.ts
verified: 6cbf5bb
status: draft
---

# Errors and issue codes

The package never throws into its host. A fault is **reported**, and the faulty piece is skipped. A host reads the report with `readContributionReport()` after a read, or receives it through `setContributionReporter`.

## Issue codes (`ContributionIssue.code`)

| Code | Cause | Effect |
| --- | --- | --- |
| `invalid-contribution` | The entry is not an object, or reading one of its properties threw. | The whole contribution is skipped. |
| `incompatible-contract` | `contract` is not `1`. | The whole contribution is skipped. |
| `invalid-id` | The id is not `<owner>.<name>`, differs from its map key, or its owner differs from the id prefix. | The whole contribution is skipped. |
| `duplicate-id` | A later `set` for an id that already holds a different contribution. | The later value was refused; the first stays. Reported on every read. |
| `malformed-rows` | `rows` is not an array of well-formed rows. | Only the rows are dropped. |
| `malformed-sidebar` | `sidebar` lacks a key, a boolean `bottom` or a `rail`. | Only the sidebar is dropped. |
| `malformed-palette` | `palette` lacks a command, or its `group` is not a string. | Only the palette is dropped. |
| `malformed-header` | `header.rows` is neither an array of strings nor a function. | Only the header is dropped. |

A contribution whose every present slot is malformed still loads, empty, with one `malformed-*` issue per slot.

## Order parser reasons (`PluginOrderReason`)

`none` (accepted), `not-json`, `wrong-schema`, `wrong-shape`. `missing` and `unreadable` belong to the host that reads the file.

## Callbacks

`guard(run, fallback, onError)` turns a throwing or rejecting plugin callback into `fallback` and calls `onError`; a throwing `onError` is swallowed too.

## Forwarder

`forwardToShellApi` reports payloads no seam can take in `unsupported` (`rows`, `sidebar`, `palette`, `header`). A seam method that throws drops that payload for that id and the rest continue.
