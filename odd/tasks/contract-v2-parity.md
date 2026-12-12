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
| T10 | Host seam: `ShellHost`, `adopt()` in `./adopt`, unsupported payload reporting | S1, S3 | worker | |
| T11 | Migration: v1 box read compatibility, migration note (the old package name is unpublished, nothing to deprecate), consumer migration note for `pi-odd-workspace` | S3, S7 | inline | |
| T12 | Docs verified against the tree, `docs:check --strict` green | S6, S7 | inline | |
| T13 | Release `0.1.0` of the renamed package through `release.yml` (OIDC, provenance) and notify the odd-worktree session | S7 | inline | |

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
