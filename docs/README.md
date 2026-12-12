# pi-gentle-shell-api — documentation

`pi-gentle-shell-api` is the shell API Gentle Shell plugins use to add rows, rail sections, card
styles, tool and message designs and transforms without colliding, plus the host-side code that
attaches those registrations to Gentle Shell. A plugin consumes it as a devDependency and inlines it
at build, so what the plugin publishes has no runtime dependency on it; the host imports the
host-side entries.

It exposes six entries: `.` (the v1 write side), `./contract` (v2: `createShellApi({ owner })`),
`./adopt` (deliver registrations to a host's `ShellHost` seam), `./bridge` (attach to Gentle Shell's
own extension surface), and the v1 host side `./reader` and `./forward`, which stay readable. It is
published as [`pi-gentle-shell-api`](https://www.npmjs.com/package/pi-gentle-shell-api), `latest` at
`0.1.0`.

## Start here

- [Product requirements](prd.md)
- [Glossary](glossary.md)
- [Design: identity and collisions](design/identity-and-collisions.md)
- [System context](architecture/c4-context.md) → [Containers](architecture/c4-containers.md)

## Features

| Feature | What it does |
| --- | --- |
| [contribution-contract](features/contribution-contract/README.md) | The v1 box, the ids, the refusal codes, the declared order and the forwarder to the seam this package defines — and how the v2 contract sits beside it. |
| [usage](features/contribution-contract/usage.md) | How a plugin project installs and inlines the package, what each of the six entries offers, and what a host arms. |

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
| [config](operations/config.md) | The entries, the shared slots, the config home, the `selections` document and the `plugins.json` shape. |
| [errors](operations/errors.md) | The eight issue codes, order reasons and callback degradation. |
| [migration](operations/migration.md) | The rename from `pi-gentle-shell-contract`, the v1 → v2 move, and what a host does with an old box. |
| [release](operations/release.md) | How an owner-triggered release is cut. |

## Out of scope

The skill's security documents: the package has no network and no authentication surface. Its only
storage is local, one JSON file per owner under the config home (see [config](operations/config.md)).

## Keeping this current

Every document lists the code it describes (`sources`) and the commit it was last
checked at (`verified`). Run `npm run docs:check` to see what changed
since, and `/skill:architecture-docs update` to bring it up to date. The feature document requires
docs to move in the same change as the code (S6, T12), and `docs:check` counts uncommitted sources, so
a document is verified at the commit that carries what it describes.
