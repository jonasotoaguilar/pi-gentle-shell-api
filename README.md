# pi-gentle-shell-api

A tiny, dependency-free contribution protocol for Gentle Shell plugins. A plugin
project adds it as a **devDependency**, the plugin's build **inlines** it, and the
published plugin keeps `dependencies: {}`. Several plugins can then add rows, rail
sections, card styles and tool and message designs to Gentle Shell without colliding
with each other, because they all speak the same contract.

- npm: [`pi-gentle-shell-api`](https://www.npmjs.com/package/pi-gentle-shell-api) — published at `0.2.0`
- Node: `>=22.18.0`
- License: MIT

> **Status: published, in development.** `0.2.0` is on npm. The v1 box (`contribute()`), the v2
> contract (`createShellApi({ owner })`), the reader, the `plugins.json` order parser, the
> forwarder, the adoption path and the bridge are built and tested. Two things a consumer should
> know: the v2 seams are new, so the Gentle Shell checkout this package was verified against
> implements none of them yet, and the bridge attaches what the host already publishes and reports
> the rest; and a contribution that no host arms is stored and reported, not painted. The work is
> tracked in [`odd/tasks/shell-api-package.md`](odd/tasks/shell-api-package.md).

## What it offers

Six entries, split between the side a plugin inlines at build and the side a host imports.

| Entry | Use it from | What it carries |
| --- | --- | --- |
| `.` | a plugin, at build time | The v1 write side: `contribute()`, `CONTRIBUTIONS`, `CONTRACT_VERSION`, and the types. A leaf: no reader, no `node:` import. |
| `./contract` | a plugin, at build time | v2: `createShellApi({ owner, contract })` and the handle it returns — `pages`, `rows`, `sections`, `toolDesigns`, `messageDesigns`, `cardStyles`, `transforms`, `store` (the owner's own document), `repaint()` and `report()`. |
| `./reader` | the host | Reading the v1 box: `readContributions({ order })`, `readContributionReport()`, `setContributionReporter()`, `guard()`, and the `plugins.json` order parser (`parsePluginOrderText`, `parsePluginOrderFile`). |
| `./forward` | the host | `forwardToShellApi(seams, options)`: the v1 forwarder over the `ShellSeams` this package defines. |
| `./adopt` | the host | `adopt(host)`: one snapshot delivery of the v2 registry to a `ShellHost`, refusing with codes instead of throwing, plus `getShellHost()` and `SHELL_HOST`. |
| `./bridge` | the host, as a Gentle Shell extension | `shellApiExtension(pi)`: the session entry that arms capture, the rail, its rendering, card styles, tool and message designs and status lines against Gentle Shell's own extension surface. |

The only meeting point between plugins is a `globalThis` slot keyed by
`Symbol.for("gentle-pi.contributions/v1")` for v1 and `Symbol.for("gentle-pi.shell-api/v2")` for
v2. No plugin ever imports the reader.

## Install and build

```bash
npm install --save-dev pi-gentle-shell-api
```

It is a **devDependency on purpose**, and it must be inlined, not left as a runtime import: Pi
evaluates every extension with `moduleCache: false`, so two plugins never share a module instance
and a runtime dependency would give each plugin its own private copy of the contract. Bundle the
plugin at build:

```js
// build.mjs
import { build } from "esbuild";

await build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  outfile: "dist/index.js",
});
```

Two guarantees the packed-artifact test asserts on a real `npm pack` install: no bare
`pi-gentle-shell-api` specifier survives in the bundle, and no `node:` specifier appears (the `.`
leaf pulls none). The bundled contract code is what the plugin ships, and its published
`package.json` keeps `dependencies: {}`.

## Use it in a plugin project

v2 is the current contract: the owner is declared once, and every registration is keyed by
`(owner, id)`, so two owners never collide and the same owner re-registering replaces in place.

```ts
// src/index.ts of the plugin
import { createShellApi } from "pi-gentle-shell-api/contract";

const shell = createShellApi({ owner: "acme", contract: 2 });

shell.rows.register({
  id: "verbose",
  page: { host: "customize" }, // own: { id, title } | join | host
  rows: () => [
    {
      label: "Verbose",
      preview: () => ({ title: "Verbose", sample: "on" }),
      action: () => {
        /* toggle */
      },
    },
  ],
});

shell.sections.register({
  id: "acme",
  title: "Acme",
  placement: { after: "agents" },
  lines: () => ["ready"],
});

// The owner's own document, one file under the config home.
shell.store.set("verbose", true);

// Ask the host for one frame: every plugin's change paints on it.
shell.repaint();
```

`report()` returns this owner's accepted counts, replaced entries, refused entries and name
conflicts, as a frozen snapshot: a host can paint it, and a later registration cannot rewrite what
was read.

v1 is still read by `./reader` and still works, so an un-migrated plugin keeps publishing:

```ts
import { contribute } from "pi-gentle-shell-api";

contribute({
  id: "acme.rows", // <owner>.<name>
  owner: "acme",
  contract: 1,
  rows: [{ category: "Acme", label: "Verbose", action() { /* toggle */ } }],
});
```

A second v1 plugin that registers the same id is **refused**; the first one wins and the refusal is
reported (`duplicate-id`). A malformed contribution, an unknown contract version or a throwing
getter is **skipped and reported**; it never breaks the host. The owner can order plugins with
`plugins.json`; a broken file falls back to insertion order.

## Host side

**An extension inside Gentle Shell.** `shellApiExtension` is the arming entry: hand it the
extension API and it wires the session hooks, the rail, the renderer and the design paths, and
detects an older bridge so two of them never fight over one session.

```ts
// the extension Gentle Shell loads
import { shellApiExtension } from "pi-gentle-shell-api/bridge";

export default shellApiExtension;
```

Missing host members are recorded, never thrown: a host that lacks a seam is a legal host.

**A host that implements `ShellHost`.** `ShellHost` is the contract version plus one optional
method per keyed surface; `adopt()` delivers one snapshot to the seams it has and reports
`no-seam` for the rest.

```ts
import { adopt } from "pi-gentle-shell-api/adopt";

const result = adopt(host); // { adopted, unsupported, dispose() } — never throws
```

**The v1 host side.** `./forward` drives the explicit `ShellSeams` this package defines
(`addRows`, `addSidebarSection`); `./reader` reads the box directly. Only contributions that passed
the box's validation are forwarded, each id at most once, in the owner order, and `palette`/`header`
payloads are reported as `unsupported`.

```ts
import { forwardToShellApi } from "pi-gentle-shell-api/forward";
import { guard, readContributions } from "pi-gentle-shell-api/reader";

for (const entry of readContributions({ order: ["acme"] })) {
  for (const row of entry.rows ?? []) {
    // A throwing or rejecting plugin callback degrades to the fallback instead.
    const label = guard(() => (typeof row.label === "function" ? row.label() : row.label), "", (error) => log(error));
    registerRow({ category: row.category, label, action: row.action });
  }
}

const seams = {
  addRows(id, rows) {
    /* the host's own customize panel */
  },
  addSidebarSection(id, section) {
    /* the host's own rail */
  },
};

const result = forwardToShellApi(seams, { order: ownerOrder });
result.dispose(); // when the extension unloads
```

## Why a package and not a copy

A copy of the contract pasted into each plugin drifts silently; a versioned package that each
plugin inlines at build does not, and the semver bump is where a change shows up. The slots are
`Symbol.for`, so N copies of the package in one process still meet on one box, and each copy reads
state at use time rather than at module load.

## Where to read next

| You want | Read |
| --- | --- |
| What and why, for whom | [`docs/prd.md`](docs/prd.md) |
| How it is built | [`docs/architecture/c4-containers.md`](docs/architecture/c4-containers.md) |
| The exact rules (ids, order, refusal codes) | [`docs/features/contribution-contract/`](docs/features/contribution-contract/README.md) |
| Why each decision was made | [`docs/adr/`](docs/adr/) |
| The work to do, specs and tasks | [`odd/tasks/shell-api-package.md`](odd/tasks/shell-api-package.md) |
| The code this is ported from | [`reference/README.md`](reference/README.md) |
| How a release is cut | [`docs/operations/release.md`](docs/operations/release.md) |
| Everything, indexed | [`docs/README.md`](docs/README.md) |

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`SECURITY.md`](SECURITY.md). The gate is
`npm run typecheck && npm test && npm run pack:check && npm run docs:check`.

## License

MIT — see [`LICENSE`](LICENSE).
