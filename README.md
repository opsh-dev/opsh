# opsh — Operator Shell

`opsh` is a terminal AI assistant for Linux system administrators. Describe an operational task in natural language, choose the servers it may touch, review the plan and approvals, and watch commands run over SSH with per-host output.

```
┌ opsh v0.1.0 · operator shell · anthropic/<model> ─── 3/5 connected · [target: 2/5 hosts] ┐
│ HOSTS 2/5           │ ◆ opsh                                                           │
│ eu-west             │   1. Check disk usage on web-01 and web-02.                      │
│ › ▪ ● web-01        │   2. Report filesystems above 80%.                               │
│   ▪ ● web-02        │                                                                  │
│   ○ db-01           │ ▼ web-01 · df -P -h [exit 0] 42ms                                 │
│ us-east             │   /dev/sda1  78% /                                               │
│                     │                                                                  │
│ Tab focus · Space   │ ❯ [target: 2/5 hosts · tag:web] · model <model>                  │
└─────────────────────┴──────────────────────────────────────────────────────────────────┘
```

## Install

Requirements: Node.js 20+ (LTS recommended), OpenSSH, and a terminal at least 80 columns wide.

```bash
npm install
npm run build
npm link          # or: npm install -g .
opsh
```

Development:

```bash
npm run dev       # tsx src/cli.ts
npm test          # unit + local real-OpenSSH integration tests
npm run typecheck
```

Authentication uses your existing `ssh-agent` or key files. `opsh` never stores passwords or passphrases in files. API keys are read from environment variables only.

## First run

`opsh` creates:

| Path | Purpose |
| --- | --- |
| `~/.config/opsh/config.yaml` | main configuration |
| `~/.config/opsh/hosts.yaml` | host inventory (never secrets) |
| `~/.config/opsh/rules/*.yaml` | editable command risk rules |
| `~/.local/share/opsh/audit.jsonl` | append-only command audit log |
| `~/.local/share/opsh/tasks/<task_id>.json` | redacted task history and full command output |
| `~/.local/share/opsh/state.json` | persisted UI state such as the selected model id |

`$XDG_CONFIG_HOME` and `$XDG_DATA_HOME` are respected. On first run, concrete hosts are imported from `~/.ssh/config`. Add models under `llm.models` in `~/.config/opsh/config.yaml`, then select one with `/model <id>` or `opsh models use <id>`. Model names are deliberately configuration-driven, not hard-coded. Re-run imports any time:

```bash
opsh hosts import           # add missing hosts
opsh hosts import --update  # replace existing entries from ~/.ssh/config
opsh hosts list
opsh audit tail
opsh audit tail --follow --json
```

Wildcard `Host` blocks, `Match` blocks, and `Include` directives are skipped rather than guessed. Add those hosts explicitly to `hosts.yaml`.

### Configuration precedence

1. Built-in safe defaults.
2. `~/.config/opsh/config.yaml`.
3. `./opsh.yaml` in the current directory (project override), if present.
4. Environment variables for API keys only.

Project-local `hosts:` entries are merged over `hosts.yaml` by host name (project wins). Redaction patterns are additive: project/user patterns extend the built-ins. Use `opsh config validate` to see the effective files and errors naming the offending key.

### JSON schema example

```yaml
llm:
  active: local                  # model id; /model switches and persists a selection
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
      # apiKeyEnv: OPSH_LOCAL_API_KEY   # omit when the server has no auth
      streamUsage: false
      inputCostPerMTok: 0
      outputCostPerMTok: 0

  maxTokens: 4096
  maxTokensPerTask: 200000
  maxCostUsd: 2
  inputCostPerMTok: 3
  outputCostPerMTok: 15
  temperature: 0

app:
  connectMode: lazy       # eager connects at startup; lazy connects target hosts on first task
  concurrency: 10
  confirmThreshold: 1     # more than this many hosts requires confirmation
  commandTimeoutMs: 60000
  maxToolIterations: 25
  maxOutputBytes: 16384
  failFast: false
  reconnect:
    enabled: true
    initialDelayMs: 1000
    maxDelayMs: 30000
    maxAttempts: 8

ssh:
  hostKeyPolicy: strict   # strict | accept-new
  knownHostsFile: ~/.ssh/known_hosts
  keepaliveIntervalMs: 15000
  keepaliveCountMax: 3
  connectTimeoutMs: 15000

approval:
  profile: balanced       # balanced | strict | read-only | trusted
  autoApproveReadOnly: true
  confirmMultiHost: true
  planFirst: true

audit:
  enabled: true
  path: ~/.local/share/opsh/audit.jsonl
```

The active model is selected by `llm.active`, then overridden by the persisted selection in `state.json`. In the TUI, `/model` lists models and `/model <id>` switches. From a shell, `opsh models list` and `opsh models use <id>` do the same. Model names are never hard-coded. Legacy single-model configs using `llm.provider`, `llm.model`, and `llm.apiKeyEnv` are still accepted and treated as a model with id `default`.

### Adding AI models

All models live under `llm.models`. Each entry has a unique `id`, a `provider`, and the provider's served `model` name.

**Known providers**

- `anthropic` — uses the Anthropic Messages API. `apiKeyEnv` defaults to `ANTHROPIC_API_KEY`.
- `openai` — uses the OpenAI Chat Completions API. `apiKeyEnv` defaults to `OPENAI_API_KEY`.

API keys are read from environment variables only. `opsh` never writes a key to `config.yaml`, `state.json`, task history, or logs. If a key is missing, `opsh models list` shows `key=MISSING(...)` and selecting the model still works, but an LLM task will fail with a clear message.

```bash
export OPSH_ANTHROPIC_API_KEY=...
export OPSH_OPENAI_API_KEY=...
```

**Custom or local inference**

Use `provider: openai-compatible` with a `baseURL` pointing at any server that implements OpenAI-style `/chat/completions` with streaming and tool calls. This works with Ollama, LM Studio, llama.cpp server, vLLM, LocalAI, and similar services.

```yaml
llm:
  models:
    - id: ollama-qwen
      provider: openai-compatible
      model: qwen2.5-coder:14b
      baseURL: http://127.0.0.1:11434/v1
      streamUsage: false
```

- `apiKeyEnv` is optional. Omit it for a local server with no authentication.
- `streamUsage: false` avoids sending `stream_options` to servers that reject it; token usage is then approximated from text length for the task caps.
- `maxTokensField: max_completion_tokens` is available for OpenAI reasoning models or compatible servers that reject `max_tokens`.
- Per-model `inputCostPerMTok` and `outputCostPerMTok` override the global pricing for task cost caps. Set them to `0` for local inference.
- The local model must support OpenAI-style tool/function calls. Without tool support it can chat but cannot run remote commands through the agent. Use `/run` for deterministic execution independent of the model.
- `baseURL` should be the API root, usually ending in `/v1`, not the full `/chat/completions` URL.

Add a model, then select it:

```bash
opsh models list
opsh models use ollama-qwen
opsh config validate
```

Inside the TUI:

```text
/model
/model ollama-qwen
```

The selected id is saved to `~/.local/share/opsh/state.json` (mode `0600`). Secrets are never saved there. Restart the TUI after editing model entries in `config.yaml`; selection can change at runtime with `/model`.

See [docs/MODELS.md](docs/MODELS.md) for Ollama, LM Studio, vLLM examples and troubleshooting.

## Hosts file format

```yaml
version: 1
hosts:
  - name: web-01
    address: 10.20.0.11
    port: 22
    user: deploy
    auth:
      type: key                 # agent | key | password | keyboard-interactive
      keyPath: ~/.ssh/id_ed25519
      # passphraseEnv: OPSH_WEB_KEY_PASSPHRASE   # optional, memory only
    tags: [web, prod]
    group: eu-west
    # proxyJump: bastion

  - name: bastion
    address: bastion.example.com
    user: ops
    auth:
      type: agent
    tags: [infra]
    group: eu-west

  - name: behind-jump
    address: 10.20.1.5
    user: deploy
    auth:
      type: agent
    proxyJump: bastion
```

- `auth.type: agent` uses `$SSH_AUTH_SOCK`.
- `auth.type: key` reads the key at connection time. Encrypted keys prompt for a passphrase; it stays in memory.
- `auth.type: password` and `keyboard-interactive` prompt on demand. No password field exists in the schema.
- `proxyJump` accepts a configured host name, `user@address:port`, or a comma-separated chain.
- Tags and groups drive target expressions.
- Host keys are verified against `ssh.knownHostsFile`. With `strict` (default), unknown or changed keys are refused. With `accept-new`, a first-seen key is appended; a **changed** key is still refused.

## Target selection

The current target set is always visible in the header and input bar. The engine enforces it for every tool call.

```text
/target web-01
/target web-01,web-02,db-01
/target tag:web
/target tag:web AND NOT tag:staging
/target group:eu-west
/target (tag:web OR tag:db) AND group:prod
/target all
```

Bare names match host names. `tag:`, `group:`, `name:`, `*`, `?`, parentheses, `AND`, `OR`, `NOT`, and comma-separated unions are supported. Sidebar Space toggles individual hosts and switches to a manual target set.

When the target set exceeds `app.confirmThreshold` (default 1) and `approval.confirmMultiHost` is true, the resolved host list is shown and must be confirmed before the first step. Disconnected hosts are reported as **skipped** per host; they are never silently dropped. Commands run in parallel up to `app.concurrency`, and a failed host does not abort others unless `app.failFast` is true.

## Safety model

Every command path goes through the same gate. There is no UI shortcut around it.

1. **Risk classification** — built-in and user-editable rules in `~/.config/opsh/rules/` classify commands as `read-only`, `modifying`, or `destructive`. The highest matching risk wins. Unknown commands are conservatively treated as `modifying`. See `docs/DESIGN.md` for examples.
2. **Approval profiles**

   | Profile | read-only | modifying | destructive |
   | --- | --- | --- | --- |
   | `balanced` (default) | auto | ask | ask |
   | `strict` | ask | ask | ask |
   | `trusted` | auto | auto | ask |
   | `read-only` | auto | block | block |

3. **Preview** — modifying/destructive commands show the exact command and host list. `write_file` always shows a diff and requires approval.
4. **Denylist** — a command denied by the user is blocked for the rest of the session, including retries with the same text.
5. **Sudo** — passwords are prompted hidden, held in memory only, never written to disk, transcripts, audit logs, or LLM requests. Sudo commands are escalated to at least `modifying` risk.
6. **Timeouts** — each command has a timeout. Remote commands run in a new session/process group; on timeout `opsh` sends TERM/KILL to the remote process group over a second SSH channel.
7. **Secret redaction** — passwords, tokens, API keys, bearer headers, private-key blocks, and custom patterns are redacted before transcript, audit, task history, and LLM content. Sudo/SSH secret prompts are hidden.
8. **Kill switch** — `Ctrl+C` twice or `/stop` cancels the agent loop, aborts the provider request, and kills in-flight remote commands.
9. **Audit** — every executed command is appended as JSON Lines with task id, prompt, host, risk, approval source, exit code, duration, and timeout status.
10. **Least surprise** — the agent cannot expand the target set, disable approvals, request hosts outside the target, or re-run a denied command.

See [SECURITY.md](SECURITY.md) for the honest threat model and limitations.

## Agent workflow

The model receives the user request, target expression, host metadata (no secrets), recent conversation, and structured tools:

- `propose_plan` — short numbered plan; the user can approve, edit inline, or reject.
- `run_command(hosts, command, timeout, sudo?)`
- `read_file(hosts, path, max_bytes)` — size-limited SFTP read.
- `write_file(hosts, path, content, mode)` — diff preview and per-host approval, then SFTP write.
- `ask_user(question, options?)`
- `summarize(findings)`

For multi-host targets, `run_command`/`write_file` are refused until a plan is approved. Tool results sent back to the model are truncated to `app.maxOutputBytes` with an explicit omission note; the full redacted output remains in task history. There are hard caps on tool iterations (`app.maxToolIterations`) and task tokens/cost (`llm.maxTokensPerTask`, `llm.maxCostUsd`).

## TUI keybindings

`opsh` runs in the terminal's alternate screen (like vim, htop, or opencode). The terminal scrollback is not used while it runs, so scrolling cannot reveal the shell behind the UI. Command output is scrolled inside the transcript instead. Mouse reporting is enabled for the wheel; hold `Shift` while dragging if you need the terminal's native text selection.

| Key | Action |
| --- | --- |
| `Tab` | switch focus between input and sidebar |
| `↑` / `↓` | sidebar navigation, or command history in input |
| `Space` | toggle selected host in the target set |
| `c` / `x` / `r` | connect / disconnect / reconnect selected host |
| `a` / `e` / `d` | add / edit / delete selected host |
| `Enter` | send input; save host form |
| `Ctrl+P` | command palette |
| `Ctrl+O` | collapse/expand the newest per-host output block |
| `PgUp` / `PgDn` | scroll transcript by a page (line-based, inside the full-screen UI) |
| `Mouse wheel` | scroll transcript by 3 lines |
| `Home` / `End` | jump to the top of the transcript / follow new output |
| `Ctrl+C` twice | stop the task / exit when idle |
| `y` / `n` | approve / deny a pending request |
| `e` | edit a proposed plan |
| `Ctrl+S` | approve an inline-edited plan |
| `Esc` | cancel a modal |

Slash commands: `/target`, `/run`, `/model`, `/hosts`, `/connect`, `/disconnect`, `/reconnect`, `/plan`, `/approve`, `/deny`, `/audit`, `/stop`, `/clear`, `/help`, `/quit`.

## Direct commands (no LLM)

Use `/run` when you already know the command you want and do not want to invoke the model:

```text
/run df -P -h
/run --timeout 15 systemctl status nginx
/run --sudo tail -n 100 /var/log/syslog
```

The command runs on the current target set. It still goes through the same target containment, multi-host confirmation, risk classification, approval policy, sudo prompt, timeout/remote-kill, secret redaction, audit log, and task-history path as a model-initiated command. `/run` never calls the LLM, so it works even when no model or API key is configured.

Options must come before the command:

- `--sudo` — run through sudo and prompt for the password (memory only).
- `--timeout <seconds>` — override the per-command timeout.

## Audit log

Each line is standalone JSON:

```json
{"ts":"2026-11-14T12:00:00.000Z","taskId":"task_...","host":"web-01","command":"df -P -h","risk":"read-only","approvalSource":"auto","exitCode":0,"durationMs":42,"timedOut":false,"userPrompt":"check disk usage","cwd":"/home/ops"}
```

Read it with:

```bash
opsh audit tail
opsh audit tail --follow --json
```

Secrets are redacted before the line is written. The audit log is append-only by convention; `opsh` does not rotate or truncate it.

## Testing

```bash
npm test                  # unit + integration
npm run test:unit
npm run test:integration
```

Unit tests cover target expressions, risk rules, redaction, approval policy, reconnect backoff, known-hosts parsing, SSH config parsing, and the agent loop with a mocked LLM (target escape attempts, destructive approvals, denials, plan gating, skipped hosts, secret leakage).

Integration tests start real OpenSSH daemons from `test/integration/fixtures/sshd.ts` and verify key auth, concurrent channels, three concurrent hosts, a jump host, host-key mismatch refusal, auth failure, SFTP read/write, and a timed-out command being killed remotely. Docker OpenSSH fixtures are provided in `test/integration/docker/`; with the compose services running, `OPSH_TEST_DOCKER=1 OPSH_TEST_KEY=... OPSH_TEST_KNOWN_HOSTS=... npx vitest run test/integration/docker.test.ts` exercises the containerized target and jump path too. CI runs unit tests on every push and real-SSH integration on demand/nightly (`.github/workflows/ci.yml`).

## Project layout

```text
src/
  cli.ts          CLI + TUI entry point
  config/         XDG paths, config/hosts validation, SSH config import, rules
  core/           target resolution, task model, agent loop (no UI imports)
  ssh/            ssh2 connection manager, jump hosts, known-hosts verification
  llm/            LLMProvider interface, Anthropic implementation, test mock
  safety/         risk classifier, approvals, redaction, audit, sudo memory store
  tools/          command/file/ask/plan/summarize tools and target enforcement
  ui/             Ink TUI components and controller
test/
  unit/
  integration/    real OpenSSH fixtures + Docker fixture
docs/DESIGN.md
SECURITY.md
```

## Current limitations

- Risk classification is pattern-based, not a shell sandbox. Obfuscated commands or scripts can evade it; see SECURITY.md.
- Redaction is best-effort pattern matching, not DLP.
- Only the Anthropic provider is implemented; the interface is provider-neutral.
- Terminal ANSI/control sequences from remote output are rendered as text by Ink, but hostile terminal escape handling is not a formal guarantee.
- OpenSSH password authentication prompts are implemented but the CI fixture uses key auth because unprivileged test sshd instances cannot create system passwords.
- `opsh` does not have a plugin system, session recording, or command approval that survives process restart (the denylist is in-memory by design).
