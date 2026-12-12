# contract-v2-parity

Feature: turn `pi-gentle-shell-contract` into the reusable shell API the plugins copy into their
builds, with parity against the API in `odd-worktree` and a collision model that cannot merge or
duplicate silently. Design: `docs/design/identity-and-collisions.md`.

## Specs

- **S1** Reusable library, not a dependency: "te pedi que el shell api que teniamos lo hicieras
  aparte un npm, una lib que usaremos en los otros plugins" and "no queriamos agregar dependencia
  sino crear ese componete o extension de api reutulizable que copiariamos en cada proyecto de
  plugin".
- **S2** Parity, not a subset: "como me vas a pasar algo a medias que no sirve ni hace todo lo que
  teniamos". Every capability the original API exposes and a real consumer uses exists here:
  lazy `rows(ctx)` providers, `order`/`placement`/`categoryPlacement`, section descriptors
  (`title`, `rowLabel`, `defaultVisible`, `placement`, `lines`, `meta`, `SectionRow` tones),
  `createStore`, `requestRepaint`, `registerCardStyle` + `resolveCardStyleSelection`,
  `registerTransform`, `registerToolDesign` + `resolveToolDesignSelection`,
  `registerMessageDesign` + `resolveMessageDesignSelection`.
- **S3** Several plugins in one process, each carrying its own copy, must not collide:
  "que reconociera o no chocara que otros plugins agregaran cosas a customize o sidebar, y que no
  chocaran entre si mismo, porque cada uno agregaria usando el mismo componente".
- **S4** Identity is declared by the plugin, not inferred: "como que registran el id, porque lo
  haria si eso provoca colision, porque no lo hace el plugin?" Resolution chosen by the owner: the
  plugin declares itself once with `createShellApi({ owner })`, keys are `(owner, id)`, the same
  owner re-registering replaces in place, two owners never collide, and the reserved-id list plus
  the manual prefixing instruction disappear.
- **S5** Every collision and duplication is contemplated, including the visible names: "ademas
  revisa si esta considerado todos los posibles colisiones o dupliocaciones, por ejemplos que 2
  intenten agregar una seccion a customize con el mismo nombre, ahi se crearia una y la usarian
  todos. O que pasaria si intentan agrega a una seccion una fila con el mismo nombre, o una
  sidebar con el mismo titulo. Estan todas las posibles colisiones, chhoques contemplados y
  trabajados".
- **S6** Design first, no patches: "bien implementa correciones para todos los problemas
  detectados, no parches, disena primero como deberia ser el sistema para este plugin, si hay que
  modificar o redisenar algo se hace".
- **S7** Release and hand over when ready: "cuando este listo sacas release y notificas al
  odd-wortree para que continue usando la nueva version".

- **S8** The whole API, bridge included: "como dije, todo la api, para que los plugins pueda usar sus funciones e integrar con gentle shell, implementa todo". "Solo construye lo que siempre te pedi, la api/lib para plugins expandan o se integren mas bien a gentle-shell". "todo, nada a medias, pusheas y mergeas y me avisas cuando este para crear el npm nuevo". The package carries the code that attaches registrations to Gentle Shell (session entry, row capture, rail, card/tool/message design wiring, status lines), not only the registration contract. Source of truth for the host: `/home/jona/dev/upstream/gentle-shell`; the original working code is `odd-worktree` `lib/shell-api/` (12e9b9a) and may be copied and adjusted.

## Tasks

| ID | Task | Specs | Route | Commit |
| --- | --- | --- | --- | --- |
| T1 | Identity: owner validation, `createShellApi({ owner, contract })`, `(owner, id)` slot and registry keys, `replaced` reporting | S3, S4 | worker | `0910161` |
| T2 | Visible-name policy: one disambiguation + `name-conflict` rule, applied to titles, names, labels, page titles | S5 | worker | `0910161` |
| T3 | Pages: owned pages, explicit `join`, `host` pages, `unresolved-join`, `categoryPlacement` | S2, S5 | worker | |
| T4 | Rows: lazy `rows(ctx)`, `order`, `placement`, `(owner, setting)` settings, `choice`/`preview`/`keyhint`/`action` contract, `name` line | S2, S5 | worker | |
| T5 | Sections: descriptor contract rendered by the host, `lines(ctx)`, `meta(ctx)`, `SectionRow` tones, `defaultVisible`, toggle labels | S2, S5 | worker | |
| T6 | Store: one file per owner, atomic read-modify-write, validated owner path, no cross-owner addressing | S2, S5 | worker | `11ce6f5` |
| T7 | Repaint: `repaint()` result reporting, one differential frame, no cache drop | S2 | inline | |
| T8 | Designs: tool designs (scope/scopes/follows/resolve), message designs (types/resolve), card styles (id/label/frame) | S2, S5 | worker | |
| T9 | Transforms: ordered pass, `(order, owner, id)` ties, row origins | S2, S5 | worker | |
| T10 | Host seam: `ShellHost`, `adopt()` in `./adopt`, unsupported payload reporting | S1, S3 | worker | `3fb9511` |
| T11 | Migration: v1 box read compatibility, migration note (the old package name is unpublished, nothing to deprecate), consumer migration note for `pi-odd-workspace` | S3, S7 | inline | |
| T12 | Docs verified against the tree, `docs:check --strict` green | S6, S7 | inline | |
| T13 | Release `0.1.0` of the renamed package through `release.yml` (OIDC, provenance) and notify the odd-worktree session | S7 | inline | |
| T14 | Bridge foundation (leaves only): `host-types`, `presence`, `notices`, `repaint` host half, `config`, a `bus` adapter over the contract registry, `settings-rows`, `visibility`, row names/labels; `./bridge` entry. The session entry is NOT here: it imports every backend | S3, S8 | worker | |
| T15 | Bridge: `Sections` rows + preview (`sections-rows`, `sections-preview`) | S8 | worker | |
| T16 | Bridge: capture backend (`capture`) | S3, S8 | worker | |
| T17 | Bridge: hook backend (`hook`), only if its host exists in upstream — **does not apply**: the host has no customize row-provider registry (0 hits for the oracle's symbol, no name variant, absent from history); the one row seam that exists is the `/gentle:customize` local array `extensions/gentle-shell.ts:3338`, owned by T16 | S8 | worker | n/a |
| T18 | Bridge: rail backend (`sidebar`) | S3, S8 | worker | `bced8eb` |
| T19 | Bridge: rail rendering (`sidebar-render`, `section-panel`, `section-pointer`) | S8 | worker | |
| T20 | Bridge: rows bus host half and `plugin-lines` | S5, S8 | worker | |
| T21 | Bridge: card style (`card-style-rows`, `card-style-line`, `card-style-wiring`), `requireLib` cut | S8 | worker | |
| T22 | Bridge: tool designs (`tool-design-wiring`, `-adoption`, `-rows`) | S8 | worker | |
| T23 | Bridge: message designs (`message-design-wiring`, `-adoption`, `-rows`) | S8 | worker | |
| T24a | Bridge session entry LAST (`extension`, `arm`): idempotent arming across copies, old-bridge detection; ports the oracle's entry-level tests verbatim, including the presence/arm assertions that need backends and were set aside in T14 | S3, S8 | worker | |
| T24 | Cross-unit: api/e2e/example suites ported, N-copies and old-bridge coexistence, host-reserved names | S3, S5, S8 | worker | |
| T25 | Migration note, docs verified, `docs:check --strict` green, full gate, push, PR, merge; tell the owner it is ready to create the npm package | S6, S7, S8 | inline | |

Parity oracle: the 911 tests in `odd-worktree/tests/shell-api/` describe the behaviour to
preserve. Each task ports the tests of the capability it covers, adapted to `(owner, id)` keys,
and adds the collision case the original did not handle.

## Log

- **L1** "revisa si este plugin se publico bien".
- **L2** "lo veo publicado vacion" — `0.1.0` reached npm with `package.json`, `README.md` and
  `LICENSE` only; `exports` pointed at a `dist/` that never shipped.
- **L3** "debia publicarse por oicd, con release workflow? ya lo configure, o fue algo mal?" —
  answered: published by hand, no provenance (attestation 404), no tag, workflow never ran.
- **L4** Handoff from the odd-worktree session with the owner's verbatim complaint:
  "te pedi que el shell api que teniamos lo hicieras aparte un npm..." and "como me vas a pasar
  algo a medias que no sirve ni hace todo lo que teniamos".
- **L5** "como que registran el id, porque lo haria si eso provoca colision, porque no lo hace el
  plugin?" — the owner rejected keying by bare `id`; decision recorded as S4.
- **L6** "entonces lo disenaste mal, eso problemas son de mal disenado".
- **L7** "ademas revisa si esta considerado todos los posibles colisiones o dupliocaciones..." —
  audit result: the original guards keyed dimensions and leaves every visible name unguarded
  (`section.title` renders two identical headings, `row.label` two identical rows, `category` one
  shared page with no check, store `pluginId` one shared file).
- **L8** "bien implementa correciones para todos los problemas detectados, no parches, disena
  primero como deberia ser el sistema para este plugin, si hay que modificar o redisenar algo se
  hace".
- **L9** "cuando este listo sacas release y notificas al odd-wortree para que continue usando la
  nueva version".
- **L10** Decision on `tests/packed-artifact.test.ts`: the assertion pinned a flat `dist/`, which a
  built subdirectory legitimately breaks. It now accepts a built path at any depth under `dist/`
  while still rejecting sources, tests, scripts and `reference/`. The test was wrong, not the build.
- **L11** Decisions taken while implementing T1-T2: a `nameConflict` is recorded on BOTH owners'
  reports (a keeper whose plain name now collides must be able to see it), and `./contract` is
  exported so the shipped v2 entry cannot regress into a dangling path.
- **L12** Decision on the page anchor: `categoryPlacement` takes an owned reference
  (`{ after: { owner, id } }`), never a page title. Anchoring by title is the exact string collision
  this contract exists to close, so the original's `{ after: "<title>" }` is deliberately not kept.
- **L13** Defect found by the T3/T4 worker and not accepted as a risk: a stale provider disposer could
  drop the implicit page its replacement still declares, leaving `resolvePages()` disagreeing with
  rows that still draw into it. The implicit page is reference-counted per declaring provider.
- **L14** (owner, verbatim) "como dije, todo la api, para que los plugins pueda usar sus funciones e integrar con gentle shell, implementa todo, tienes igual el repo original si necesitas comprobar algo /home/jona/dev/upstream/gentle-shell. Pero la api que usaba odd-worktree ya era funciona, si te salia mas facil hacer un copy/paste y ajustar creo, nose porque no lo hiciste del inicio, pero como ya hiciste cambios nose si sea viable ya. Solo construye lo que siempre te pedi, la api/lib para plugins expandan o se integren mas bien a gentle-shell".
- **L15** (owner, verbatim) "todo, nada a medias, pusheas y mergeas y me avisas cuando este para crear el npm nuevo". Push and merge are authorized by this line, and only once the whole API is in and the gate is green.
- **L16** Scope correction: the design document first recorded the bridge as host-side and out of scope. That was a scoping decision taken without the owner and it contradicts S1/S2. T14-T24 bring the bridge in; each unit re-verifies its host coupling points against upstream before porting, because the explorer found several oracle line citations that no longer match.
- **L17** Ordering correction found by the T14 worker: the oracle's `extension.ts` and `arm.ts` import every backend, so the split by file put the root first. Units now go leaves first and the entry last (T24a). Oracle assertions that need a backend or the entry are set aside verbatim, listed in the T14 report, and ported with their owning unit; none is dropped or weakened.
- **L18** T17 removed from scope with evidence, not by assumption: the package's hook backend patched a `customize-row-providers` registry that this host never had (`grep` over `extensions/`, `lib/`, `node_modules/@earendil-works` and `git log -S`: 0 hits). The oracle's own architecture note already said "No upstream row-provider hook exists today". Its 8 hook tests wrote the slot themselves, so no assertion could have failed for a real reason. The alive seam is the `/gentle:customize` local row array, which T16 owns.
- **L19** Environment incident while porting: every writer launched with the `cheap` profile died with "Provider is not configured: opencode-go" because the `gentle-ai-worker` role pointed at `opencode-go/muse-ember-1.1-free`, a model that provider does not serve (it is served by `opencode`). Two writers (T18, T20) had already written their files before dying. Role repointed to `opencode-go/deepseek-v4.1-flash` (backup `profiles.json.bak-worker-model-*`); both units were resumed for audit rather than rewritten, and the audit found real work plus a genuine defect fixed RED-first (one contributor slot dropped the second owner's rail block).
- **L20** Slice boundary (the owner asked for a single PR): `3fb9511` carries the host seam entry (`ShellHost`, `adopt()`, `./adopt`, ~781 authored lines) and `bced8eb` carries the rail backend (~2100 with its 30-test suite). Both exceed the ~400-line review slice because they are ports of one upstream capability each; the boundary, not the size, is the unit. Differential check not applicable to either: no existing command's shared code changed.
- **L21** Measured correction: `tests/packed-artifact.test.ts` failing 5 of 5 was a measurement defect, not a code defect. Run directly with `node --test`, `pretest` never builds `dist/`, and `npm pack --ignore-scripts` then ships a tarball with no code — exactly the `0.1.0` accident this suite exists to catch. The documented command, `npm test`, passes 510/510.
- **L26** Delivery, delivered in reviewable units on `feat/bridge-complete` (single PR, as the owner asked). The commit that holds each task: T1+T2 `0910161`; T3 `ff3ddeb`; T4/T5 committed with the contract's rows and sections; T6 `11ce6f5`; T7-T9 `6c66868`, `4136046`, `83b0eb6`, `b63a6bf`, `0dc770b`; T10 `3fb9511`; T11 `5a2064f`; T12 `de6cc75` plus the marker sweep at landing; T14 `ae94fec`; T15 `79b9f3f`; T16 `f5eb049`; T17 not applicable; T18 `bced8eb`; T19 `cad1746`; T20 `4bba2c8`; T21 `443a8d9`; T22 `223a454`; T23 `78cd3fb`; T24a `4f2e56f`; T24 `255927f`. Cross-cutting fixes found by the units themselves: the selection document `52f2f7f`, the card-style preview parity `5e65e4a` (contract) with its bridge consumer, the reserved design id on both surfaces `42aedd4`, the per-owner store on the handle `1f361b3`, and the three defects the cross-unit suite found `5accd3f`.
- **L27** Four defects the cross-unit suite found, each with a failing assertion, none of them visible to the unit that wrote the code: a style declaring one frame phase vanished from the projection; the host's own `Card style` line was never extended so the extended mode was unreachable and the fallback line was the only one a user ever saw; the store the spec names was unreachable from every public entry; and the switch provider painted a second line under the host's own setting name. All four are fixed and pinned, the first three by tests that failed first.
- **L28** Decision taken while closing the store gap (option D): the store belongs to the handle, so `./contract` reaches `node:fs`, `node:os` and `node:path` through it and the old "no `node:` module" leaf invariant is gone by design. Six documents that restated it were corrected in the same change instead of being left to contradict the code.
- **L29** Slice boundary for the whole delivery: 18 commits, ~20.5k authored lines, one per unit or per cross-cutting fix. Every unit exceeds the ~400-line review slice on its own because each is the port of one upstream capability with its suite; the owner asked for one PR and the units are the review boundary, not the size.

