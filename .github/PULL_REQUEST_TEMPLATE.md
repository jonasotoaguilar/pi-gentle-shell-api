## Summary

<!-- What this PR does and why, in a few lines. -->

## Linked issue

<!-- Optional. `Closes #N` closes the issue on merge; `Refs #N` does not. Delete this section if there is none. -->

## Type

- [ ] `feat`: new capability
- [ ] `fix`: bug fix
- [ ] `docs`: documentation only
- [ ] `refactor` / `perf`: no behavior change
- [ ] `test` / `build` / `ci` / `chore`: tooling and housekeeping

## Changes

| File / area | What changed |
| --- | --- |
| `path/to/file` | Brief description |

## Test plan

Commands actually run, with the real result:

```bash
npm run typecheck && npm run build && npm test && npm run pack:check
```

- [ ] Typecheck, build, tests and pack check pass
- [ ] A new or changed rule has a test that failed before the change (RED) and passes now
- [ ] Docs under `docs/` are updated and `docs-check` reports nothing stale
- [ ] No module-scope mutable state, no `node:` import in the plugin entry, no runtime dependency
- [ ] No authority surface is exposed (permissions, review, model routing, and the like)

## Checks that run on this PR

| Check | What it enforces |
| --- | --- |
| `CI` | Typecheck, build, tests and pack check on Node 22 and 24 |
| `PR checks` | Branch name `type/description` and a Conventional Commit PR title |

## Notes for reviewers

<!-- Optional. Anything that deserves extra attention. -->
