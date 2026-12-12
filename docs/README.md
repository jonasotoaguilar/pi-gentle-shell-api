# pi-gentle-shell-contract — documentation

`pi-gentle-shell-contract` is the contribution protocol Gentle Shell plugins use to add
rows, sidebar sections, palette commands and header rows without colliding. It is
consumed as a devDependency and inlined at build, so what a plugin publishes has no
runtime dependency on it.

## Start here

- [Product requirements](prd.md)
- [Glossary](glossary.md)
- [System context](architecture/c4-context.md) → [Containers](architecture/c4-containers.md)

## Features

| Feature | What it does |
| --- | --- |
| [contribution-contract](features/contribution-contract/README.md) | The box, the ids, the refusal codes, the declared order and the forwarder to the seam this package defines. |

## Decisions

| ADR | Status | Decision |
| --- | --- | --- |
| [0001](adr/0001-devdependency-inlined-at-build.md) | accepted | A devDependency inlined at build, not a copy and not a runtime dependency. |
| [0002](adr/0002-collision-rules-from-b-over-a.md) | accepted | Encode PR #3248's collision rules and forward through a seam this package defines; no installed host implements it yet, so a host change is required. |
| [0003](adr/0003-leaf-entry-and-reader-entry.md) | accepted | A leaf plugin entry and a separate `./reader` entry; the plugin entry carries only the box adoption `contribute()` needs. |
| [0004](adr/0004-state-only-in-symbol-for-slots.md) | accepted | Shared state only in `Symbol.for` slots, read at use time. |
| [0005](adr/0005-owner-triggered-oidc-release.md) | accepted | Releases by npm Trusted Publishing, cut only when the owner asks. |

## Operations

| Document | What it covers |
| --- | --- |
| [local-setup](operations/local-setup.md) | Requirements, the npm scripts and the full gate. |
| [config](operations/config.md) | The entries, the shared box and the `plugins.json` shape. |
| [errors](operations/errors.md) | The eight issue codes, order reasons and callback degradation. |
| [release](operations/release.md) | How an owner-triggered release is cut. |

## Out of scope

The skill's security documents: the package has no network, no storage and no
authentication surface (see [ADR 0004](adr/0004-state-only-in-symbol-for-slots.md) and spec S10).

## Keeping this current

Every document lists the code it describes (`sources`) and the commit it was last
checked at (`verified`). Run `npm run docs:check` to see what changed
since, and `/skill:architecture-docs update` to bring it up to date. Spec S12 requires
docs to move in the same PR as the code.
