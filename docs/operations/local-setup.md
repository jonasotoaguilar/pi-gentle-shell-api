---
title: Local setup
owner: jonasotoaguilar
sources:
  - package.json
  - tsconfig.json
  - tsconfig.build.json
  - scripts/pack-check.mjs
  - scripts/docs-check.mjs
verified: 4f2e56f
status: draft
---

# Local setup

Requirements: Node `>=22.18.0` (the tests run TypeScript directly through native type stripping) and npm.

```bash
npm ci
```

## Commands

| Command | What it does |
| --- | --- |
| `npm run typecheck` | `tsc -p tsconfig.json`: strict, `noUncheckedIndexedAccess`, covers `src` and `tests`, emits nothing. |
| `npm run build` | Removes `dist/` and emits ESM plus `.d.ts` with `tsc -p tsconfig.build.json`. |
| `npm test` | `pretest` builds first, then `node --test "tests/**/*.test.ts"`. |
| `npm run pack:check` | `npm pack --dry-run`: fails on a stray file in the tarball, a missing `dist/*.js` or `dist/*.d.ts`, or a runtime dependency. |
| `npm run docs:check` | `node scripts/docs-check.mjs --strict`: fails when a document in `docs/` is stale, has no front matter, has a broken relative link or a malformed Mermaid block. |

The full gate before a pull request (CI runs the first three):

```bash
npm run typecheck && npm test && npm run pack:check && npm run docs:check
```

## Workflows

`actionlint .github/workflows/*.yml` must stay clean. The release scripts are plain bash: `bash -n` and `shellcheck scripts/release-*`.

## Things that surprise people

- `npm test` rebuilds `dist/`, because the packed-artifact test installs a real tarball.
- `prepack` builds `dist/` before `npm pack` and `npm publish`, so packing from a clean
  tree still ships the code; without it the tarball is `package.json`, `README.md` and
  `LICENSE` only, and `exports` then point at files the tarball does not carry.
- `tests/packed-artifact.test.ts` creates scratch projects under the system temp directory and removes them; it needs `tar` on the PATH.
- `docs:check` counts uncommitted changes too: a document whose `sources` include a file you have edited or added but not committed is reported stale, so a documentation pass verifies at the commit that carries the change it describes.
- `reference/` is a frozen snapshot of the PR #3248 contract. Never edit it.
