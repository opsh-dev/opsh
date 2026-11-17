---
title: Install
description: Install opsh with the one-shot installer or npm.
---

## Requirements

- **Node.js 26.4 or newer.** The TUI uses OpenTUI's native renderer and Node FFI.
- **OpenSSH** and `ssh-agent`, or key files for host authentication.
- An interactive terminal at least **80 columns** wide.

## One-shot install

```bash
curl -fsSL https://opsh.dev/install | bash
```

The installer checks your Node.js version and installs opsh into a per-user prefix. It never uses
`sudo` and does not modify your shell configuration silently.

To pin a version, pass arguments through `bash`:

```bash
curl -fsSL https://opsh.dev/install | bash -s -- --version 0.1.0
```

If `~/.local/bin` is not on your `PATH`, the installer prints the line to add to your shell profile.
You can also choose a different location:

```bash
curl -fsSL https://opsh.dev/install | bash -s -- --prefix "$HOME/.local"
```

## npm

```bash
npm install -g @xetxezarreta/opsh
```

The binary is always named `opsh`.

## First run

```bash
opsh
```

On first launch, opsh creates its configuration under the XDG directories:

| Path | Purpose |
| --- | --- |
| `~/.config/opsh/config.yaml` | Main configuration |
| `~/.config/opsh/hosts.yaml` | Host inventory; never contains passwords |
| `~/.config/opsh/rules/*.yaml` | Editable command risk rules |
| `~/.local/share/opsh/audit.jsonl` | Append-only command audit log |
| `~/.local/share/opsh/tasks/` | Redacted task history |
| `~/.local/share/opsh/state.json` | Selected model and reasoning effort |

Concrete hosts from `~/.ssh/config` are imported on first run. Add at least one model under
`llm.models`, then select it:

```bash
opsh models list
opsh models use <id>
opsh config validate
```

Inside the TUI, use `/model`, `/target`, `/run`, and `/help`. Press `Ctrl+P` for the command
palette and key reference.

## Verify the installation

```bash
opsh --version
opsh config validate
opsh hosts list
```

Continue with [Getting started](/docs/getting-started/) for the first-run tour.
