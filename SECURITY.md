# Security policy

## Reporting a vulnerability

Please report security issues privately through
[GitHub's private vulnerability reporting](https://github.com/eran132/opsdraw/security/advisories/new)
rather than in a public issue. You should get a first reply within a week.

Include what you can: the affected package (`opsdraw`, `opsdraw-mcp`, the app or the desktop
shell), a way to reproduce, and the impact you see.

## Scope

Things that are in scope:

- The MCP server escaping its root (`OPSDRAW_ROOT`) through paths or symlinks.
- Script or style injection through diagram files, imported icon packs (SVG) or exports.
- The desktop shell reading or writing files the user did not pick.
- The CLI or GitHub Action executing anything from the infrastructure code it reads (HCL, YAML
  and JSON are parsed, never evaluated).

Vulnerabilities in dependencies are tracked by Dependabot; a report is still welcome if one is
exploitable through OpsDraw.

## Supported versions

Only the latest release of each package receives fixes.
