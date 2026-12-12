---
title: System context (C4 level 1)
owner: jonasotoaguilar
sources:
  - reference/b-plugin-contract-pr3248/docs/plugin-api.md
  - src/forward.ts
verified: fcb86fc
status: draft
---

# System context

`pi-gentle-shell-contract` is a build-time library. Plugin authors depend on it while they
build; at runtime its code lives inside each plugin and meets the other plugins' copies
in one process-wide slot that Gentle Shell reads.

```mermaid
flowchart LR
    author(["Plugin author"])
    owner(["Plugin owner<br/>installs several plugins"])
    pkg["<b>pi-gentle-shell-contract</b><br/>contribution protocol"]
    plugin["Plugin package<br/>(inlines the protocol)"]
    host["Gentle Shell<br/>(external)"]
    npm["npm registry<br/>(external)"]
    author -->|"devDependency, build"| pkg
    pkg -->|"inlined into dist"| plugin
    plugin -->|"contribute() into the shared slot"| host
    owner -->|"plugins.json order"| host
    pkg -->|"published with provenance"| npm
```

| Actor or system | Role | Integration | Owner |
| --- | --- | --- | --- |
| Plugin author | Builds a plugin that adds rows or a sidebar section | devDependency, bundler | plugin author |
| Plugin owner | Installs plugins, orders them | `plugins.json` in the host config home | the user |
| Gentle Shell | Reads the box, paints customize and sidebar | `globalThis[Symbol.for("gentle-pi.contributions/v1")]`, plus the seams it exposes itself | Gentle-Programming |
| npm registry | Distributes this package | Trusted Publishing (OIDC) | jonasotoaguilar |

## Open questions

- Which host version first reads the box? Neither the repository `main` (`e4f8a4b29`) nor the installed v5.3.0 mentions it. TBD (owner: jonasotoaguilar).
