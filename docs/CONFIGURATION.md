# Configuration

`opsh` reads configuration from XDG locations and validates it with a strict schema. Unknown keys are rejected instead of being silently ignored.

## Files and precedence

| Layer | Location |
| --- | --- |
| Built-in defaults | Code in `src/config/defaults.ts` |
| User configuration | `~/.config/opsh/config.yaml` |
| Project override | `./opsh.yaml` in the current directory |
| MCP servers | `~/.config/opsh/mcp.yaml` and, when trusted, `<workspace>/.opsh/mcp.yaml` |
| Packages | `~/.config/opsh/packages.yaml` and, when trusted, `<workspace>/.opsh/packages.yaml` |
| API keys | Environment variables named by `apiKeyEnv`, then `~/.local/share/opsh/auth.json` |

`$XDG_CONFIG_HOME` replaces `~/.config`, and `$XDG_DATA_HOME` replaces `~/.local/share`.

Compiled code is cached in `~/.cache/opsh/code` (`$XDG_CACHE_HOME` replaces `~/.cache`) to speed up launches. It holds no configuration or session data and is safe to delete. Set `NODE_COMPILE_CACHE` to use a different directory or `NODE_DISABLE_COMPILE_CACHE=1` to turn it off.

Merge behavior:

- Scalars and objects from the project file override the user file.
- Project `hosts:` entries are merged by host name; project entries win.
- Host entries also accept optional `platform`, `shell`, and `commandAllowlist`; see [Hosts and targets](HOSTS.md#target-platforms). New hosts default to `platform: auto` (detected on connect); an omitted platform in an existing entry keeps the Linux default.
- `app.redactionPatterns` are additive. A project file can extend the built-in patterns but cannot weaken them.
- Arrays such as `llm.models` replace the lower-precedence array.

`opsh config init` creates `config.yaml`, `hosts.yaml`, and the built-in rules file when they are missing; opsh also does this on first launch. Use `opsh config validate` to see the effective files, model count, active model, egress policy, configured MCP servers and packages, and any validation error with its key path. MCP servers use a separate versioned `mcp.yaml`; see [MCP](MCP.md). Packages use `packages.yaml` and a hash-checked lock; see [Packages](PACKAGES.md). Project-scoped `.opsh/mcp.yaml` and `.opsh/packages.yaml` are ignored until `opsh trust` records their hashes.

## File format versions

`config.yaml`, project `opsh.yaml`, `hosts.yaml`, `mcp.yaml`, `packages.yaml`, and runbook files carry a top-level `version`. The current version is `1` for config, hosts, MCP, and packages files and `2` for runbooks; a file without `version` is read as version `1`. When a later opsh changes a format, it migrates older files in memory as it reads them and keeps your file unchanged; `hosts.yaml` is written with the current version the next time opsh saves it. A file with a newer version than this opsh supports is refused with an error that asks you to upgrade, instead of being read with the wrong meaning.

## Full example

```yaml
version: 1
llm:
  active: local
  models:
    - id: claude
      provider: anthropic
      model: <anthropic-model-name>
      apiKeyEnv: OPSH_ANTHROPIC_API_KEY

    - id: openai
      provider: openai
      model: <openai-model-name>
      apiKeyEnv: OPSH_OPENAI_API_KEY

    - id: local
      provider: openai-compatible
      model: <served-model-name>
      baseURL: http://127.0.0.1:11434/v1
      # apiKeyEnv: OPSH_LOCAL_API_KEY   # omit for a server with no auth
      streamUsage: false
      inputCostPerMTok: 0
      outputCostPerMTok: 0

  maxTokens: 4096
  maxCostUsd: 2
  inputCostPerMTok: 3
  outputCostPerMTok: 15
  temperature: 0
  requestTimeoutMs: 120000
  maxRetries: 2
  retryBaseDelayMs: 500
  promptCaching: true

app:
  connectMode: lazy
  concurrency: 10
  commandTimeoutMs: 60000
  maxToolIterations: 0
  maxOutputBytes: 16384
  # Hard ceiling per stdout/stderr stream kept in memory and task history.
  maxCaptureBytes: 1048576
  maxToolResultChars: 12000
  maxContextChars: 80000
  compactionKeepTokens: 15000
  autoTitle: true          # let the active model name a new session
  failFast: false
  reconnect:
    enabled: true
    initialDelayMs: 1000
    maxDelayMs: 30000
    maxAttempts: 8
  redactionPatterns: []   # additive; omit to use only the built-ins

ssh:
  hostKeyPolicy: strict
  knownHostsFile: ~/.ssh/known_hosts
  keepaliveIntervalMs: 15000
  keepaliveCountMax: 3
  connectTimeoutMs: 15000

approval:
  # plan | build
  profile: build

safety:
  # Destination policy for commands opsh proves read-only.
  egress: inventory
  egressAllowlist: []

audit:
  enabled: true
  path: ~/.local/share/opsh/audit.jsonl
  fsync: false

daemon:
  use: auto
  idleTimeoutMinutes: 30
  approvalTimeoutMinutes: 15
  retainRunsMinutes: 1440

ui:
  color: true
  terminalTitle: true
  checkForUpdates: true
```

## `llm`

Model entries and provider details are covered in [Models](MODELS.md). Global fields:

| Key | Default | Meaning |
| --- | --- | --- |
| `active` | empty | Default model id. A persisted selection in `state.json` overrides it. |
| `models` | `[]` | Model registry entries. See [Models](MODELS.md). |
| `maxTokens` | `4096` | Maximum output tokens requested per model call. A response that hits the limit is continued automatically up to two times. |
| `maxCostUsd` | `2` | Cost cap per task. `0` disables the cost check. |
| `inputCostPerMTok` | `3` | Fallback input price per million tokens. |
| `outputCostPerMTok` | `15` | Fallback output price per million tokens. |
| `temperature` | `0` | Sampling temperature, 0–2. |
| `cacheReadCostPerMTok` | input price | Cached-input price per million tokens. |
| `cacheWriteCostPerMTok` | input price | Cache-write price per million tokens. |
| `requestTimeoutMs` | `120000` | Total deadline for one model attempt, including the stream. |
| `streamIdleTimeoutMs` | `60000` | Maximum gap between streamed chunks before the attempt is cancelled. |
| `maxRetries` | `2` | Retries after the first attempt for rate limits, transient server/network failures, timeouts, and bounded unknown failures. |
| `retryBaseDelayMs` | `500` | Base delay for exponential backoff. |
| `retryMaxDelayMs` | `10000` | Maximum delay for one backoff wait. |
| `retryMaxElapsedMs` | `300000` | Total retry budget for one model call, including waits. |
| `promptCaching` | `true` | Anthropic prompt-cache breakpoints on system, tools, and newest message. |

Per-model pricing, timeout, retry, and caching fields override the global values. Set local prices to `0`.

The cumulative `maxTokensPerTask` cap was removed. Context compaction bounds each request instead; a legacy `maxTokensPerTask` value in an existing config is accepted and ignored. `maxCostUsd` remains the optional per-task spend guard.

Legacy single-model fields (`llm.provider`, `llm.model`, `llm.apiKeyEnv`, and optional `llm.baseURL`) are still accepted when `llm.models` is empty. They appear as a model with id `default`.

## `app`

| Key | Default | Meaning |
| --- | --- | --- |
| `connectMode` | `lazy` | `eager` connects at startup; `lazy` connects target hosts on first use. A host entry can override this with `connect:`. |
| `concurrency` | `10` | Maximum parallel host operations, 1–200. |
| `commandTimeoutMs` | `60000` | Default per-command timeout. |
| `maxToolIterations` | `0` | Maximum agent tool rounds per task, 0–200. `0` disables the cap; stop with `/stop` or Esc twice. A positive value asks the model to wrap up with no tools on the final round instead of failing the task. |
| `maxOutputBytes` | `16384` | Maximum bytes per stdout/stderr stream and per file read sent to the model. |
| `maxCaptureBytes` | `1048576` | Hard ceiling per stdout/stderr stream retained in memory and task history. Bytes beyond it are dropped (head and tail kept) and marked truncated. |
| `maxToolResultChars` | `12000` | Aggregate characters of one tool result sent back to the model across all hosts. Read chunks are capped to fit, so use `offset` for more. Full output remains in task history. |
| `maxContextChars` | `80000` | Fallback character budget for the in-task history when the selected model has no `contextWindow`. With a known window, opsh uses token budgeting instead. |
| `compactionKeepTokens` | `15000` | Recent tokens kept verbatim beside a context checkpoint. Larger values preserve more detail and leave less room for new work. |
| `autoTitle` | `true` | Enable automatic session titles. Normal prompts use the active model in a separate tool-free request with low reasoning effort when supported. `/run` and `/runbooks` use a local title from the command or runbook name and make no model request. A manual rename always wins. |
| `failFast` | `false` | Abort remaining hosts after the first failure. |
| `reconnect.enabled` | `true` | Retry dropped connections. |
| `reconnect.initialDelayMs` | `1000` | Initial retry delay. |
| `reconnect.maxDelayMs` | `30000` | Maximum retry delay. |
| `reconnect.maxAttempts` | `8` | Retry attempts before giving up. |
| `redactionPatterns` | `[]` | Extra JavaScript regular expressions. They extend the built-ins. |

## `ssh`

| Key | Default | Meaning |
| --- | --- | --- |
| `hostKeyPolicy` | `strict` | `strict` refuses unknown keys. `accept-new` trusts a first-seen key but still refuses changed keys. |
| `knownHostsFile` | `~/.ssh/known_hosts` | Known-hosts file. Relative paths resolve from the config directory. |
| `keepaliveIntervalMs` | `15000` | SSH keepalive interval. |
| `keepaliveCountMax` | `3` | Missed keepalives before the connection is considered dead. |
| `connectTimeoutMs` | `15000` | TCP/SSH connection timeout. |

## `approval`

| Key | Default | Meaning |
| --- | --- | --- |
| `profile` | `build` | `plan` or `build`. |

The mode is the single source of truth. There are no separate switches for command approval, and selecting several hosts does not ask by itself: each change shows its full host list when it asks. A legacy `app.confirmThreshold` value is accepted and ignored. In `build`, the model may propose a plan for review, but no command or write requires one.

| Mode | Read-only commands | Modifying / destructive | Sensitive read | `write_file` / `edit_file` | Critical write |
| --- | --- | --- | --- | --- | --- |
| `plan` | auto | block | ask | block | block |
| `build` | auto | ask | ask | ask | ask + danger |

- `build` is the default. It asks before modifying or destructive commands, file writes, and sensitive reads. Destructive commands and writes to `/etc`, `/boot`, system executables, account databases, or SSH trust files use the same explicit `y`/`n` approval dialog with a destructive danger badge.
- `plan` is a hard read-only ceiling. The model is told not to modify anything, `write_file`, `edit_file`, and `propose_plan` are removed from the offered tools, and `ApprovalManager` rejects every write and modifying/destructive command even if the model still attempts them. Read-only diagnostics run normally. Plans are informational in this mode: the model writes the plan as its normal reply, and opsh does not ask the operator to approve it, because nothing can execute.
- Plans are retained in agent context, so switching to `build` and asking to execute the plan works without repeating the investigation. In `build`, approving a plan also covers the [exact commands it lists](../SECURITY.md#approving-the-commands-of-a-plan). An approved plan is hashed into the task and every later audit record.
- A read-only command that mentions a private key, credential file, account database, or process secret asks for approval even though it cannot modify the host. This includes `read_file` and commands such as `cat /etc/shadow` or `grep x /root/.ssh/id_ed25519`.

In the TUI, `/policy` switches between `plan` and `build`. The prompt box shows the mode for the next prompt, so it can differ from the mode of a running task. Mode changes are operator-only and saved with the session; a fresh launch uses the configured profile.

`approval.profile: plan` is a hard lock: `/policy` cannot leave it. Change the configuration and restart.

## `safety`

| Key | Default | Meaning |
| --- | --- | --- |
| `egress` | `inventory` | Destination policy for commands classified as read-only. `inventory` allows the configured host names and addresses, loopback, and `egressAllowlist`; `allowlist` allows loopback and `egressAllowlist` only; `any` disables the destination check. |
| `egressAllowlist` | `[]` | Additional destinations: exact hostnames, `*`/`?` globs, IP addresses, or IPv4 CIDRs. Matching is case-insensitive and host-only; ports are ignored. |

A command can be proven read-only on the host and still send data off it. For example, `curl -I`, `dig`, `ping`, `nc -z`, and database clients accept a literal destination, so a prompt-injected model could read a secret in one step and encode it into a URL or DNS name in the next. When a read-only command contacts a destination outside the allowed set, `opsh` classifies it as `modifying`: `plan` blocks it and `build` asks for approval.

```yaml
safety:
  egress: inventory
  egressAllowlist:
    - example.com
    - "*.internal.example.com"
    - 203.0.113.0/24
```

Loopback (`localhost`, `127.0.0.0/8`, and `::1`) is always allowed. The check covers `curl`, `wget`, `dig`, `host`, `nslookup`, `ping`, `traceroute`, `tracepath`, `nc`, `pg_isready`, `getent` network databases, `resolvectl query`, `mysql`/`mariadb`/`psql` host connections, and `openssl s_client`. It does not inspect redirects or endpoints read from a client configuration file, such as `kubectl` or package-manager repositories. See [Network egress](../SECURITY.md#network-egress).

Path sensitivity is separate from destination policy. Reads of private keys, credential files, account databases, and process secrets ask for approval. Writes to system configuration, boot files, account databases, and executables are critical and use the normal explicit approval dialog with a destructive danger badge. There is no configuration switch for these classes; they are part of the safety policy and are covered by the mode table above.

## `audit`

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Must be `true`; auditing cannot be disabled. |
| `path` | `~/.local/share/opsh/audit.jsonl` | Append-only JSON Lines audit log. Relative paths resolve from the config directory. |
| `fsync` | `false` | Flush each record to disk before the audited action continues, so a power loss or kernel crash cannot drop the most recent records. Costs one disk sync per record. |

Writers in different processes (the daemon, the TUI, `opsh exec`) take an exclusive `<path>.lock` file while they append, so their records form one chain. A lock left by a process that exited, or older than 10 seconds, is removed automatically. If a live process holds it for more than 15 seconds, opsh appends anyway rather than drop the record, and `opsh audit verify` reports any link that raced.

Each line is standalone JSON. Gated actions are recorded, including denials and file reads:

```json
{"ts":"2026-11-14T12:00:00.000Z","taskId":"task_...","host":"web-01","command":"df -P -h","risk":"read-only","approvalSource":"auto","exitCode":0,"durationMs":42,"timedOut":false,"userPrompt":"check disk usage","cwd":"/home/ops","action":"exec","scope":"remote","decision":"allow","rule":"safe-command","policyRule":"exec.readonly.allow","capabilities":["exec"],"prevHash":"","hash":"..."}
```

Records are hash-chained. Read and verify them with:

```bash
opsh audit tail
opsh audit tail --follow --json
opsh audit verify
opsh audit verify --json
```

Secrets are redacted before the line is written. The file is append-only; `opsh` does not rotate or truncate it. The daemon, the TUI, and `opsh exec` may append to the same file; each writer re-reads the chain head when another process has appended, so the chain stays continuous across processes. `verify` reports a missing file as an empty valid chain, accepts older unsigned records before the first signed record, and exits `1` on a broken chain.

## `daemon`

Settings for the task servers; see [Daemon](DAEMON.md). The shared daemon reads them from the user configuration when it starts, so restart it after a change. `idleTimeoutMinutes` and `retainRunsMinutes` apply to the shared daemon only.

| Key | Default | Meaning |
| --- | --- | --- |
| `use` | `auto` | `auto`: the TUI, `opsh exec`, and `opsh runbook run` use a running daemon, and a private server in their own process otherwise. `never`: they always use a private server, even when the daemon runs. Neither value starts the daemon; use `opsh daemon start` or `--daemon`. |
| `idleTimeoutMinutes` | `30` | Stop the daemon after this many minutes with no client and no active run. `0` keeps it running. Maximum one week. |
| `approvalTimeoutMinutes` | `15` | How long an approval or secret prompt waits when no client is attached to its run. It is then denied. 1–1440. |
| `retainRunsMinutes` | `1440` | How long finished runs stay listed and replayable. 1–43200. |

## `ui`

| Key | Default | Meaning |
| --- | --- | --- |
| `color` | `true` | Accepted by the schema but currently unused; color output follows the terminal's capabilities. |
| `terminalTitle` | `true` | Set the terminal tab/window title to `opsh · <target>` while the TUI runs, update it when the target changes, and clear it on exit. Set to `false` to leave the title alone. Uses the standard OSC 0 sequence. |
| `checkForUpdates` | `true` | Check GitHub Releases once at launch and show the newer version in the header. Set to `false` to skip the automatic request. `/upgrade` still checks when invoked. |

## Runbooks

Runbooks are YAML procedures stored outside `config.yaml`:

- `~/.config/opsh/runbooks/*.yaml` for user procedures;
- `<project>/.opsh/runbooks/*.yaml` for project procedures. A project file overrides a user file with the same id.

They are not part of the configuration schema and do not need a restart. `/runbooks` reloads the directory when it opens; the CLI reads it on each invocation. See [Runbooks](RUNBOOKS.md) for the schema, variables, execution, and safety behavior.

## Themes

Themes are JSON documents. Built-ins ship with opsh; custom themes are discovered at startup from:

- `~/.config/opsh/themes/*.json`
- `<project>/.opsh/themes/*.json`

A project file overrides a global file with the same name. Invalid documents are skipped with a warning; startup and the remaining themes continue.

A theme document has a required `base` section and at least one of `dark` or `light`. The `base` section holds shared tokens and the `categorical` hue order. The mode section holds the hue scales. Colors can be hex, `transparent`, or references such as `$text.base` or `$hue.accent.200`.

A document must resolve every required token group: `text` (including actions, formfield, and feedback), `background` (including raised surfaces, actions, formfield, and feedback), `border`, `scrollbar`, complete `diff`, all `syntax` tokens, and all `markdown` tokens. Use the built-in documents in `src/ui/theme/assets/` as a complete template. The excerpt below shows the shared-token and hue shape:

```json
{
  "name": "paper",
  "description": "warm light theme",
  "base": {
    "categorical": ["accent", "secondary", "info", "success", "warning", "error"],
    "text": {
      "base": "$hue.neutral.100",
      "muted": "$hue.neutral.200",
      "faint": "$hue.neutral.300"
    },
    "background": {
      "base": "$hue.neutral.800",
      "raised": {
        "base": "$hue.neutral.700",
        "high": "$hue.neutral.600",
        "max": "$hue.neutral.500"
      }
    },
    "border": { "base": "$hue.neutral.500" },
    "scrollbar": { "base": "$hue.neutral.400" }
  },
  "light": {
    "hue": {
      "accent": {
        "100": "#8a2f00",
        "200": "#b34000",
        "300": "#c24a00",
        "400": "#d15400",
        "500": "#e05e00",
        "600": "#ef6900",
        "700": "#fa780f",
        "800": "#ff8a29",
        "900": "#ff9d45"
      },
      "interactive": "$hue.accent",
      "neutral": {
        "100": "#1f2328",
        "200": "#424a53",
        "300": "#57606a",
        "400": "#8c959f",
        "500": "#d0d7de",
        "600": "#e4e8ec",
        "700": "#f0f0f0",
        "800": "#fafafa",
        "900": "#ffffff"
      }
    }
  }
}
```

Required hue names are `accent`, `interactive`, and `neutral`; other names can be used by categorical colors and token references. The full set of token groups, action states (`$hovered`, `$focused`, `$pressed`, `$selected`, `$disabled`), feedback kinds, dialog surfaces, syntax tokens, and Markdown tokens is defined in `src/ui/theme/types.ts`.

The TUI reads the resolved v2 model through `useTheme()`. Switching themes updates the prompt, sidebar, transcript, overlays, dialogs, native controls, and Markdown syntax without a restart. The confirmed theme name is stored in `state.json`; if a custom theme is removed, opsh falls back to `opsh`.

## API keys

API keys are resolved in this order:

1. the environment variable named by `apiKeyEnv`;
2. the local credential store at `~/.local/share/opsh/auth.json` (mode `0600`).

Environment variables are useful for CI and shared shells. In the TUI, `/models` → **Connect a provider…** prompts for a key and stores it in `auth.json`, so no shell export is needed:

```bash
export OPSH_ANTHROPIC_API_KEY=...
export OPSH_OPENAI_API_KEY=...
export OPSH_VLLM_API_KEY=...     # example for a local/gateway endpoint
```

Keys are never written to `config.yaml`, `state.json`, task history, audit entries, or logs. The credential store is plain text protected by file mode `0600` and contains only environment names and keys. If you prefer not to persist a key, use the environment variable instead. For example:

```json
{
  "version": 1,
  "keys": {
    "ANTHROPIC_API_KEY": "..."
  }
}
```

If a key is missing, host management and `/run` still work; an LLM task fails with a clear error, and `/models` offers the key prompt.

## Validation and selection

```bash
opsh config validate
opsh models list
opsh models use <id>
opsh models remove <id>
```

Inside the TUI, `/models` opens a picker that switches the active model or connects a provider preset, and persists the selection to `~/.local/share/opsh/state.json` with mode `0600`. Provider and model lists are searchable and come from a models.dev catalog cached at `~/.local/share/opsh/models.json`. On a first run without network access, `/models` uses the bundled defaults and prints a warning; add models under `llm.models` for anything else. The state file stores the model id, the last reasoning effort for each model, the confirmed color theme, the sidebar width/visibility, and the ordered open session tabs. Approval policy is saved per session.
