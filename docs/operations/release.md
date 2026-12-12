---
title: Release
owner: jonasotoaguilar
sources:
  - .github/workflows/release.yml
  - .github/workflows/ci.yml
  - scripts/release-preflight
  - scripts/release-publish
  - scripts/release-verify
  - package.json
  - .github/workflows/pr-checks.yml
verified: 4f2e56f
status: draft
---

# Release

Nothing publishes on its own. A release is a `vX.Y.Z` tag the owner pushes (ADR 0005). The
skill that owns the procedure is `release`; this page records what this repository wires.

```mermaid
flowchart LR
    tag["Owner pushes tag vX.Y.Z"] --> pre["preflight job<br/>scripts/release-preflight"]
    pre --> rel["release job (environment: release)<br/>npm publish --provenance, then scripts/release-publish"]
    rel --> ver["verify job<br/>npm view, scripts/release-verify"]
```

## What each script checks

| Script | Checks |
| --- | --- |
| `release-preflight` | tag is `vX.Y.Z` and equals `package.json` version; `repository` names the public repo (case-sensitive, for provenance); `license` set; **zero runtime dependencies**; typecheck, build, tests; `npm pack --dry-run` lists `dist/` and none of `reference/`, `odd/`, `docs/`, `tests/`, `scripts/`; CI green on the exact commit. |
| `release-publish` | Creates the GitHub Release with generated base notes, idempotently. |
| `release-verify` | The release exists; the tag points at the released commit; npm `latest` equals the version; and the **published tarball** ships every file its `exports` declares. The packument read is polled for up to 5 minutes, because `npm publish` returns before every replica of `npm view` serves the new version. |

The workflow publishes to npm itself, idempotently: if `npm view name@version` already
answers, it skips the publish and still creates the GitHub Release. The publish job
installs `devDependencies` (`npm ci`) before packing, because `prepack` builds `dist/`
with `tsc` there and that job starts from a clean checkout: preflight's build lives in
another job's workspace and is not carried over.

`package.json` declares `prepack: npm run build`, so `npm pack` and `npm publish` build
`dist/` first from any state. Without that hook a publish from a clean tree ships
`package.json`, `README.md` and `LICENSE` only, and `exports` then point at files the
tarball does not contain: that is how `0.1.0` was published empty before this guard
existed. A by-hand publish must keep the hook in place, because it bypasses
`release-preflight` and its `dist/` check.

## One-time setup (owner)

1. Create the protected environment `release` in the GitHub repository.
2. Make sure `package.json` has the right `repository` (public URL), `license` and `files` **before the first publish**: they are immutable with the version.
3. The first publish of this name happened **by hand** and is history: `0.1.0` of
   `pi-gentle-shell-api` is on npm, published without a tag and without provenance, before the
   `prepack` guard existed. npm cannot bootstrap OIDC, so that publish is what step 4 binds to;
   nothing here needs to publish by hand again.
4. Bind the npm trusted publisher to this repository, workflow filename `release.yml`, environment `release`.
5. Cut the next version **within 2 days**: npm expires a trusted-publisher configuration that has not completed a publish in that window.

## Cutting a release

Follow the `release` skill: version and docs aligned, preflight green, then an annotated tag
on the exact commit, push the tag, watch the run to a terminal state
(`gh run watch <run-id> --exit-status --compact`), then curate the release notes on the
published release from the skill's template.

## Rollback

A published version is immutable. Fix the cause and cut the next patch. Re-running the same
tag is safe because the publish step is idempotent. Never delete a published version, and
never move or delete a tag without an explicit decision.

## Name availability

`pi-gentle-shell-api` is taken by this package: `0.1.0` was published by hand and empty, before this
workflow and its `prepack` guard existed (L2, L3 of the feature document), and it never carried a tag,
so the next version is the first release this repository cuts. The earlier name
`pi-gentle-shell-contract` was free when checked (`npm view pi-gentle-shell-contract` answered `E404`,
2026-12-11, open question O5) and stays unpublished: nothing to deprecate and no redirect to keep
alive.
