# Configuration

`opsh` reads configuration from XDG locations and validates it with a strict schema. Unknown keys are rejected instead of being silently ignored.

## Files and precedence

| Layer | Location |
| --- | --- |
| Built-in defaults | Code in `src/config/defaults.ts` |
| User configuration | `~/.config/opsh/config.yaml` |
| Project override | `./opsh.yaml` in the current directory |
| API keys | Environment variables named by `apiKeyEnv` |

`$XDG_CONFIG_HOME` replaces `~/.config`, and `$XDG_DATA_HOME` replaces `~/.local/share`.

Merge behavior:

- Scalars and objects from the project file override the user file.
- Project `hosts:` entries are merged by host name; project entries win.
- `app.redactionPatterns` are additive. A project file can extend the built-in patterns but cannot weaken them.
- Arrays such as `llm.models` replace the lower-precedence array.

Use `opsh config validate` to see the effective files, model count, active model, and any validation error with its key path.

## Full example

```yaml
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
  maxTokensPerTask: 200000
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
  confirmThreshold: 1
  commandTimeoutMs: 60000
  maxToolIterations: 25
  maxOutputBytes: 16384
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
  profile: balanced
  autoApproveReadOnly: true
  confirmMultiHost: true
  planFirst: true

audit:
  enabled: true
  path: ~/.local/share/opsh/audit.jsonl

ui:
  color: true
  terminalTitle: true
  thinking: false
```

## `llm`

Model entries and provider details are covered in [Models](MODELS.md). Global fields:

| Key | Default | Meaning |
| --- | --- | --- |
| `active` | empty | Default model id. A persisted selection in `state.json` overrides it. |
| `models` | `[]` | Model registry entries. See [Models](MODELS.md). |
| `maxTokens` | `4096` | Maximum output tokens requested per model call. |
| `maxTokensPerTask` | `200000` | Token cap for a whole task. |
| `maxCostUsd` | `2` | Cost cap per task. `0` disables the cost check. |
| `inputCostPerMTok` | `3` | Fallback input price per million tokens. |
| `outputCostPerMTok` | `15` | Fallback output price per million tokens. |
| `temperature` | `0` | Sampling temperature, 0–2. |
| `cacheReadCostPerMTok` | input price | Cached-input price per million tokens. |
| `cacheWriteCostPerMTok` | input price | Cache-write price per million tokens. |
| `requestTimeoutMs` | `120000` | Total request timeout, including the stream. |
| `maxRetries` | `2` | Retries for `408`, `409`, `425`, `429`, `5xx`, and network failures. |
| `retryBaseDelayMs` | `500` | Base delay for exponential backoff. |
| `promptCaching` | `true` | Anthropic prompt-cache breakpoints on system, tools, and newest message. |

Per-model pricing, timeout, retry, and caching fields override the global values. Set local prices to `0`.

Legacy single-model fields (`llm.provider`, `llm.model`, `llm.apiKeyEnv`, and optional `llm.baseURL`) are still accepted when `llm.models` is empty. They appear as a model with id `default`.

## `app`

| Key | Default | Meaning |
| --- | --- | --- |
| `connectMode` | `lazy` | `eager` connects at startup; `lazy` connects target hosts on first use. A host entry can override this with `connect:`. |
| `concurrency` | `10` | Maximum parallel host operations, 1–200. |
| `confirmThreshold` | `1` | Targets with more hosts than this require confirmation. `0` means any non-empty target needs confirmation. |
| `commandTimeoutMs` | `60000` | Default per-command timeout. |
| `maxToolIterations` | `25` | Maximum agent tool rounds per task, 1–200. |
| `maxOutputBytes` | `16384` | Maximum bytes sent back to the model and used for file reads. Full output remains in task history. |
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
| `profile` | `balanced` | `balanced`, `strict`, `read-only`, `trusted`, or `yolo`. |
| `autoApproveReadOnly` | `true` | Skip prompts for read-only commands when the profile allows it. |
| `confirmMultiHost` | `true` | Ask before running on a target set above `confirmThreshold`. |
| `planFirst` | `true` | Require an approved plan before `run_command`/`write_file` on multi-host targets. |

Approval profiles:

| Profile | Read-only | Modifying | Destructive |
| --- | --- | --- | --- |
| `balanced` | auto | ask | ask |
| `strict` | ask | ask | ask |
| `trusted` | auto | auto | ask |
| `yolo` | auto | auto | auto |
| `read-only` | auto | block | block |

Under `strict`, `balanced`, and `trusted`, `write_file` always requires approval, regardless of profile. Under `yolo`, writes are automatic. Under `read-only`, writes are blocked outright.

In the TUI, `/policy read-only|strict|balanced|trusted|yolo` changes the session approval policy. The policy presets also control multi-host confirmation and plan-first behavior:

| Policy | Profile | Multi-host confirmation | Plan first |
| --- | --- | --- | --- |
| `read-only` | `read-only` | off | off |
| `strict` | `strict` | on | on |
| `balanced` | `balanced` | on | on |
| `trusted` | `trusted` | off | off |
| `yolo` | `yolo` | off | off |

Policy changes are operator-only, session-only, and reset on restart. Switching to `trusted` or `yolo` requires confirmation. Under `strict`, `balanced`, and `trusted`, `write_file`, sudo passwords, and SSH secrets always prompt. Under `yolo`, file writes and multi-host targets are automatic, but SSH and sudo credentials still prompt when needed.

`read-only` is a planning ceiling, not just an approval posture. The model is told not to modify anything, `write_file` is removed from the offered tools, and `ApprovalManager` rejects every write and modifying/destructive command even if the model still asks. Read-only diagnostics run normally. Plans are retained in agent context, so switching to `balanced` and asking to execute the plan works without repeating the investigation.

`approval.profile: read-only` is a hard lock: `/policy` cannot leave it. Change the configuration and restart.

## `audit`

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Must be `true`; auditing cannot be disabled. |
| `path` | `~/.local/share/opsh/audit.jsonl` | Append-only JSON Lines audit log. Relative paths resolve from the config directory. |

Each line is standalone JSON:

```json
{"ts":"2026-11-14T12:00:00.000Z","taskId":"task_...","host":"web-01","command":"df -P -h","risk":"read-only","approvalSource":"auto","exitCode":0,"durationMs":42,"timedOut":false,"userPrompt":"check disk usage","cwd":"/home/ops"}
```

Read it with:

```bash
opsh audit tail
opsh audit tail --follow --json
```

Secrets are redacted before the line is written. The file is append-only by convention; `opsh` does not rotate or truncate it.

## `ui`

| Key | Default | Meaning |
| --- | --- | --- |
| `color` | `true` | Accepted by the schema but currently unused; color output follows the terminal's capabilities. |
| `terminalTitle` | `true` | Set the terminal tab/window title to `opsh · <target>` while the TUI runs, update it when the target changes, and clear it on exit. Set to `false` to leave the title alone. Uses the standard OSC 0 sequence. |
| `thinking` | `false` | Show model reasoning in the transcript when the provider exposes it. Toggle at runtime with `/thinking` or `Ctrl+T`. |

## API keys

API keys are read only from environment variables named by `apiKeyEnv`:

```bash
export OPSH_ANTHROPIC_API_KEY=...
export OPSH_OPENAI_API_KEY=...
export OPSH_VLLM_API_KEY=...     # example for a local/gateway endpoint
```

Keys are never written to `config.yaml`, `state.json`, task history, audit entries, or logs. If a key is missing, host management and `/run` still work; an LLM task fails with a clear error.

## Validation and selection

```bash
opsh config validate
opsh models list
opsh models use <id>
```

Inside the TUI, `/model <id>` switches the active model and persists the selection to `~/.local/share/opsh/state.json` with mode `0600`. The file stores the model id and the last reasoning effort for each model. Approval policy remains session-only.
