<p align="center">
  <img src="docs/assets/opsh-logo.svg" width="75" alt="opsh">
</p>

<p align="center">
  <strong>Operator Shell</strong> — a terminal AI assistant for system administrators.<br>
  Describe an operational task, choose the hosts it may touch, review the plan,<br>
  and watch commands run over SSH with per-host output.
</p>

<p align="center">
  <a href="https://github.com/opsh-dev/opsh/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/opsh-dev/opsh?style=flat-square"></a>
  <a href="https://www.npmjs.com/package/@opsh-dev/opsh"><img alt="npm" src="https://img.shields.io/npm/v/@opsh-dev/opsh?style=flat-square&color=cb3837"></a>
  <a href="https://github.com/opsh-dev/opsh/actions"><img alt="CI Status" src="https://img.shields.io/github/actions/workflow/status/opsh-dev/opsh/ci.yml?style=flat-square&label=build"></a>
  <img alt="Platforms: Linux, macOS, Windows" src="https://img.shields.io/badge/platforms-linux%20%7C%20macOS%20%7C%20windows-blue?style=flat-square">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square"></a>
</p>

<p align="center">
  <img src="docs/assets/opsh-terminal.png" width="900" alt="opsh TUI showing a transcript, host output, and the prompt">
</p>

> [!WARNING]
> `opsh` executes real commands with the remote user's privileges. Review every plan and approval. Read [SECURITY.md](SECURITY.md) before using it on production hosts.

## Install

Linux and macOS:

```bash
curl -fsSL https://opsh.dev/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://opsh.dev/install.ps1 | iex
```

The installer downloads a self-contained binary into `~/.local/bin` (no sudo), verifies its SHA-256 checksum, and adds that directory to your shell profile (Linux/macOS) or user PATH (Windows) so future shells can find `opsh`. Open a new shell, or run the `source` command it prints. On Alpine and other musl-based Linux distributions it fetches the `-musl` build, which needs the `libstdc++` runtime (`apk add libstdc++`).

With npm (requires Node.js 26.4+):

```bash
npm install -g @opsh-dev/opsh
```

Upgrade at any time:

```bash
opsh upgrade
opsh upgrade --check   # report only; exits 1 when a newer release exists
```

Inside the TUI, `/upgrade` performs the same check and asks before installing.

If the [background daemon](docs/DAEMON.md#after-an-upgrade) is running, `opsh upgrade` offers to restart it once its active runs finish.

To remove opsh:

```bash
opsh uninstall            # remove the binary and the installer PATH entry
opsh uninstall --purge    # also delete config, sessions, tasks, and audit history
```

## First run

Start `opsh` and run `/models` to choose a provider and paste an API key. The key is stored in `~/.local/share/opsh/auth.json` with mode `0600`; hosts are imported from `~/.ssh/config` on first launch.

```bash
opsh
```

## What it does

- Runs commands over SSH on one host or many, with per-host output and timeouts.
- Copies files and whole directories to and from hosts, with one approval, progress, and a backup of every replaced file; edits files as root through sudo when asked to.
- Connects directly, through jump hosts, or through a `ProxyCommand` such as AWS Session Manager.
- Targets Linux, macOS/FreeBSD, Windows OpenSSH, VMware ESXi, and vendor CLIs such as Cisco IOS and Juniper Junos. New hosts default to `platform: auto`, detected after connecting; you can still set `platform` and a `shell` override explicitly.
- Classifies commands in the target's own language: POSIX `sh`, PowerShell, or a vendor allowlist. Mixed command languages in one target set are refused, and an unknown shell fails closed.
- Saves repeatable procedures as runbooks: reviewed steps, variables, optional per-step host subsets, rolling batches that stop on failure and can be resumed, and `--dry-run`, all through the same safety gates.
- Loads layered `AGENTS.md` guidance and on-demand `SKILL.md` skills from the operator config and, when a launch workspace is available, the workspace; expands user/project custom slash-command prompt templates.
- Connects to stdio and streamable HTTP [MCP](docs/MCP.md) servers, exposing their tools through the same approval, policy, redaction, and audit path; project MCP config requires `opsh trust`.
- Installs declarative [packages](docs/PACKAGES.md) from local paths, npm, or git that bundle skills, custom commands, runbooks, and themes; package content is hash-checked and project declarations require trust.
- Optionally keeps tasks running in a local, per-user daemon after you close the terminal; reopen the session or `opsh daemon follow` a run to see its output and answer its approvals.
- Answers side questions with `/btw <question>` using the session context, without adding them to the conversation.
- Unifies file and command tools under an explicit `scope`: `local` for the launch workspace and `remote` for the selected hosts. A prompt with no host selected runs local-only. Local file changes and commands ask for approval, except proven reads inside the workspace; local commands run with your user privileges and are not sandboxed.
- Constrains every tool call to the selected target set and classifies command risk before execution.
- Turns risk into composable capabilities (`fs.write.critical`, `net.egress`, `priv.escalate`, `fs.read.sensitive`, and more) and evaluates them with one capability policy.
- Keeps read-only network probes (`curl -I`, `dig`, `ping`, database clients) on inventory hosts, loopback, or an explicit allowlist; other destinations need approval.
- Asks for approval before modifying or destructive actions; `plan` mode blocks them entirely. Destructive commands and writes to system paths use the same explicit approval dialog with a danger badge.
- Asks before reading private keys, credentials, account databases, and process secrets, even through a proven read-only command.
- Redacts secrets before transcripts, history, audit entries, and LLM requests, and records every decision — including denials — in a hash-chained audit log that `opsh audit verify` can check.
- Works with Anthropic, OpenAI, Gemini, and OpenAI-compatible endpoints, including local models.

## Documentation

| Document | Contents |
| --- | --- |
| [Getting started](docs/GETTING-STARTED.md) | Install, first run, and a short tour |
| [Configuration](docs/CONFIGURATION.md) | Config files, precedence, and every setting |
| [Hosts and targets](docs/HOSTS.md) | Inventory, SSH auth, import, and target expressions |
| [Models](docs/MODELS.md) | Providers, local inference, selection, and troubleshooting |
| [TUI](docs/TUI.md) | Full-screen UI, scrolling, keys, slash commands, and `/run` |
| [Tools](docs/TOOLS.md) | Unified local/remote operations, the `scope` parameter, and approvals |
| [MCP](docs/MCP.md) | MCP servers, tool approvals, project trust, and `/mcp` |
| [Packages](docs/PACKAGES.md) | Declarative skills, commands, runbooks, and themes from local, npm, or git packages |
| [Runbooks](docs/RUNBOOKS.md) | Saved procedures, variables, targets, and CLI/TUI execution |
| [Daemon](docs/DAEMON.md) | Optional background daemon: tasks that survive closing the terminal |
| [Local API](docs/API.md) | Public local API, TypeScript client, and versioned headless JSONL events for scripts and CI |
| [Security model](SECURITY.md) | Enforced controls, threat model, and known limits |
| [Architecture](docs/DESIGN.md) | Layers, state model, agent loop, and SSH internals |
| [Contributing](CONTRIBUTING.md) | Setup, pull-request workflow, and local verification |

Full index: [docs/README.md](docs/README.md).

## Contact

[contact@opsh.dev](mailto:contact@opsh.dev)

## Development

Node.js 26.4+, npm, and (optionally) Bun for standalone binaries.

```bash
npm install
npm run dev        # tsx src/cli.ts
npm test
npm run build
npm run build:binary
```

See [Development](docs/DEVELOPMENT.md) for the project layout, tests, and release process. Contributions follow the pull-request workflow in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Released under the [MIT License](LICENSE).
