# Context, skills, and custom commands

opsh can load operator guidance from `AGENTS.md`, reusable skill instructions from `SKILL.md` files, and custom slash-command prompt templates. This context is advisory: it helps the model follow local conventions and procedures, but it is not policy.

## AGENTS.md

opsh layers two optional files:

| Layer | Location |
| --- | --- |
| User | `~/.config/opsh/AGENTS.md` |
| Project | `<workspace>/AGENTS.md` |

`$XDG_CONFIG_HOME` replaces `~/.config`. The project file applies only when opsh has a launch workspace. `opsh exec` runs without a local workspace, so it loads user-level `AGENTS.md` and skills but not project-scoped guidance, skills, custom commands, or project packages; the TUI and local API prompt runs with `workspaceRoot` load both layers. There is no ancestor search: only the launch directory's `AGENTS.md` is read.

Both files are loaded for each new model task, after the target and host profile are resolved. The prompt labels them as guidance and keeps the hard safety rules, mode, target set, approvals, and tool availability unchanged. An `AGENTS.md` cannot change those controls; only the operator can.

- Content is redacted with the configured redaction patterns before it is sent to the model.
- Files are limited to 12,000 characters each; a truncated file is marked in the prompt.
- Symlinks and non-regular files are ignored with a warning.
- `/context` shows which guidance files were loaded; `/reload` reports a fresh load.

`AGENTS.md` is for preferences, operating conventions, and domain notes. Use [runbooks](RUNBOOKS.md) for executable procedures and [skills](#skills) for reusable task instructions. `AGENTS.md` content does not execute anything and does not grant approvals.

## Skills

Skills are reusable instructions for a particular kind of work. Each skill is a directory containing `SKILL.md` (and optionally supporting files such as `references/` or `scripts/`):

| Layer | Location |
| --- | --- |
| User skills | `~/.config/opsh/skills/<id>/SKILL.md` |
| Project skills | `<workspace>/.opsh/skills/<id>/SKILL.md` |

The id is the directory name: letters, numbers, dot, underscore, or dash. A project skill overrides a user skill with the same id. Nested grouping directories are searched up to four levels; hidden directories, `node_modules`, and symlinks are skipped.

`SKILL.md` starts with YAML frontmatter:

```markdown
---
name: Nginx check
description: Validate nginx configuration before reloading or restarting a service.
---

Run `nginx -t` first. If it fails, stop and report the error before making changes.
```

`description` is required and is what determines when the model considers the skill; `name` defaults to the id. Invalid frontmatter, a missing description, or an empty body skips the skill with a warning. Bodies and supporting files are capped at 16,000 characters and redacted.

At task start, opsh advertises only each skill's id and description. The model loads the full instructions on demand with the read-only `use_skill` tool:

```json
{ "id": "nginx-check" }
```

The model may load a supporting file inside that skill's directory with `file`; traversal and symlinks are refused:

```json
{ "id": "nginx-check", "file": "references/checklist.md" }
```

Skills are guidance, not policy. They are available in plan and build mode, never change the target set or approvals, and any command or edit they suggest still goes through the normal tools, approvals, audit, and redaction. Loading a skill or its supporting file does not execute it. Use [runbooks](RUNBOOKS.md) when you need an approved, repeatable command sequence.

## Custom commands

Custom slash commands are Markdown prompt templates:

| Layer | Location |
| --- | --- |
| User commands | `~/.config/opsh/commands/<name>.md` |
| Project commands | `<workspace>/.opsh/commands/<name>.md` |

The filename without `.md` becomes the command name: lowercase letters, numbers, dashes, or underscores. Built-in slash commands cannot be replaced, and a project command overrides a user command with the same name. Files are discovered at startup and refreshed by `/reload`; custom commands appear in prompt suggestions, the command palette, and `/context`.

```markdown
---
description: Review nginx health on the selected hosts
argument-hint: <service>
---

Check the configuration and service state for $1 on the selected hosts.
Do not restart or reload anything; report findings only.
```

Frontmatter supports `description` and `argument-hint` (both optional). The body supports `$ARGUMENTS` for the raw argument string and `$1`, `$2`, ... for quoted words. If the body has no placeholder, supplied arguments are appended after a blank line. Arguments are parsed as literal text; there is no shell evaluation and no `!command` expansion.

Running `/nginx-review nginx` expands the template into a normal user prompt. Template bodies and arguments are redacted, and any command or edit the model chooses still goes through the normal tools, approvals, target containment, audit, and redaction. Custom commands cannot change the approval mode, target, model, or effort; those remain operator controls.

## Packages

Declarative [packages](PACKAGES.md) can contribute skills, custom commands, runbooks, and themes. Package resources load through the same validators and limits as local files, with local files winning over package resources within the same scope and project entries winning over user entries. `/context` shows each loaded package with resource counts and provenance, and `/reload` refreshes packages along with other context sources.

## MCP tools

Configured [MCP](MCP.md) servers contribute dynamic tools named `mcp__<server>__<tool>`. They are advertised separately in the system prompt and are not advisory context: every modifying tool call asks for approval and every call is audited. `/context` lists the configured servers, state, and warnings; `/reload` refreshes MCP configuration and reconnects enabled servers.
