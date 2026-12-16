# Getting started

## Requirements

The prebuilt glibc binaries have no runtime dependencies beyond `ssh-agent` (or key files). Alpine and other musl-based distributions use the `-musl` build, which needs the `libstdc++` runtime (`apk add libstdc++`, or the equivalent for your distribution); the installer checks for it. The npm package requires Node.js 26.4 or newer, because OpenTUI uses Node's FFI. A terminal at least 80 columns wide is recommended.

`opsh` never stores SSH passwords, key passphrases, or sudo passwords on disk. Model API keys come from environment variables or `~/.local/share/opsh/auth.json`, which `/models` writes with mode `0600`.

## Install

Linux and macOS:

```bash
curl -fsSL https://opsh.dev/install.sh | sh
```

The installer places a verified, self-contained binary in `~/.local/bin` and adds that directory to your shell profile (Linux/macOS) or user PATH (Windows). On musl-based Linux it downloads the `-musl` build. Open a new shell or run the `source` command it prints. Set `OPSH_INSTALL_DIR` to choose another directory, `OPSH_VERSION` to install a specific release, or `OPSH_NO_MODIFY_PATH=1` to skip the profile change. The network download shows progress when the terminal is interactive and plain stage lines when output is redirected.

Windows (PowerShell):

```powershell
irm https://opsh.dev/install.ps1 | iex
```

With npm (Node.js 26.4+):

```bash
npm install -g @opsh-dev/opsh
```

Upgrade later with:

```bash
opsh upgrade
```

Remove it with:

```bash
opsh uninstall            # binary and the installer PATH entry
opsh uninstall --purge    # also delete config, sessions, tasks, audit logs, and cache
```

`opsh uninstall --dry-run` prints what would be removed. `--purge` asks for confirmation unless `--yes` is passed. npm installs are removed with `npm uninstall -g @opsh-dev/opsh`; Homebrew and Scoop installs are refused.

From a checkout, for development:

```bash
npm install
npm run build
npm link        # or: npm install -g .
opsh
```

For an edit-run loop, use `npm run dev` instead of building and linking.

## First run

`opsh` creates the following files and directories when needed:

| Path | Purpose |
| --- | --- |
| `~/.config/opsh/config.yaml` | Main configuration |
| `~/.config/opsh/hosts.yaml` | Host inventory; never contains secrets |
| `~/.config/opsh/rules/*.yaml` | Editable command risk rules |
| `~/.config/opsh/runbooks/*.yaml` | Saved procedures for `/runbooks` and `opsh runbook` |
| `~/.local/share/opsh/audit.jsonl` | Append-only command audit log |
| `~/.local/share/opsh/tasks/<task_id>.json` | Redacted task history and full command output |
| `~/.local/share/opsh/sessions/<session_id>.json` | Redacted conversation context, title, target, and UI metadata for `/sessions` and `opsh --continue`; mode `0600` |
| `~/.local/share/opsh/state.json` | Persisted UI state, including the selected model id, per-model reasoning effort, color theme, sidebar layout, and the ordered ids of open session tabs |
| `~/.local/share/opsh/prompt-history.jsonl` | Shared prompt recall history for `↑`/`↓`; last 100 submitted prompts, mode `0600` |
| `~/.local/share/opsh/auth.json` | Stored model API keys written by `/models`; mode `0600` |
| `~/.local/share/opsh/models.json` | Cached models.dev catalog used by `/models`; refreshed in the background |

`$XDG_CONFIG_HOME` and `$XDG_DATA_HOME` are respected. On first launch, concrete entries from `~/.ssh/config` are imported into `hosts.yaml`. Wildcard `Host` blocks, `Match` blocks, and `Include` directives are skipped rather than guessed.

Re-import at any time:

```bash
opsh hosts import           # add missing hosts
opsh hosts import --update  # replace existing entries from ~/.ssh/config
opsh hosts list
```

## Add a model

The fastest path is to start `opsh` and run `/models`. If nothing is configured, the provider catalog opens directly: choose a provider, paste the API key when prompted, then choose any model from that provider. The key is stored in `~/.local/share/opsh/auth.json` (mode `0600`), the selected model becomes active immediately, and that provider's models stay visible in `/models` under the provider name.

To keep models in configuration instead, add entries under `llm.models` in `~/.config/opsh/config.yaml`, then select one:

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

```bash
opsh models list
opsh models use local
opsh models remove local
opsh config validate
```

Known providers are `anthropic`, `openai`, and `openai-compatible`. See [Models](MODELS.md) for provider-specific examples and compatibility notes.

## A short tour

1. Start `opsh` in a terminal that can reach your servers.
2. Press `Tab` to focus the sidebar, use `↑`/`↓` to pick a host, and press `Space` to add it to the target set. Alternatively run `/target` and choose hosts, tags, or groups from the picker. With no host selected, a prompt runs local-only against the launch directory; remote tools stay unavailable until you add a target.
3. Type a task in the prompt, for example: `Check disk usage on the selected hosts.`
4. With more than one host selected, confirm the resolved host list; opsh asks once per task. If the agent proposes a plan, you can approve, edit, or reject it. A plan is optional.
5. Review each modifying or destructive command before approving it. Destructive commands and critical writes show a danger badge and use the same `y`/`n` approval dialog; sensitive reads of keys and credentials ask first too.
6. Press `Ctrl+O` to collapse or expand the newest agent turn's thinking and tool trace. Use the mouse wheel, `PgUp`/`PgDn`, or `Home`/`End` to scroll the transcript. Drag across the transcript or the prompt to select text; the selection is copied on release and stays highlighted until you click or press `Esc`.
7. Use `/run` when you already know the exact command and do not need the model; enter the command in the picker.
8. Use `/runbooks` for a saved procedure that should run the same way each time, with variables, a preview, and per-step approvals. See [Runbooks](RUNBOOKS.md).

Useful first commands:

```bash
opsh models list
opsh hosts list
opsh audit tail
opsh audit verify
opsh config validate
```

## Where to next

- [Configuration](CONFIGURATION.md) — every setting and how files are merged.
- [Hosts and targets](HOSTS.md) — inventory, SSH auth, jump hosts, and target expressions.
- [TUI](TUI.md) — full-screen UI, keys, slash commands, and `/run`.
- [Runbooks](RUNBOOKS.md) — saved procedures, variables, and CLI execution.
- [Security model](../SECURITY.md) — what is enforced and what is not.
