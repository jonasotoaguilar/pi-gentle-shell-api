---
title: 0001 — A devDependency inlined at build
owner: jonasotoaguilar
sources:
  - odd/tasks/shell-contract-package.md
verified: 6cbf5bb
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

We will publish `pi-shell-contract` as an npm package that a plugin project lists in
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
