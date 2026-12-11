# Reference snapshot (read-only input, not shipped)

This file is the only document here. The folder below is a frozen copy of the
source this package is built from. Nothing here is published (`files` in
package.json must not list `reference/`) and nothing here is edited: the package is
written fresh in `src/`, and this is the ground truth to port from and to test against.

| Folder | Source | Commit | Why it is here |
| --- | --- | --- | --- |
| `b-plugin-contract-pr3248/` | `Gentleman-Programming/gentle-shell` PR #3248 (`feat/plugin-contract`, closed unmerged 2026-11-21), ref `refs/pull/3248/head` | `b1df0f53c` | The collision and compatibility design: `gentle-pi.contributions/v1`, `owner.name` ids, `duplicate-id`, declared order, fail-closed reads, audit. |

The PR's host-side reader tests (customize, sidebar, palette, header) are not copied: they
test gentle-shell's readers, not this package. Recover them from the PR ref if needed:
`git fetch upstream refs/pull/3248/head` in the gentle-shell checkout.
