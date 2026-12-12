---
title: 0005 — Owner-triggered releases by OIDC
owner: jonasotoaguilar
sources:
  - .github/workflows/release.yml
  - scripts/release-preflight
  - scripts/release-publish
  - scripts/release-verify
verified: 56ed85a
status: draft
---

# 0005. Releases by npm Trusted Publishing, cut only when the owner asks

- **Status:** accepted
- **Date:** 2026-12-11
- **Deciders:** jonasotoaguilar
- **Affects:** `.github/workflows/release.yml`, `scripts/release-*`, the npm package settings

## Context

The owner said: use the `release` skill, with OIDC; "eso lo configuro yo, que deje el
workflow de github nomas y sacamos release cuando lo pida yo" (L1). The skill's npm asset
publishes through Trusted Publishing with provenance, no stored token.

## Decision

We will ship `release.yml` (the skill's `release-npm.yml`, adapted), the three hook scripts
and `ci.yml`. A release runs only on a `vX.Y.Z` tag the owner pushes. The workflow publishes
with `--provenance` and no npm credential; the owner configures the npm trusted publisher
(workflow `release.yml`, environment `release`) and publishes the first version by hand,
because npm cannot bootstrap OIDC (npm/cli#8544).

## Alternatives considered

| Option | Why not |
| --- | --- |
| Long-lived `NPM_TOKEN` | A stored credential; the OIDC shape is chosen so a broken binding fails loudly instead of falling back to a token. |
| Publish on every merge to main | The owner wants releases only on request. |

## Consequences

- **Good:** no secret to leak; provenance on every version after the first.
- **Bad:** the first version carries no provenance, and the trusted publisher expires if the next publish does not come within 2 days of configuring it.
- **Follow-ups:** [release operations](../operations/release.md).
