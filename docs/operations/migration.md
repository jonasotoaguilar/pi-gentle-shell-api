---
title: Migration
owner: jonasotoaguilar
sources:
  - src/index.ts
  - src/contract/index.ts
  - src/adopt.ts
  - src/reader.ts
  - package.json
verified: 4d1fe57
status: draft
---

# Migration

Two breaking changes happened before the package was ever usable, so no consumer has to migrate
release-to-release. This page records both, because a consumer that copied the first shape needs to
know what replaced it.

## The package name

`pi-gentle-shell-contract` was published once, by hand, at `0.1.0`, and the tarball carried
`package.json`, `README.md` and `LICENSE` only: `files` said `dist/`, `dist/` is ignored, and nothing
built it before packing. The name is unpublished and stays unpublished, so there is nothing to
deprecate and no redirect to keep alive. The package is **`pi-gentle-shell-api`** (published, `latest` at `0.1.0`), and its entries are:

| Entry | Use it from | What it carries |
| --- | --- | --- |
| `.` | a plugin, at build time | the v1 write side (`contribute`, `CONTRIBUTIONS`, `CONTRACT_VERSION`) |
| `./contract` | a plugin | v2: `createShellApi({ owner })`, rows, sections, pages, selections, designs, transforms, and the host seam types |
| `./adopt` | the host | `adopt(host)`, `getShellHost()`, `SHELL_HOST` |
| `./bridge` | the host | the code that attaches the contract to Gentle Shell: capture, the rail, its rendering, card styles, tool and message designs, status lines |
| `./reader` | the host | reading the v1 box, with a report instead of exceptions |
| `./forward` | the host | the v1 forwarder to an explicit `ShellSeams` |

## The v1 write side

v1 keyed every contribution by a bare `id` and asked the plugin to prefix it by hand. Two plugins
that chose the same id collided, and nothing recorded the loser. v2 has no such rule:

```ts
// v1
contribute({ id: "acme.hello", rows: () => rows });

// v2
const api = createShellApi({ owner: "acme" });
api.registerRows({ id: "hello", rows: () => rows });
```

The owner is declared once, every key is `(owner, id)`, the same owner re-registering replaces in
place, and two owners never collide. The reserved-id list, the manual prefix and the
`<owner>.<name>` id format disappear with the box they belonged to.

`contribute()` and the v1 box still exist and still work: they are what an un-migrated copy of the
old shape writes, and `./reader` reads it. What v2 does with it is the next section.

## What the host does with an old box

`adopt(host)` reads the v1 box through its own adoption path and reports every payload it finds as
`incompatible-contract`. It never delivers a v1 contribution to a v2 seam, never replaces the box,
and never throws. A host that wants the old payloads keeps reading them with `./reader` itself.

That is a deliberate stop, not a gap: the v1 payload has no owner, so handing it to an `(owner, id)`
seam would invent an identity the plugin never declared.

## A host that implements nothing

`ShellHost` is what the host must provide: the contract version plus one optional method per keyed
surface. A host that implements none of them is a legal host — `adopt()` reports `no-seam` for each
surface and the package carries on.

The Gentle Shell checkout this package was verified against implements no seam at all: the customize
menu builds its rows as a local array, and the rail is a plain `Map` that a later `set` replaces.
Until the host grows those two seams, the bridge attaches what it can (capture, the rail parts the
host does publish, the renderer and message-design paths) and the rest reports rather than pretends.
