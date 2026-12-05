<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/opsh-logo.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/opsh-logo-light.svg">
    <img src="docs/assets/opsh-logo-light.svg" width="75" alt="opsh">
  </picture>
</p>

<p align="center">
  <strong>Operator Shell</strong> — a terminal AI assistant for Linux servers.<br>
  Describe an operational task, choose the hosts it may touch, review the plan,<br>
  and watch commands run over SSH with per-host output.
</p>

<p align="center">
  <img alt="Node.js 26.4+" src="https://img.shields.io/badge/node-%E2%89%A526.4-3c873a?style=flat-square">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square">
</p>

<p align="center">
  <img src="docs/assets/opsh-terminal.png" width="900" alt="opsh TUI showing a transcript, host output, and the prompt">
</p>

> [!WARNING]
> `opsh` executes real commands with the remote user's privileges. Review every plan and approval. Read [SECURITY.md](SECURITY.md) before using it on production hosts.

## Quick start

Requirements: Node.js 26.4+, OpenSSH, and a terminal at least 80 columns wide. Authentication uses your existing `ssh-agent` or key files.

```bash
npm install
npm run build
npm link        # or: npm install -g .
opsh
```

For development, use `npm run dev` instead.

The first run creates `~/.config/opsh/config.yaml`, imports concrete hosts from `~/.ssh/config`, and creates the rules and data directories. Start `opsh` and run `/models` to choose a provider preset; paste the API key when prompted. The key is stored in `~/.local/share/opsh/auth.json` with mode `0600`.

Models can also be defined under `llm.models`:

```bash
opsh models list
opsh models use <id>
opsh models remove <id>
opsh config validate
```

Minimal local model:

```yaml
llm:
  active: local
  models:
    - id: local
      provider: openai-compatible
      preset: ollama
      model: <served-model-name>
      inputCostPerMTok: 0
      outputCostPerMTok: 0
```

Inside the TUI, use `/models`, `/target`, `/run`, `/themes`, `/runs`, `/sessions`, and `/help`. Commands that need a parameter open a picker instead of taking an inline argument. Press `Ctrl+P` for the command palette and key reference.

## What it does

- Runs commands over SSH on one host or many, with per-host output and timeouts.
- Constrains every tool call to the selected target set.
- Classifies command risk and asks for approval before modifying or destructive actions.
- Redacts secrets before transcripts, task history, audit entries, and LLM requests.
- Records every executed command in an append-only JSONL audit log.
- Supervises every remote command as a run: stop sends TERM then KILL to the process group, `/runs` shows live and recorded runs, and a journal under `~/.local/share/opsh/runs/` marks interrupted runs after a crash. `opsh runs kill <id> --yes` reconnects to stop an orphan.
- Runs one task without the TUI with `opsh exec --target <expr> "<prompt>"`; approvals fail closed unless `--allow-modifying`, `--allow-destructive`, or `--allow-plan` is passed. `opsh attach <host>` opens an operator-only interactive terminal.
- Works with Anthropic, OpenAI (Chat Completions and Responses), Gemini, and OpenAI-compatible endpoints such as OpenRouter, DeepSeek, Groq, Ollama, LM Studio, llama.cpp, and vLLM. `/models` uses a live, searchable models.dev catalog with cached offline fallback; provider presets fill in base URLs and key variables.
- Keeps long tasks inside the model window: token-aware compaction writes a checkpoint and keeps the newest turn, and a provider context-overflow rejection triggers compaction and a retry.
- Saves durable sessions and shows open ones in a tab strip under the header; hover a tab to close it from the strip without deleting it. Launch opens the most recent saved session; use `/new` for a fresh one. Use `/sessions` to resume or delete one (`Ctrl+D` twice), `opsh --continue` or `opsh --session <id>` to resume explicitly, and `opsh sessions list|export|remove` without the TUI.
- Provides a full-screen TUI on OpenTUI's native cell renderer, with mouse selection, line-based transcript scrolling, optional model-reasoning display, and direct `/run` commands when no model is needed.

## Documentation

| Document | Contents |
| --- | --- |
| [Getting started](docs/GETTING-STARTED.md) | Install, first run, and a short tour |
| [Configuration](docs/CONFIGURATION.md) | Config files, precedence, and every setting |
| [Hosts and targets](docs/HOSTS.md) | Inventory, SSH auth, import, and target expressions |
| [Models](docs/MODELS.md) | Providers, local inference, selection, and troubleshooting |
| [TUI](docs/TUI.md) | Full-screen UI, scrolling, keys, slash commands, and `/run` |
| [Security model](SECURITY.md) | Enforced controls, threat model, and known limits |
| [Architecture](docs/DESIGN.md) | Layers, state model, agent loop, and SSH internals |
| [Development](docs/DEVELOPMENT.md) | Build, test, project layout, and fixtures |

Full documentation index: [docs/README.md](docs/README.md).

## Safety in one paragraph

`opsh` enforces target containment, risk classification, approval policies, host-key verification, command timeouts with remote process kills, secret redaction, and audit logging. These controls are pattern-based and are not a substitute for operator judgment. See [SECURITY.md](SECURITY.md) for the honest threat model.

## License

Released under the [MIT License](LICENSE).
