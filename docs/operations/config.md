---
title: Configuration
owner: jonasotoaguilar
sources:
  - package.json
  - src/index.ts
  - src/reader.ts
  - src/forward.ts
  - src/order.ts
verified: fcb86fc
status: draft
---

# Configuration

The package reads **no environment variable and no file**. Everything below is how a consumer wires it.

## Entries

| Import | Side | Contents |
| --- | --- | --- |
| `pi-gentle-shell-contract` | Plugin (a leaf) | `CONTRACT_VERSION`, `CONTRIBUTIONS`, `contribute()` and the types. |
| `pi-gentle-shell-contract/reader` | Host | `contributionSlot`, `readContributions`, `readContributionReport`, `setContributionReporter`, `guard`, `PLUGINS_SCHEMA`, `parsePluginOrderText`, `parsePluginOrderFile` and the types. |
| `pi-gentle-shell-contract/forward` | Host | `forwardToShellApi` and the `ShellSeams` interface a host implements. |

`package.json` declares `engines.node >=22.18.0`, `sideEffects: false` and `dependencies: {}`. A plugin lists the package under `devDependencies` and bundles it; its published `package.json` keeps `dependencies: {}`.

## The shared box

| Item | Value |
| --- | --- |
| Box | `globalThis[Symbol.for("gentle-pi.contributions/v1")]`, a `Map<string, Contribution>` |
| Contract version | `1` |
| Reporter | `setContributionReporter(fn)`; unset by default, so a read writes nothing to stdout |

## Declared order (`plugins.json`)

The **host** reads the file; the package only parses the text.

```json
{ "schema": "gentle-pi.plugins/v1", "order": ["owner-a", "owner-b"] }
```

Exactly those two keys; owners only, never ids. Anything else reads as no order, with a reason (`not-json`, `wrong-schema`, `wrong-shape`), never an exception and never a rewrite.
