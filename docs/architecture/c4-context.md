---
title: System context (C4 level 1)
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/docs/plugin-api.md
  - src/forward.ts
  - src/adopt.ts
  - src/contract/registry.ts
  - src/bridge/index.ts
verified: 4f2e56f
status: draft
---

# System context

`pi-gentle-shell-api` is a build-time library for plugins and a runtime library for the host. Plugin
authors depend on it while they build; at runtime its plugin-side code lives inside each plugin and
meets the other plugins' copies in one process-wide slot. The host side of the package is what reads
that slot: `./bridge` attaches to the hooks Gentle Shell exposes and `./adopt` delivers to a
`ShellHost` seam where a host implements one.

```mermaid
flowchart LR
    author(["Plugin author"])
    owner(["Plugin owner<br/>installs several plugins"])
    pkg["<b>pi-gentle-shell-api</b><br/>shell api"]
    plugin["Plugin package<br/>(inlines the protocol)"]
    hostside["Host-side entries<br/>./bridge, ./adopt"]
    host["Gentle Shell<br/>(external)"]
    npm["npm registry<br/>(external)"]
    author -->|"devDependency, build"| pkg
    pkg -->|"inlined into dist"| plugin
    plugin -->|"registrations in one process-wide slot"| host
    host -->|"imports"| hostside
    hostside -->|"registers, arms, paints"| host
    owner -->|"plugins.json order"| host
    pkg -->|"published with provenance"| npm
```

| Actor or system | Role | Integration | Owner |
| --- | --- | --- | --- |
| Plugin author | Builds a plugin that adds rows, a rail section, a card style or a design | devDependency, bundler | plugin author |
| Plugin owner | Installs plugins, orders them | `plugins.json` in the host config home | the user |
| Gentle Shell | Paints customize and the rail; exposes the hooks the bridge attaches to | its own extension surface (`ctx.ui.custom`, the rail map, `ctx.ui.setStatus`, the tool and message renderer hooks) | Gentle-Programming |
| npm registry | Distributes this package | Trusted Publishing (OIDC) | jonasotoaguilar |

## Open questions

- Which host version first reads the box? Neither the repository `main` (`e4f8a4b29`) nor the installed v5.3.0 mentions it. TBD (owner: jonasotoaguilar).
