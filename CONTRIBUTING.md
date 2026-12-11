# Contributing

Thanks for helping. This package is small on purpose: read
[`docs/prd.md`](docs/prd.md) for what it is and is not, and
[`docs/features/contribution-contract/`](docs/features/contribution-contract/README.md)
for the rules before proposing a change to the contract.

## Setup

```bash
npm ci
npm run typecheck && npm run build && npm test && npm run pack:check
```

`npm test` builds first (`pretest` runs `npm run build`), because the packed-artifact
test needs a fresh `dist/`; running `npm run build` yourself is still fine.

Node `>=22.18.0` is required: the tests run TypeScript directly through Node's native type stripping.

## Ground rules

- **Test first.** A new or changed rule starts with a test that fails for the right reason, then the code that makes it pass. Tests assert every observable effect, through the public entries, never internal storage.
- **No runtime dependencies**, no `node:` import in the plugin entry or the reader, and no module-scope mutable state (a test enforces it).
- **Additive contract.** Core keys stay read-only for plugins. Nothing exposes an authority surface.
- **Docs travel with the code.** Update `docs/` in the same PR; every document carries `sources` and `verified` front matter.
- `reference/` is a frozen snapshot: do not edit it.

## Branches, commits and pull requests

- Branch: `type/description`, lowercase `a-z0-9._-`, where type is one of `feat fix chore docs style refactor perf test build ci revert`.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org/), in English, one work unit each with its tests and docs.
- The PR title is a Conventional Commit too. The `PR checks` workflow verifies the branch name and the title; `CI` runs typecheck, build, tests and the pack check on Node 22 and 24.
- Keep a PR reviewable: about 400 changed lines. Split larger work into a chain.

## Releases

Maintainers only. A release is a `vX.Y.Z` tag pushed by the owner; see [`docs/operations/release.md`](docs/operations/release.md). Nothing publishes on its own.
