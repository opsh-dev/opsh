# TUI

`opsh` runs in the terminal's alternate screen, like vim, htop, or opencode. The shell behind it is preserved but not visible while opsh runs. Command output is scrolled inside the transcript rather than in the terminal's scrollback.

## Scrolling

- Mouse wheel: 3 lines per notch.
- `PgUp` / `PgDn`: one page.
- `Ctrl+Home` / `Ctrl+End`: top of the transcript / follow new output.
- `Home` / `End` also scroll the transcript when the sidebar is focused.

When you are scrolled up, the prompt shows `↑ N line(s) · End`. New output does not move the content you are reading; at the bottom, the transcript follows new output automatically.

Mouse reporting is enabled for the wheel. Hold `Shift` while dragging to use the terminal's native text selection.

## Keys

| Key | Action |
| --- | --- |
| `Tab` | Switch focus between input and sidebar |
| `Shift+Tab` | Previous field in a host form |
| `←` / `→` | Move the prompt cursor |
| `Home` / `End` | Prompt start / end (transcript top / bottom when the sidebar is focused) |
| `Ctrl+A` / `Ctrl+E` | Prompt start / end |
| `Backspace` / `Delete` | Delete before / at the prompt cursor |
| `Ctrl+U` | Clear the prompt |
| `↑` / `↓` | Sidebar navigation, or command history in the input |
| `Space` | Toggle the selected host in the target set |
| `c` / `x` / `r` | Connect / disconnect / reconnect the selected host |
| `a` / `e` / `d` | Add / edit / delete the selected host |
| `Enter` | Send input; save a host form |
| `Shift+Enter` | Insert a newline in the prompt |
| `Ctrl+J` / `Alt+Enter` | Insert a newline on terminals that do not distinguish modified Enter |
| `Ctrl+P` | Command palette |
| `Ctrl+O` | Collapse or expand the newest per-host output block |
| `PgUp` / `PgDn` | Scroll transcript by a page |
| `Ctrl+Home` / `Ctrl+End` | Transcript top / follow new output |
| `Ctrl+C` twice | Stop the running task; exit when idle |
| `y` / `n` | Approve / deny a pending request |
| `e` | Edit a proposed plan |
| `Ctrl+S` | Approve an inline-edited plan |
| `Esc` | Cancel a modal or leave the sidebar |

`Shift+Enter` requires a terminal that reports modified Enter (for example Kitty, WezTerm, foot, or Ghostty via the Kitty keyboard protocol). If your terminal sends the same byte for Enter and Shift+Enter, use `Ctrl+J` or `Alt+Enter` to insert a newline instead.

Approval prompts show the exact command and host list. `write_file` always shows a diff and requires approval.

## Slash commands

| Command | Purpose |
| --- | --- |
| `/target <expr>` | Set the target set |
| `/run [opts] <command>` | Run directly without the LLM |
| `/model [id]` | List models or switch to one |
| `/hosts` | List hosts and status |
| `/connect <host\|all>` | Open SSH sessions |
| `/disconnect <host\|all>` | Close SSH sessions |
| `/reconnect <host>` | Reconnect a host |
| `/plan` | Show the current plan |
| `/approve`, `/deny` | Answer a pending request |
| `/audit` | Show recent audit entries |
| `/stop` | Cancel the task and in-flight commands |
| `/clear` | Clear the transcript |
| `/help` | List commands and keys |
| `/quit`, `/exit` | Exit opsh |

## Targets

Bare names match host names. Target expressions support `tag:`, `group:`, `name:`/`host:`, globs, parentheses, `AND`, `OR`, and `NOT`.

```text
/target web-01
/target web-01,web-02,db-01
/target tag:web
/target tag:web AND NOT tag:staging
/target group:eu-west
/target (tag:web OR tag:db) AND group:prod
/target all
```

The target set is fixed for the task and enforced for every tool call. Disconnected hosts appear as `skipped`, never silently replaced.

## Direct commands

Use `/run` when you already know the command and do not need the model:

```text
/run df -P -h
/run --timeout 15 systemctl status nginx
/run --sudo tail -n 100 /var/log/syslog
```

Options must come before the command:

- `--sudo` — run through sudo and prompt for the password (memory only).
- `--timeout <seconds>` — override the command timeout.

`/run` skips the LLM and plan gate, but not the safety gate. Target containment, risk classification, approvals, multi-host confirmation, sudo prompting, timeout/kill, redaction, audit, and task history still apply.

## Output blocks

Each host result is a block:

- `Ctrl+O` collapses or expands the newest block.
- The block header shows the command, host, status, and duration.
- Long stdout/stderr is clipped in the TUI; the full redacted output is stored in the task history file.
- The transcript is line-scrollable, including within one long command output.
