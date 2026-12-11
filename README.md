# pi-shell-contract

A tiny, dependency-free contribution protocol for Gentle Shell plugins. A plugin
project adds it as a **devDependency**, the plugin's build **inlines** it, and the
published plugin keeps `dependencies: {}`. Several plugins can then add rows and
sidebar sections to Gentle Shell's customize panel and sidebar without colliding
with each other, because they all speak the same contract.

> **Status: pre-implementation.** This repository holds the design, the frozen
> reference code and the release wiring. The package itself (`src/`, `package.json`)
> is written test-first from [`odd/tasks/shell-contract-package.md`](odd/tasks/shell-contract-package.md).

## Why a package and not a copy

Pi evaluates every extension with `moduleCache: false`, so two plugins never share
a module instance. The only meeting point is a `globalThis` slot keyed by
`Symbol.for("gentle-pi.contributions/v1")`. A copy of the contract pasted into each
plugin drifts silently; a versioned package that each plugin inlines at build does
not, and the semver bump is where a change shows up.

## The idea in one screen

```ts
// in a plugin project (devDependency: pi-shell-contract)
import { contribute } from "pi-shell-contract";

contribute({
  id: "my-plugin.rows",          // <owner>.<name>
  owner: "my-plugin",
  contract: 1,
  rows: [{ category: "My plugin", label: "Verbose", action() { /* toggle */ } }],
});
```

```ts
// in the host extension (dependency: pi-shell-contract)
import { guard, readContributions } from "pi-shell-contract/reader";

for (const entry of readContributions({ order: ["my-plugin"] })) {
  for (const row of entry.rows ?? []) {
    // A throwing or rejecting plugin callback degrades to the fallback instead.
    const label = guard(() => (typeof row.label === "function" ? row.label() : row.label), "", (error) => log(error));
    registerRow({ category: row.category, label, action: row.action });
  }
}
```

The plugin imports `.` and gets a leaf: types, `CONTRACT_VERSION`, `CONTRIBUTIONS` and
`contribute()`, with no reader and no `node:` module inlined. The host imports `./reader` and
gets `contributionSlot`, `readContributions`, `readContributionReport`,
`setContributionReporter` and `guard`. The box is still the only meeting point.

- A second plugin that registers the same id is **refused**; the first one wins and
  the refusal is reported (`duplicate-id`).
- A malformed contribution, an unknown contract version or a throwing getter is
  **skipped and reported**; it never breaks the host.
- The owner can order plugins with `plugins.json`; a broken file falls back to
  insertion order.

## Where to read next

| You want | Read |
| --- | --- |
| What and why, for whom | [`docs/prd.md`](docs/prd.md) |
| How it is built | [`docs/architecture/c4-containers.md`](docs/architecture/c4-containers.md) |
| The exact rules (ids, order, refusal codes) | [`docs/features/contribution-contract/`](docs/features/contribution-contract/README.md) |
| Why each decision was made | [`docs/adr/`](docs/adr/) |
| The work to do, specs and tasks | [`odd/tasks/shell-contract-package.md`](odd/tasks/shell-contract-package.md) |
| The code this is ported from | [`reference/README.md`](reference/README.md) |
| How a release is cut | [`docs/operations/release.md`](docs/operations/release.md) |
| Everything, indexed | [`docs/README.md`](docs/README.md) |

## License

See [`LICENSE`](LICENSE).
