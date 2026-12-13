---
title: 0001 — A devDependency inlined at build
owner: jonasotoaguilar
sources:
  - package.json
  - tests/packed-artifact.test.ts
verified: 4d1fe57
status: draft
---

# 0001. A devDependency inlined at build

- **Status:** accepted
- **Date:** 2026-12-11
- **Deciders:** jonasotoaguilar
- **Affects:** every plugin project that adds to Gentle Shell; the package's build and tarball

## Context

The owner's words (L2, L3 of the feature document): no dependency, a reusable component
copied into each plugin project, and "un paquete npm que usa el proyecto en vez de pi".
Pi loads each extension with `moduleCache: false`, so plugins cannot share a module
instance; and it is not verified that `pi install npm:` resolves a published package's
dependencies.

## Decision

We will publish `pi-gentle-shell-api` as an npm package that a plugin project lists in
`devDependencies`. The plugin's build inlines it, and the plugin's published
`package.json` keeps `dependencies: {}`. Shared runtime state lives in a `Symbol.for`
slot, so N inlined copies still meet in one place.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Paste a copy into every plugin | The copies drift with no signal; a fix needs N edits. |
| A runtime `dependency` | Depends on Pi resolving transitive packages at install, which is unverified; adds a `node_modules` to the install. |
| One bigger plugin package | Defeats the goal: independent plugins that coexist. |

## Consequences

- **Good:** no runtime resolution risk; a change is a semver bump.
- **Bad:** each plugin carries its own copy, so per-copy state is a bug class; a bundler step is needed in the consuming project.
- **Follow-ups:** T7 proves the claim on a packed plugin; ADR 0004 governs state.

## Verified on the packed artifact

`tests/packed-artifact.test.ts` (T7) checks the claim on the real tarball, not on `src/`:
it runs `npm pack`, installs the tarball as a devDependency of two scratch plugin
projects (`acme-one`, `acme-two`), bundles each with esbuild (a devDependency of this
repository, never a runtime dependency), and asserts that no bare `pi-gentle-shell-api`
specifier and no `node:` specifier survives in either bundle, that both plugin
manifests keep `dependencies: {}` and publish only `dist/`, and that the two inlined
copies meet in one `Symbol.for` box and round-trip through the installed reader. It
also reads the packed manifest: every subpath `exports` names is a file the tarball
really carries (a dangling path is how `0.1.0` shipped a package with no code), and the
host-side `./bridge` entry must be one of them. The scratch projects live only under
`os.tmpdir()` and are removed in `after`.
