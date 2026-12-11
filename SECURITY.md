# Security policy

## Scope

This package parses untrusted contribution objects and a `plugins.json` text. It must fail closed and never throw into its host. A report is in scope when a crafted contribution or file can:

- make a read throw or hang the host,
- overwrite another plugin's contribution despite the first-wins rule,
- reach a host surface beyond adding rows or a sidebar section.

## Reporting

Please report privately through GitHub: **Security** tab, then **Report a vulnerability** on this repository. Do not open a public issue for a vulnerability. Expect an acknowledgement, then a fix in the next patch release.
