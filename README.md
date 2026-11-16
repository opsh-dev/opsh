<p align="center">
  <img src="docs/assets/opsh-icon2.svg" width="75" height="75" alt="opsh icon">
</p>

<h1 align="center">opsh</h1>

<p align="center"><strong>Operator Shell</strong> — a terminal AI assistant for Linux servers.</p>

Describe an operational task, choose the hosts it may touch, review the plan, and watch commands run over SSH with per-host output.

> [!WARNING]
> `opsh` executes real commands with the remote user's privileges. Review every plan and approval. Read [SECURITY.md](SECURITY.md) before using it on production hosts.

## Quick start

Requirements: Node.js 20+, OpenSSH, and a terminal at least 80 columns wide. Authentication uses your existing `ssh-agent` or key files.

```bash
npm install
npm run build
npm link        # or: npm install -g .
opsh
```

For development, use `npm run dev` instead.

The first run creates `~/.config/opsh/config.yaml`, imports concrete hosts from `~/.ssh/config`, and creates the rules and data directories. Add a model under `llm.models`, then select it:

```bash
opsh models list
opsh models use <id>
opsh config validate
```

Minimal local model example:

```yaml
llm:
  active: local
  models:
    - id: local
      provider: openai-compatible
      model: <served-model-name>
      baseURL: http://127.0.0.1:11434/v1
      inputCostPerMTok: 0
      outputCostPerMTok: 0
```

Inside the TUI, use `/model`, `/target`, `/run`, and `/help`.

## What it does

- Runs commands over SSH on one host or many, with per-host output and timeouts.
- Enforces the selected target set for every tool call.
- Classifies command risk and asks for approval before modifying or destructive actions.
- Redacts secrets before transcripts, task history, audit entries, and LLM requests.
- Records every executed command in an append-only JSONL audit log.
- Works with Anthropic, OpenAI (Chat Completions and Responses), Gemini, and OpenAI-compatible endpoints such as OpenRouter, DeepSeek, Groq, Ollama, LM Studio, llama.cpp, and vLLM. Provider presets fill base URLs and key variables.
- Provides a full-screen TUI with line-based transcript scrolling, optional model-reasoning display, and direct `/run` commands when no model is needed.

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

ISC.
