# opsh documentation

New here? Start with [Getting started](GETTING-STARTED.md), then add hosts and a model.

| Document | Read it for |
| --- | --- |
| [Getting started](GETTING-STARTED.md) | Install, first run, and a short tour |
| [Configuration](CONFIGURATION.md) | Config files, precedence, and the full reference |
| [Hosts and targets](HOSTS.md) | `hosts.yaml`, target platforms and shells, SSH auth, import, and target expressions |
| [Models](MODELS.md) | Providers, local inference, selection, and troubleshooting |
| [TUI](TUI.md) | Full-screen UI, scrolling, keys, slash commands, and `/run` |
| [Tools](TOOLS.md) | Unified local/remote operations, the `scope` parameter, and approvals |
| [Context and skills](CONTEXT.md) | `AGENTS.md` guidance, on-demand `SKILL.md` instructions, and custom slash commands |
| [MCP](MCP.md) | stdio/HTTP MCP servers, tool approvals, project trust, and `/mcp` |
| [Packages](PACKAGES.md) | Declarative packages for skills, commands, runbooks, and themes |
| [Runbooks](RUNBOOKS.md) | Saved procedures, variables, targets, and execution |
| [Daemon](DAEMON.md) | Background runs that survive closing the terminal, and `opsh daemon` |
| [Local API](API.md) | Public local HTTP/SSE API v1, the typed client, and the versioned headless JSONL contract |
| [Security model](../SECURITY.md) | Threat model, enforced controls, and known limits |
| [Architecture](DESIGN.md) | Layers, state, agent loop, and SSH internals |
| [Development](DEVELOPMENT.md) | Build, test, project layout, review workflow, and fixtures |
| [Contributing](../CONTRIBUTING.md) | Setup, branches, pull requests, and local verification |
| [v0.3.0 release notes](RELEASE-0.3.0.md) | MCP, packages, project trust, and the headless JSONL contract |
| [Docker OpenSSH fixture](../test/integration/docker/README.md) | Containerized integration testing |

The root [README](../README.md) is intentionally short. Detailed behavior belongs in the documents above.
