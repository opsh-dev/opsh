# Context and skills

opsh can load operator guidance from `AGENTS.md` and reusable skill instructions from `SKILL.md` files. This context is advisory: it helps the model follow local conventions and procedures, but it is not policy.

## AGENTS.md

opsh layers two optional files:

| Layer | Location |
| --- | --- |
| User | `~/.config/opsh/AGENTS.md` |
| Project | `<workspace>/AGENTS.md` |

`$XDG_CONFIG_HOME` replaces `~/.config`. The project file applies only when opsh has a launch workspace. There is no ancestor search: only the launch directory's `AGENTS.md` is read.

Both files are loaded for each new model task, after the target and host profile are resolved. The prompt labels them as guidance and keeps the hard safety rules, mode, target set, approvals, and tool availability unchanged. An `AGENTS.md` cannot change those controls; only the operator can.

- Content is redacted with the configured redaction patterns before it is sent to the model.
- Files are limited to 12,000 characters each; a truncated file is marked in the prompt.
- Symlinks and non-regular files are ignored with a warning.
- `/context` shows which guidance files were loaded; `/reload` reports a fresh load.

`AGENTS.md` is for preferences, operating conventions, and domain notes. Use [runbooks](RUNBOOKS.md) for executable procedures and [skills](#skills) for reusable task instructions. `AGENTS.md` content does not execute anything and does not grant approvals.
