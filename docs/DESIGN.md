# opsh design

`opsh` is a terminal operator assistant with a hard safety boundary between an LLM and real remote hosts. This document is intentionally short; implementation details live next to the code.

## Stack decisions

- **TypeScript on Node.js 20+.** The ecosystem has mature SSH, streaming, and TUI libraries, and a single language keeps the engine testable with Vitest.
- **`ssh2` (pure JS).** Chosen over shelling out to `ssh`. It provides explicit host-key verification, multiple concurrent channels per connection, jump-host forwarding, keepalives, keyboard-interactive prompts, and programmatic timeouts. It avoids parsing OpenSSH's stderr and terminal prompts.
- **Ink (React for CLIs).** The transcript, sidebar, approvals, and inline plan editor are stateful components. Rendering lives in `src/ui/`; `src/core/` imports no UI modules.
- **`LLMProvider` implementations for Anthropic, OpenAI, and OpenAI-compatible/local endpoints.** A model registry (`llm/registry.ts`) resolves configured model ids, API-key environment variables, base URLs, and the active selection. The OpenAI-compatible provider covers Ollama, LM Studio, llama.cpp, vLLM, and similar services. Streaming text and tool calls are supported. `MockLLMProvider` is used by agent-loop tests. API keys are never persisted; only the selected model id is saved in `state.json`.

## Layers

```
CLI (src/cli.ts)
  ├─ subcommands: hosts import/list/add/remove, models list/use, audit tail, config validate
  └─ TUI (src/ui/App.tsx, AppController.ts)
        │
        ├─ core/agent.ts        agent loop, plan gate, caps, history
        ├─ core/target.ts       target expression parser/resolver
        ├─ tools/executor.ts    target enforcement, parallel execution, tool results
        ├─ safety/              classifier, approvals, redaction, audit, sudo memory
        ├─ ssh/manager.ts       connection state machine, reconnect, sessions
        └─ llm/                 provider interface, registry, Anthropic + OpenAI-compatible providers
```

`ToolExecutor` is the only path from the agent to the remote side. `ConnectionManager` is the only path to SSH. The UI can call connection commands, but it cannot execute arbitrary commands without going through the safety gate.

## State model

### Connection

`HostView` combines immutable host metadata with mutable connection status:

```
disconnected -> connecting -> connected
                    │             │
                    ├-> auth-failed (terminal until manual action)
                    ├-> error       (host key mismatch, config failure)
                    └-> reconnecting (exponential backoff) -> connected
```

Each status update is emitted by `ConnectionManager` and rendered in the sidebar. Reconnect attempts increment `attempt`; auth failures and host-key mismatches are not retried blindly. A disconnect always increments a generation counter so stale reconnect timers cannot resurrect a manually closed session.

Credentials live in memory maps inside the manager (SSH password/passphrase) and `InMemorySudo` (sudo). They are cleared on shutdown and never serialized.

### Models

`llm.models` is a list of `{ id, provider, model, apiKeyEnv?, baseURL?, streamUsage?, maxTokensField?, inputCostPerMTok?, outputCostPerMTok? }` entries. The registry falls back to legacy single-model fields when the list is empty. `llm.active` is the configuration default; `/model <id>` or `opsh models use <id>` persists an override in `data/state.json`. Switching only swaps the provider object; task history and target state are unchanged. API keys are resolved per model at provider construction and never written to disk. Local OpenAI-compatible endpoints may omit `apiKeyEnv`.

### Task

```
TaskRecord:
  id, prompt (redacted), target expression, target hosts,
  plan { text, status }, tool calls, full redacted per-host command results,
  summary, status, iterations, usage { input/output tokens, cost }
```

The engine emits `AgentEvent`s (streaming text, tool starts, host output, plans, usage, completion). The TUI is one consumer; tests can consume the same events without a terminal.

### Target set

The target set is resolved once per task from an expression and copied into the tool context. Every host list from the model is checked against a `Set` of allowed names before any I/O occurs. A violation rejects the whole call and returns a model-visible error. Disconnected hosts remain in the set and become per-host `skipped` results.

### Approvals and denial

`ApprovalManager` is a central policy gate. Auto-approved read-only commands still pass through it. Multi-host confirmation is cached per task and target set. Denied commands are stored in a session-wide set of normalized command strings, so a retry cannot slip through via a later task.

## Agent protocol

1. Target confirmation (if over threshold).
2. System prompt includes the fixed target list, host metadata, and safety rules.
3. The model streams text and structured tool calls.
4. For multi-host targets, `run_command`/`write_file` are refused until `propose_plan` is approved. The operator can edit the plan inline; edits become the approved plan.
5. Tools execute one call at a time; a call may fan out across hosts in parallel (`mapLimit`, default 10).
6. Truncated tool results (with explicit omission notes) go back to the model. Full redacted results stay in `TaskRecord`.
7. `summarize` or a plain final assistant message ends the task.
8. Iteration, token, and cost caps are checked every turn. `/stop` aborts the provider stream and remote commands.

## Command path

```
model tool call
  -> target subset validation
  -> risk classification (rules)
  -> effective risk escalation for sudo
  -> denied-command check
  -> approval policy + interactive approval
  -> remote execution via ConnectionManager (concurrency limit, failFast option)
  -> streaming redaction
  -> audit append (redacted)
  -> task result (full redacted) + truncated tool result (redacted)
```

There is no alternate execution path in the TUI or CLI.

`/run` (direct operator commands) skips the LLM and plan gate, but calls the same `run_command` tool path with the same target set, classifier, approval manager, concurrency, timeout, redaction, audit, and task-history code. It is implemented in `AgentEngine.runDirectCommand` and is explicitly not a safety bypass.

## SSH details

- Host key verification uses `known_hosts` parsing in `src/ssh/knownHosts.ts`; invalid/changed keys are refused. `accept-new` appends only unknown keys.
- Jump hosts are resolved from `hosts.yaml` or `user@host:port`, recursively through a chain; `forwardOut` creates the stream for the next hop.
- Each command runs inside a new remote session/process group. The wrapper prints a PID marker; timeout sends TERM/KILL to the group on a new channel.
- SSH keepalives are configured. Reconnect uses deterministic exponential backoff `min(max, initial * 2^(attempt-1))`, which is unit-tested.
- SFTP is used for size-limited reads and writes.

## Configuration and rules

Defaults are code; `config.yaml` and `./opsh.yaml` are merged deeply, then validated with Zod. Errors name `opsh`, the file, and the key path. Risk rules are data files in `rules/`, with regex, risk, description, reason, and enabled fields. User redaction patterns are additive to built-ins.

## Deliberate safer defaults

- Host keys: `strict`.
- Unknown commands: `modifying`.
- Multi-host confirmation: on, threshold 1.
- Approval: everything except read-only.
- Sudo: never remembered on disk; sudo commands escalated to at least `modifying`.
- Disconnected hosts: skip, never silently execute elsewhere.
- Denied commands: blocked for the session.
- Project config overrides user config, but redaction rules can only be extended, not weakened.
- `read_file` and `write_file` are target-checked like commands; writes always require approval.

## Testing strategy

- Pure unit tests for parsing, classification, redaction, approvals, backoff, and the agent loop with a scripted LLM.
- Real OpenSSH integration tests start unprivileged `sshd` fixtures with generated keys (no mocks). They cover key auth, three concurrent hosts, jump host, timeout kill, changed host key, auth failure, and SFTP.
- A Docker OpenSSH fixture is included for CI/manual runs.
- CI runs unit tests on every push and integration tests on workflow dispatch/nightly.
