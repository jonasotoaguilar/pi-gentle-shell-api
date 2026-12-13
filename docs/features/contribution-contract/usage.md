---
title: Usage
owner: jonasotoaguilar
sources:
  - src/index.ts
  - src/contract/shell.ts
  - src/contract/store.ts
  - src/adopt.ts
  - src/bridge/index.ts
  - src/forward.ts
  - src/reader.ts
  - package.json
  - tests/packed-artifact.test.ts
  - tests/n-copies.test.ts
verified: 2d16ccc
status: draft
---

# Usage

Two consumers, two sides of one package. A **plugin project** adds
`pi-gentle-shell-api` as a devDependency and inlines one of the plugin entries at build time; a
**host** imports the host entries at runtime. The rules behind each entry live in
[contribution-contract](README.md); this page is the consumer guide.

## A plugin project

### 1. Install it as a devDependency

```bash
npm install --save-dev pi-gentle-shell-api
```

A devDependency, never a runtime dependency: Pi evaluates every extension with `moduleCache: false`,
so two plugins never share a module instance, and a runtime import would give each plugin its own
private copy of the contract. The plugin's published `package.json` keeps `dependencies: {}`.

### 2. Inline it at build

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

`tests/packed-artifact.test.ts` proves the result on a real `npm pack` install: no bare
`pi-gentle-shell-api` specifier survives in the bundle, no `node:` specifier appears, and two
independent bundles still meet on the one `globalThis` slot.

### 3. Declare the owner once and register

```ts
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

shell.store.set("verbose", true); // the owner's own document
shell.repaint(); // one frame, every owner's change on it
```

Every registration is keyed by `(owner, id)`: two owners never collide, and the same owner
re-registering replaces in place. `shell.report()` returns this owner's accepted counts, replaced and
refused entries and name conflicts as a frozen snapshot. The other surfaces on the handle are
`pages`, `toolDesigns`, `messageDesigns`, `cardStyles` and `transforms`.

#### Row fields that change the menu

Two optional fields on a row (`./contract`'s `Row`) decide how the menu treats it. Neither changes
the row's shape on screen; both are read when the bridge converts the row for Gentle Shell.

| Field | On | Default | Effect |
| --- | --- | --- | --- |
| `choice.applyOnMove` | a row with a `choice` | `false` | Moving along the `Off  On` line only moves the focus; **Enter** applies. `true` opts into live application, which is the host's own rule. |
| `requiresReload` | any row, with or without a `choice` | absent | After the row's action actually changed the value, the bridge shows one `info` reminder through the host's `notify`: `<setting> <value> · run /reload and start a new session to apply` (a button row names its label instead). Absent means no message; a no-op press says nothing; a host without `notify` stays silent; and a value that applies on the move never reminds, because its change is already live. |

`applyOnMove` is made explicit at the host conversion rather than left to the host's default, so a
provider row that omits it cannot apply a value the user only walked past. `requiresReload` is
boolean on purpose: the sentence is fixed, so every plugin that asks for a restart says the same
thing and there is no second message template to validate. The message names the change and tells
the user to `/reload`.

### 4. v1, if the plugin was written against it

```ts
import { contribute } from "pi-gentle-shell-api";

contribute({
  id: "acme.rows", // <owner>.<name>
  owner: "acme",
  contract: 1,
  rows: [{ category: "Acme", label: "Verbose", action() { /* toggle */ } }],
});
```

v1 is still read by `./reader` and still works, so an un-migrated plugin keeps publishing. A second
plugin that registers the same id is refused (`duplicate-id`, first one wins) and a malformed
contribution is skipped and reported; neither ever breaks the host. The [migration](../../operations/migration.md)
page records the move from v1 to v2.

## What each entry offers

| Entry | Side | What it carries |
| --- | --- | --- |
| `.` | plugin | `contribute()`, `CONTRIBUTIONS`, `CONTRACT_VERSION`, the v1 types. A leaf: no reader, no `node:` import. |
| `./contract` | plugin | `createShellApi({ owner, contract })` and its handle: `pages`, `rows`, `sections`, `toolDesigns`, `messageDesigns`, `cardStyles`, `transforms`, `store`, `repaint()`, `report()`. |
| `./reader` | host | `readContributions({ order })`, `readContributionReport()`, `setContributionReporter()`, `guard()`, and the `plugins.json` order parser. |
| `./forward` | host | `forwardToShellApi(seams, options)`: the v1 forwarder over the `ShellSeams` this package defines. |
| `./adopt` | host | `adopt(host)`: one snapshot delivery to a `ShellHost`; `getShellHost()` and `SHELL_HOST`. |
| `./bridge` | host | `shellApiExtension(pi)`: the session entry that attaches the contract to Gentle Shell's own extension surface. |

## A host

### Arm the bridge inside Gentle Shell

```ts
import { shellApiExtension } from "pi-gentle-shell-api/bridge";

export default shellApiExtension;
```

It registers the session hooks, the rail, the renderer and the design paths, and detects an older
bridge so two of them never fight over one session. A host member that is missing is recorded, never
thrown.

### Adopt a `ShellHost`

```ts
import { adopt } from "pi-gentle-shell-api/adopt";

const result = adopt(host); // { adopted, unsupported, dispose() } — never throws
```

`adopt()` is a snapshot: it delivers what the v2 registry holds at call time, keeping what it already
took across calls. A host that declares another contract version, a seam that throws and a v1 payload
are each reported in `unsupported` with one code, and a host that implements no seam is a legal host
(`no-seam` per surface).

### Read or forward the v1 box

`./reader` reads `globalThis[Symbol.for("gentle-pi.contributions/v1")]` and reports instead of
throwing; `./forward` drives the explicit `ShellSeams` (`addRows`, `addSidebarSection`), delivering
only validated contributions, each id at most once, in the owner order. `palette` and `header`
payloads are reported as `unsupported` until a seam exists for them.

## Where the state lives

The only shared state is on `Symbol.for` slots, read at use time: `gentle-pi.contributions/v1` for the
v1 box, `gentle-pi.shell-api/v2` for the v2 registry and `gentle-pi.shell-api/v2/host` for the adopted
host. The owner's document is one JSON file per owner under the config home, written atomically (see
[config](../../operations/config.md)).
