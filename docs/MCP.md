# MCP integration

`opsh` can connect to [Model Context Protocol](https://modelcontextprotocol.io) servers and expose their tools to the agent. MCP tools are external integrations: every call goes through the same `ToolExecutor`, capability policy, approval manager, redaction, timeout handling, and audit path as built-in tools. An MCP server cannot change the target set, approval mode, or available host scope.

This first MCP version supports **tools** only. MCP resources, prompts, sampling, elicitation, and OAuth login are not exposed.

## Configuration

MCP configuration lives in its own YAML file, separate from `config.yaml`:

| Layer | Location |
| --- | --- |
| User | `~/.config/opsh/mcp.yaml` |
| Project | `<workspace>/.opsh/mcp.yaml` |

`$XDG_CONFIG_HOME` replaces `~/.config`. Project entries are loaded only after the project is trusted with `opsh trust`. Trust is tied to a hash of `.opsh/mcp.yaml`; any edit invalidates it until you review the file and run `opsh trust` again.

```yaml
version: 1
servers:
  docs:
    transport: stdio
    command: uvx
    args: [docs-mcp]
    env:
      DOCS_TOKEN: "${DOCS_TOKEN}"
    timeoutMs: 60000
    readOnlyTools: [search_docs]
    description: Internal documentation search

  monitoring:
    transport: http
    url: https://mcp.example.internal/mcp
    headers:
      Authorization: "Bearer ${MONITORING_TOKEN}"
    timeoutMs: 30000
    readOnlyTools: [query_alerts, get_host]
    description: Monitoring and alert tools
```

Fields:

| Field | Applies to | Meaning |
| --- | --- | --- |
| `transport` | all | `stdio` or `http` (streamable HTTP). Required. |
| `command` | stdio | Executable name or path. It is not a shell command string. |
| `args` | stdio | Argument array. |
| `env` | stdio | Environment overrides added to the safe default environment. Use `${VAR}` for secrets. |
| `url` | http | `http://` or `https://` MCP endpoint. |
| `headers` | http | Request headers. Use `${VAR}` for secrets. |
| `timeoutMs` | all | Per-request timeout, default `60000`, minimum `100`, maximum `600000`. |
| `readOnlyTools` | all | Exact MCP tool names the operator explicitly treats as read-only. |
| `description` | all | Optional short description shown in `/mcp`, `/context`, and listings. |
| `enabled` | all | Set `false` to keep the entry without connecting to it. |

Server names are 1–64 letters, digits, underscore, or dash, starting with a letter or digit. Project entries override user entries with the same name. An invalid project override is skipped rather than falling back to the user entry.

`${VAR}` references are expanded from the environment when `opsh` loads the server configuration. Missing variables skip that enabled server with a clear warning; the variable name is shown, never its value. Disabled entries are not expanded or connected. Do not paste literal tokens into `mcp.yaml`: use `${VAR}` and set the variable in the shell or service that starts opsh/its daemon.

Stdio servers run as local processes with the operator's privileges. Only the safe default environment variables plus `env` are passed, and the launch workspace is the working directory. The server's stderr is retained as bounded diagnostics for connection errors, not as normal model output.

## Managing servers

```bash
# stdio server
opsh mcp add docs -- uvx docs-mcp

# stdin arguments can be passed after --; use --env KEY='${VAR}' for secrets
opsh mcp add docs --env DOCS_TOKEN='${DOCS_TOKEN}' -- uvx docs-mcp

# HTTP server
opsh mcp add monitoring --url https://mcp.example.internal/mcp \
  --header 'Authorization=Bearer ${MONITORING_TOKEN}' \
  --read-only-tool query_alerts

# project-scoped entry (then trust the project)
opsh mcp add shared --project -- node server.js
opsh trust

opsh mcp list
opsh mcp tools docs
opsh mcp test docs
opsh mcp remove docs
```

`mcp add` accepts `--command`/`--arg` for scripted calls, `--timeout <seconds>`, `--description`, `--disabled`, `--project`, and `--force`. Existing entries are not replaced without `--force`. `mcp list --json` and `mcp tools <name> --json` produce machine-readable output without environment or header values.

## /mcp and /context

- `/mcp` connects enabled servers through the task server, then lists configured servers with source, transport, state, and tool count. Selecting a server opens its discovered tools, each marked `read-only` or `asks`.
- `/context` includes configured MCP servers, their state and tool count, and any configuration warnings alongside `AGENTS.md`, skills, and custom commands.
- `/reload` re-reads MCP configuration, resets connections, reconnects enabled servers, and reports the refreshed state. Credential values are still never displayed.

The TUI only reads status; use `opsh mcp add/remove` or edit `mcp.yaml` to change configuration.

## Tool exposure and approval

Connected tools are offered to the model as:

```text
mcp__<server>__<tool>
```

Characters outside letters, digits, and underscore become `_`; names longer than 64 characters or colliding after sanitization get a deterministic hash suffix. The model-facing input schema comes from the MCP server.

Policy is deliberately conservative:

- To **skip approval**, a tool must be listed by exact name in that server's `readOnlyTools`. It then runs as a read-only local action in both `plan` and `build` mode and is still audited.
- Every other MCP tool is `modifying`: `build` asks before each call, showing the server, tool, risk, capabilities, policy rule, and redacted JSON arguments. `plan` hides non-read-only MCP tools from the model and blocks them in the executor.
- Server-declared MCP annotations are not trusted as proof of read-only behavior; only the operator's `readOnlyTools` list is.
- A denied modifying MCP call is remembered for the session under its server, tool, and arguments, so an identical retry is refused without asking again.
- Headless runs (`opsh exec`) treat MCP calls like other mutations: read-only allowlisted tools run, modifying tools need `--allow-modifying`, and plan mode blocks them.
- MCP calls cannot name remote hosts, expand the SSH target set, or change policy. Their result host is shown as `mcp:<server>`.

Every call is audited with `action: "mcp"`, host `mcp:<server>`, risk, approval source, decision, policy rule, capabilities, duration, and the redacted tool call with arguments.

## Results and limits

MCP content blocks are normalized to text:

- text blocks are returned as text;
- resource text is returned; binary resources, images, and audio become explicit omission markers;
- `structuredContent` is included as JSON when present;
- MCP `isError: true` results are returned to the model as failed tool results;
- all results are redacted before transcript, task history, and model output;
- results are capped by `app.maxOutputBytes` and `app.maxToolResultChars`; retained output can be fetched with `read_output` when it was persisted;
- request timeouts and task cancellation abort in-flight calls.

MCP server connection failures are reported as task notices and do not stop the task; other built-in tools remain available.

## Safety boundary

- Stdio and HTTP MCP configuration can cause local process execution or network access, so project-scoped `.opsh/mcp.yaml` is ignored until `opsh trust` records its current hash. `opsh trust` stores entries in `~/.local/share/opsh/trusted-projects.json` with mode `0600`.
- `opsh trust` / `opsh untrust` manage project trust for the current or given directory. `opsh trust` prints the exact contents of `.opsh/mcp.yaml` and `.opsh/packages.yaml` and asks before recording their hashes; it refuses if either file changes between the review and the answer. `--yes` skips the question and is required when stdin is not a terminal. In headless contexts, do not trust an untrusted project automatically.
- Configured HTTP endpoints are operator-configured integrations, like model provider base URLs; tool calls themselves still require approval unless allowlisted as read-only.
- Treat MCP servers as trusted local software. They run with your user privileges and can inspect files, credentials, and session data available to that user. Review third-party servers before adding them.
- Redaction patterns apply to errors, arguments, results, and audit entries; configured env/header values are also masked in manager-generated errors.
