# opsh v0.3.0

This release adds safe external integrations, declarative packages, and a stable machine-readable CLI event contract.

## Highlights

### MCP integration

- Connect to stdio and streamable HTTP MCP servers.
- Configure servers in `~/.config/opsh/mcp.yaml`, or trust project `.opsh/mcp.yaml` with `opsh trust`.
- Manage servers with `opsh mcp add|list|remove|tools|test`, and inspect them in `/mcp`.
- Discovered tools are exposed as `mcp__<server>__<tool>` and always run through `ToolExecutor`, capability policy, approvals, redaction, result caps, timeouts, and audit.
- MCP tools default to `modifying`: `build` asks before each call, while `plan` hides and blocks them. Only tools explicitly listed in the operator's `readOnlyTools` skip approval, and every call is still audited.
- MCP connections can never expand the SSH target set or alter approval mode/policy.

### Declarative packages

- Install packages from local paths, npm, or git via `opsh packages add|list|update|remove`.
- Packages bundle existing declarative resources: `skills/`, `commands/`, `runbooks/`, and `themes/`.
- No executable extension runtime is included; npm installs use `--ignore-scripts` and git `.git` metadata is excluded.
- Package contents are SHA-256 hash-checked and installed into content-addressed storage; changed content is skipped until `opsh packages update`.
- Project declarations in `.opsh/packages.yaml` require `opsh trust`, which invalidates when the file changes.
- `/packages`, `/context`, and `/status` show package state and provenance; `/reload` refreshes packages and themes.

### Headless automation contract

- `opsh exec --json`, `opsh runbook run --json`, and `opsh daemon follow --json` now emit versioned JSON Lines records: `schemaVersion: 1`, `runId`, `sessionId`, monotonic `seq`, `type` (`started`, `event`, `result`), and `data`.
- `result` records include status, exit code, exit reason, task id, summary, and usage.
- `opsh exec --detach --json` emits the started record for later `opsh daemon follow`.
- Redaction is applied as a final safety net; stdout carries protocol records only and diagnostics stay on stderr.
- `opsh runbook validate --json` and `opsh runbook run --dry-run --json` also include `schemaVersion: 1`.

## Upgrade notes

- Project-scoped MCP and package configuration require an explicit `opsh trust` approval; previously no MCP/package files existed, so existing configs are unchanged.
- `opsh exec --json` and `opsh daemon follow --json` now wrap events in the versioned envelope instead of printing raw agent events. Update scripts to read `record.type` and `record.data`; the public HTTP/SSE API v1 is unchanged and additive (`mcpStatus` / `POST /api/mcp/status`).
- Existing `AGENTS.md`, skills, custom commands, runbooks, sessions, hosts, and model configuration remain compatible.
- Public API v1 remains compatible; new MCP methods are additive.

## Verification

- `npm run typecheck`
- `npm run lint`
- `npm test`
- `npm run build`
- Native TUI verification on Node.js 26.4+ for `/mcp`, `/packages`, `/context`, `/reload`, and approval dialogs (required before release because the release environment may not support OpenTUI Node FFI).
