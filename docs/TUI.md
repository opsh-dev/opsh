# TUI

`opsh` runs in the terminal's alternate screen, like vim or htop. The shell behind it is preserved but not visible while opsh runs. Command output is scrolled inside the transcript rather than in the terminal's scrollback.

## Layout

- The flat header shows `❯ opsh`, the version, and `operator shell` on the left. The right side shows the [task server status](#task-server-status). A thin rule separates it from the body. When the launch check finds a newer release, the version becomes `v0.1.9 → v0.2.0` in the warning color; run `/upgrade` to install it. After a successful install it shows `restart` until opsh is restarted.
- Below the header, a full-width session strip spans the sidebar and transcript. It has one tab row plus a rule matching the header separator, and shows the tabs that were open when you last quit plus a fresh current tab. Normal launch restores that tab row, appends an untouched `New session` tab at the right, and makes it active; an untouched scratch tab is not saved or restored. `opsh --continue` opens the latest saved session active, and `opsh --session <id>` opens a specific one. The active tab uses the raised background; click a tab to switch, `+` starts a new session tab at the right end of the strip, and chevrons page through overflow. Hover any tab to reveal `×`; hovering also scrolls a title that does not fit, so the full name can be read without widening the strip. Clicking the tab switches to it, and clicking `×` closes it with a right-to-left slide. Right-clicking a tab opens its context menu: `New session`, `Rename`, `Copy session ID`, `Delete session`, and `Close`. New and resumed tabs slide open. A session with content stays in `/sessions`, while an untouched blank session is deleted so it cannot accumulate. Closing the current tab switches to the next open tab, or starts a fresh one. On a blank new session, `+` and `×` replace it with another blank tab instead of stacking empty sessions: `×` slides the old tab closed right-to-left before the new one opens, and `+` shows the new tab first and then closes the old one. Closed tabs with content remain in `/sessions` and reopen when selected. `Ctrl+Tab`/`Ctrl+Shift+Tab` cycle tabs and `Alt+1…9` jumps to a tab by position. A spinner marks a tab whose task is still running, including while another tab is active. Switching or creating tabs does not stop it; closing a running tab hides it and the task continues, and selecting it from `/sessions` reopens it. A new tab stays `New session` until it is named: the active model names it from the first agent prompt, while `/run` and `/runbooks` use a local title from the command or runbook name without a model request. A manual rename always wins. The strip costs two terminal rows, including at `80x24`.
- Tasks, `/run`, and runbooks run in a task server, and the sidebar shows that server's SSH connections. When an opsh daemon is running and `daemon.use` is `auto`, the TUI uses it and says so in a startup notice; quitting then detaches instead of cancelling, and reopening the session replays the task's output and shows any approval waiting for an answer. Otherwise, or with `opsh --no-daemon`, the TUI starts a private server that stops with it. See [Daemon](DAEMON.md).
- While the TUI runs, the terminal tab/window title shows `opsh` plus the active target, for example `opsh · web-01,web-02`, `opsh · all hosts (3)`, or `opsh · tag:web`. It updates when the target changes and is cleared on exit. Set `ui.terminalTitle: false` to leave the terminal title alone.
- Compact context usage lives in the info bar below the prompt, as `12.3k tok (6%)`. The token count is the latest prompt-context size for the active session, and the percentage is that size against the model's context window. It is session-specific and saved with the session; `/status` carries the detailed input/output spend and cost.
- The prompt status line below the input aligns with the prompt text and shows the mode, target, active branch label (when set), model, and, when set, the reasoning effort in parentheses after the model (for example `Build · target 2/5 · ⑂ pre-restart · deepseek-vllm (high)`). The mode comes first because it is the safety state that determines what the next prompt can do. The prompt rules and `❯` use the same mode color while focused. A blank row separates the status line from the input so the text does not crowd the cursor.
- The prompt shows `Ask anything…` while it is empty and focused. Narrow panes shorten the target expression and hide the effort suffix before truncating the model name.
- The prompt is an OpenTUI textarea: the cursor, wrapping, selection, undo, and paste are native. Multi-line prompts keep the `❯` on the first line and use a blank gutter on continuation lines; when the prompt scrolls, the marker disappears once the first line is no longer visible, so the gutter never implies that a later row is the start. The plan editor and host-form fields use native textareas/inputs, and answer choices use the shared searchable list. The secret prompt is still masked by opsh because OpenTUI has no password input.
- The prompt status line shows contextual hints on the right: multiline input and slash-completion hints. A permanent transparent info bar sits below the prompt and matches the prompt width. On the left it shows the launch workspace path when idle, shortened to `~/...` when it is under the user's home directory (or `∴ Ready` if none is known), or the spinner and `Esc to cancel` while running; the first `Esc` changes it to `Esc again to cancel`, and a second `Esc` within two seconds cancels. On the right it shows context tokens and percentage, then `Ctrl+P commands`; on narrow panes usage drops first, and the palette hint shortens to `Ctrl+P` and then hides. While an approval or other modal prompt owns the pane, the bar is blank. `Ctrl+C` only clears the prompt and never cancels a running task.
- When a provider rate-limits or temporarily fails a model call, the active turn summary shows `retrying in Ns (attempt X/Y)` with the reason. The countdown updates in place, the rest of the transcript stays visible, and double `Esc` or `/stop` cancels the request or the wait. The retry line disappears as soon as normal output resumes.
- `/status` shows uncached input, cache reads/writes, output, and cost separately.
- OpenTUI debounces `SIGWINCH` for 100 ms (`debounceDelay` in the renderer config), so horizontal drags keep the current frame and reflow once the terminal has been quiet. opsh flushes height changes immediately: shrinking discards bottom rows and growing leaves a blank strip, so waiting for the debounce would look like flicker. Width-only changes stay debounced.
- On narrow terminals the header drops the operator-shell label below 72 columns and the version below 50. When an update is available the version compacts to `v0.1.9 ↑`. The hosts sidebar shrinks with the window and hides when fewer than 40 columns would remain for the transcript (around 60 columns total), so the prompt stays usable.
- Drag the sidebar's right divider to resize it, or press `Ctrl+←`/`Ctrl+→` while the sidebar has focus. The width is saved in `state.json`, minimum 18 columns, and capped at 64 columns or half the frame, whichever is smaller.
- The main window and every picker, submenu, and dialog are designed to fit `80x24`: overlays clamp to the transcript pane, the sidebar can collapse, and long menus scroll instead of clipping their borders. Wider terminals grow content up to the shared overlay maxima. Every overlay subtracts the same title/action-footer row budget from its height; narrow footers drop secondary actions first, while the primary action and the header `esc` stay visible.

### Task server status

| Header | Meaning |
| --- | --- |
| `○ no daemon` | Tasks run in this TUI's private server, the default. Quitting cancels them. |
| `● daemon` | Tasks run in the shared daemon and keep running after you quit. |
| `◌ reconnecting` | The connection to the daemon has been down for over a second and is being retried. |
| `○ daemon lost` | The daemon could not be reached again. New tasks run in a private server; a task that was running may still continue in the daemon. Restart opsh to use the daemon again. |
| `✗ offline` | No server can run tasks. Restart opsh. |

This is about the daemon, not your hosts. Host connections are in the sidebar: each host has a status glyph, and the `HOSTS` heading shows the targeted/total count. `/status` shows them as `N/M connected`.

## Transcript

- On a new session the transcript opens with a compact `Welcome to opsh` panel listing `/target`, `/hosts`, `/run`, `/models`, `/sessions`, `/help`, and the `Ctrl+P` palette shortcut. Its setup rows show whether a model and hosts are configured; missing entries read `not configured` with the matching `/models` or `/hosts` action, and the command hints switch to `choose model` or `add hosts` when needed. It stays at the top of the transcript until `/clear` or `/new`, so changing modes or running commands does not dismiss it. Resuming a saved session hides it. It is ordinary transcript content, so the native scrollbox and mouse selection behave the same way.
- Prompts and replies are stacked as separate blocks with an indented body, so wrapped text stays visually attached to its label. Tool calls and their host results form one block. Top-level blocks are separated by one blank line; consecutive notices stay compact as a log run.
- Assistant replies, plans, summaries, and reports use OpenTUI's native Markdown renderable: headings, lists, blockquotes, rules, inline code, emphasis, links, fenced code blocks, and GFM tables are parsed and wrapped by OpenTUI. Raw prompts are shown verbatim.
- Tool calls render as one compact line with a disclosure glyph, outcome icon, friendly label (`shell`, `read`, `write`), the command or path once, and a host suffix. Click a line to reveal its per-host output; failed, blocked, and skipped calls show their reason beneath the line while collapsed. When a single local result is expanded, its redundant host section header is omitted.
- Each agent turn shows the prompt, one execution summary (total tool calls as commands, plus thoughts), live elapsed time, and the final answer. The time stops while an approval, question, or password prompt is open; a finished or restored turn shows only the active time. `Thinking…` appears before the first tool call. Running and blocked/failed calls are not summarized, so the line does not flicker or treat safety blocks as failures. The execution block stays collapsed while running and after it finishes; press `Ctrl+O` or click the summary line to expand it. Only the newest turn's summary shows the `ctrl+o` hint; older summaries stay clickable but do not advertise a shortcut that would not reach them. Expanding the block reveals the chronological trace; reasoning rows start collapsed and show their text when clicked, while tool blocks start collapsed as compact rows inside their own rail and expand when their line is clicked.
- Slash-command output appears in a `You` block: the exact command line first, then the table or report text. `/run` uses the same block shape with its per-host results.
- Long plans are clipped in the transcript; the full text remains in the task history file.

## Message tones

Colors describe severity, not the command category. Every color is a v2 theme token:

| Token | Meaning | Examples |
| --- | --- | --- |
| `text.feedback.info.base` / `hue.accent` | Neutral information, a listing, or current state | `/status`, `/context` |
| `text.feedback.success.base` | A successful command result | `/audit`, an approved plan |
| `text.feedback.warning.base` | Partial or degraded result, or a condition that needs attention | Some target terms did not match; a canceled task |
| `text.feedback.error.base` | Failure or invalid input | Unknown command, failed connection, invalid argument |

When one command emits several messages, the strongest tone wins, so a failure never looks like a success. Risk badges use the same feedback hues: info for read-only, warning for modifying, and error for destructive actions.

## Scrolling and selection

- Mouse wheel: native scrollbox scrolling.
- `PgUp` / `PgDn`: one page.
- `Ctrl+Home` / `Ctrl+End`: top of the transcript / follow new output.
- `Home` / `End` also scroll the transcript when the sidebar is focused.

When you are scrolled up, a `Jump to bottom (Ctrl+End) ↓` popup appears centered above the prompt's top rule; click it or press `Ctrl+End` to return to the newest output. The native scrollbox keeps your position while new output arrives; at the bottom, it sticks to new output automatically. Sending a prompt or `/run` command returns to the newest output; a queued prompt that starts later does not move your position.

Mouse reporting is enabled for the wheel and for selecting text:

- Drag across the transcript or prompt to select text. OpenTUI paints the highlight and owns cursor placement; release the mouse button to copy the finished selection. Dragging across clickable transcript rows selects text without expanding or collapsing them.
- Left-click a host in the sidebar to focus the pane and move the `›` cursor to it. Left-click the transcript or the prompt to return focus to the prompt. Hovering a prompt raises its background so the right-click target is clear. Right-click a prompt for `Copy prompt`, `Save as runbook` (when the turn has a successful remote command to save), `Switch to this turn` (when it is not the active leaf), or `Fork from this turn`; the menu applies to the stored session turn that prompt started. Right-click a host for a context menu with the actions that apply to it now: connect, or disconnect and reconnect; target/untarget; edit; and delete. Use `↑`/`↓` and `Enter`, hover or click an item; `Esc` or a click elsewhere closes it.
- Right-click a group heading for `Add host`, `Rename`, `Move up`/`Move down`, and `Delete`; moves that do not apply are left out, and the `ungrouped` heading only offers `Add host`. Right-click empty sidebar space for `Add host` (`a`) and `New group` (`n`).
- Drag a host row onto a group heading or a host in another group to move it. The target group highlights while dragging; dropping on `ungrouped` clears the group. Drag a group heading onto another group: down inserts after it, up inserts before it. Drag below the list to move it last; an accent insertion line shows where it will land.
- The copy uses OpenTUI's clipboard service: the native host clipboard locally, and OSC 52 through the renderer when opsh runs over SSH.
- A temporary toast in the top-right corner confirms the copy. It auto-dismisses and never becomes a transcript entry.
- Press `Esc`, click elsewhere, or edit the prompt to clear a selection. In terminals that support it, hold `Shift` while dragging to use the terminal's own selection instead.

The TUI uses the alternate screen, so copy text while `opsh` is running; after exit, the original terminal screen is restored.

## Keys

| Key | Action |
| --- | --- |
| `Tab` | Complete a visible slash suggestion; otherwise switch focus between input and sidebar; next host-form field; switch a command menu field |
| `Shift+Tab` | Previous field in a host form; otherwise toggle `plan`/`build` for the next prompt |
| `←` / `→` | Move the prompt, host-form field, or plan cursor; choose the host-form auth method, platform, or shell (`key path` appears only for `key` auth) |
| `Home` / `End` | Prompt/host-form or plan line start / end (transcript top / bottom when the sidebar is focused) |
| `Ctrl+A` / `Ctrl+E` | Prompt start / end |
| `Backspace` / `Delete` | Delete before / at the prompt, host-form field, or plan cursor |
| `Ctrl+U` | Clear the prompt |
| `↑` / `↓` | Sidebar navigation; command history or line navigation; host-form fields; host-form key-path choices; answer choices; plan lines or approval scroll |
| `Space` | Toggle the selected host in the target set, or an item in a command menu |
| `c` / `x` / `r` | Connect / disconnect / reconnect the selected host |
| `a` / `e` / `d` | Add / edit / delete the selected host |
| `g` | Open the group picker to rename, delete, or move a group up/down |
| `m` | Move the selected host to another group |
| `n` | Create a group |
| `Ctrl+←/→` | Resize the sidebar while it has focus (saved in `state.json`) |
| `Enter` | Send input; run a highlighted slash command; save a host form; choose an answer; add a line in the plan editor |
| `Ctrl+J` | Insert a newline in the prompt (portable) |
| `Shift+Enter` | Insert a newline on terminals that report modified Enter |
| `Alt+Enter` | Insert a newline on terminals that send `ESC` + Enter |
| `Ctrl+P` | Open or close the command palette |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous session tab |
| `Alt+1…9` | Jump to a session tab by position |
| `Ctrl+O` | Collapse or expand the newest agent turn (thinking + tool trace) |
| `Ctrl+D` | In `/sessions`, press twice within two seconds to delete the highlighted saved session |
| `Ctrl+R` | In `/sessions`, rename the highlighted saved session |
| `Ctrl+B` | Show or hide the hosts sidebar |
| `PgUp` / `PgDn` | Scroll the transcript or a long approval/plan by a page; move several rows in any menu; page a tall answer chooser |
| `Ctrl+PgUp` / `Ctrl+PgDn` | Scroll the question above an answer chooser |
| `Ctrl+Home` / `Ctrl+End` | Transcript top / follow new output |
| `Ctrl+C` | Clear the prompt |
| `/exit`, `/quit` | Exit opsh |
| `y` / `n` | Approve / deny a pending request |
| `a` | Allow a routine change for the rest of the task, when the approval offers it |
| `c` | Copy the open `/btw` answer or report dialog |
| `e` | Edit a proposed plan, or a text field in a menu |
| `Ctrl+S` | Approve an inline-edited plan |
| `Esc` | Cancel a modal/menu, clear a selection, leave the sidebar, or press twice to cancel a running task |

Single-letter shortcuts work only without `Ctrl` or `Alt`, so `Ctrl+Y` never approves a request.

Use `Ctrl+J` to insert a newline. `Shift+Enter` only works when the terminal reports a distinct modified Enter sequence (for example Kitty, WezTerm, foot, or Ghostty via the Kitty keyboard protocol). If the terminal sends the same byte for Enter and Shift+Enter, Shift+Enter behaves like Enter; use Ctrl+J instead. `Alt+Enter` works in terminals that send `ESC` + Enter.

A multiline prompt shows at most eight visual lines (fewer on short terminals). Long lines wrap at word boundaries. It scrolls to keep the cursor line visible. While the prompt has more than one visual line, a small `↑/↓ move` hint appears on the right; it is omitted for a single-line prompt. Use `↑`/`↓` to move between visual lines. Pressing `↑` on the first visual row recalls older prompt history; pressing `↓` on the last visual row moves to newer history and restores the draft. Recalled prompts restore their `@file` and `@folder/` mention styling.

Prompt recall history is shared across every tab and session and is saved across restarts in `~/.local/share/opsh/prompt-history.jsonl` with mode `0600`. It keeps the last 100 submitted prompts, skips an identical consecutive entry, and does not store slash commands. `/new`, `/clear`, and deleting a session do not clear it.

Approval prompts show the exact target host list, the command or file detail, the capabilities and policy rule, the reason a command needs approval, and a high-visibility risk badge (`read-only`, `modifying`, or `destructive`). The dialog also names the session that is asking; a question or approval from a background tab does not change the active session, its tab blinks while the dialog waits (a waiting session shows a still `●` instead of the spinner), and the dialog appears only while that session is active. The badge sits in the dialog header so it stays visible while long details scroll. File writes and edits are presented as `modifying`, or `destructive` for critical paths such as `/etc`, `/boot`, executables, and SSH trust files. `write_file` and `edit_file` always show a diff and require approval. For very large or very different files, the inline diff is replaced with a bounded current/new preview and an explicit warning, so the approval cannot freeze the TUI. Once applied, the same bounded unified diff is kept in the transcript's write/edit host block, so the change remains visible after approval and when the session is resumed.

Destructive commands and critical writes use the same explicit `y`/`n` approval dialog as other actions, with a destructive danger badge and the policy rule that made the action critical. `y` approves and `n` or `Esc` denies. A routine change, such as restarting a named service, also offers `a`, which stops asking for the changes listed in the dialog, on the same hosts, until the task ends. A plan that lists commands shows which ones run once per host without asking again after you approve it, and which still ask; editing the plan makes every change ask. Sensitive reads (`/etc/shadow`, `~/.ssh/id_*`, `.env`, process secrets) use a normal approval dialog; the detail names the file and says that its contents are sent to the model and may be retained in task history.

Approval dialogs, command pickers, and the command palette are centered panels inside the transcript pane. They grow with their content up to the available width and height, then scroll, so short prompts stay compact and long plans remain readable. Command pickers, the command palette, and the theme picker float over the transcript, which stays visible behind them, and the prompt stays visible too. Approval dialogs take over the pane and hide the prompt. Long lines wrap, and long details or plans scroll with `↑`/`↓`, `PgUp`/`PgDn`, `Home`/`End`, or the mouse wheel. Dialogs show action buttons, not page hints or line counters.

Every dialog uses the same minimal footer: secondary actions on the left and primary actions on the right, each with its keyboard key. Header `esc`, action buttons, rows, tabs, form fields, and inline choices are clickable; clicking outside a dialog cancels it while keeping text selection intact. Pressing `Esc` or the header `esc` cancels, and a primary action is also reachable with the key shown beside it. Scrolling is silent but remains available from the keyboard and mouse.

Question prompts with options show a selectable list. Use `↑`/`↓` to move, `Enter` to choose, or select **Type your own answer** to type a custom response. In custom mode, `Enter` submits and `Esc` returns to the list.

Long option labels wrap to as many lines as they need, and the chooser scrolls to keep the highlighted answer visible. Use `↑`/`↓` to move; `PgUp`/`PgDn` page a tall chooser, or `Ctrl+PgUp`/`Ctrl+PgDn` to page the question when the chooser takes the page keys. The mouse wheel and scrollbar also scroll the chooser. Choose **Type your own answer** for a custom response. Menus and pickers keep one row per item and shorten long labels.

## Slash commands

Typing `@` at the start of the prompt or after whitespace shows an inline suggestion list above the prompt, like slash commands. It searches the whole launch tree recursively, so `@main` can surface `src/main.ts` and `@src/` narrows to paths under `src/`. Matching is fuzzy and includes both files and folders; rows show the full relative path (for example `src/folder1/folder2/`), and hidden files and folders are skipped. Choosing an entry inserts `@path` and leaves one trailing space behind. Selected mentions are highlighted in the prompt: removing the trailing space reopens the list for that mention, while deleting any character inside a selected mention removes the whole mention. Sent prompts keep compact `file`/`dir` chips below the message for every referenced workspace path; the chips are saved with the turn and restored when the session is reopened. The list stays inside the launch directory, ignores hidden entries and `.git`, `node_modules`, `.opsh`, `dist`, and `build`, and does not read file contents itself; the model uses `glob`, `grep`, or `read_file` with scope `local` after seeing the reference.

The local workspace is the directory where `opsh` was launched. There is no separate workspace selection: the launch directory is the only local scope, and `@` suggestions can list its subfolders without changing that scope. When the session is idle, the info bar below the prompt shows the workspace path instead of `Ready`; while a task runs it shows the spinner and cancel hint. The full path also appears in `/status`.

Typing `/` at the start of the prompt shows matching commands. The menu renders on a slightly lighter panel background, separated from the input row by a blank line, and the selected row uses a brighter background. The prompt displays a window of up to eight matches; use `↑`/`↓` to move through the full list, and the `N/M` counter shows your position. The menu overlays the bottom rows of the transcript: opening or resizing it does not scroll or reflow the transcript. A completed command stays in the list as the first row, so `Enter` still runs the command you typed while longer prefix matches remain selectable. `Tab` completes the selected command into the prompt. `Enter` runs the highlighted command immediately, even when the prompt still holds a partial command name. The suggestion list is mouse-aware: hovering moves the highlight, the wheel scrolls the viewport without moving the highlight, and clicking a row runs that command.

Built-in commands never take inline arguments. A built-in command either performs an immediate action, prints a report, or opens a picker. Custom slash commands from [Context and skills](CONTEXT.md#custom-commands) are prompt templates and do take arguments, such as `/nginx-review nginx`.

- **Pickers**: `/target`, `/run`, `/runbooks`, `/models`, `/themes`, `/effort`, `/policy`, `/hosts`, `/mcp`, `/packages`, `/sessions`, and `/tree`.
- **Input prompts**: `/label` labels the active turn; submitting an empty value clears it.
- **Reports**: `/status`, `/audit`, and `/context`.
- **Immediate actions**: `/sidebar`, `/stop`, `/new`, `/fork`, `/clear`, `/help`, `/quit`, and `/exit`.

Every menu — pickers, the command palette, themes, right-click menus, and `/hosts` steps — is the same component with the same keys:

- A menu shows a title and its options, and is as wide as its content. Descriptions appear only where a label is not enough (`/policy`, `/runbooks`, and the command palette), and a second line appears only for a warning, such as a locked policy.
- The cursor is `›`. The current value is marked with `●` to the left of its label; multi-select menus show `[x]` in the same place. Hosts show the same status glyph as the sidebar.
- `↑`/`↓` move one row and wrap; `PgUp`/`PgDn` move several and stop at the ends; the mouse wheel scrolls without moving the cursor. `Enter` or a click chooses. `Esc` or the header `esc` steps back to the parent menu, then closes. The footer lists only contextual actions, such as `toggle Space`, `edit Tab`, or `rename Ctrl+R`; those actions are clickable too.
- Nested steps name where they started: `Models › Anthropic`, `Groups › prod`. Stepping back keeps the cursor on the row you came from.
- Long lists scroll between `↑ N more` and `↓ N more`; a window that starts inside a section repeats the section name. Search fields are always active in the model and provider menus and highlight matches.
- In a multi-select menu, `Space` toggles the row under the cursor and `all` is exclusive. In `/target`, `Tab` switches between the list and the expression field.

Centered menus dim the header, sidebar, transcript, and prompt; right-click menus open at the pointer without dimming. Clicking outside closes either one. If an approval arrives while a menu is open, the approval takes the keyboard and the menu returns afterwards.

Dialog footers keep their decision keys. Labels have one meaning each: `Esc back` returns to the previous step, `Esc cancel` abandons an edit or pending input, and `Enter` reads `select`, `submit`, or `save`.

The `/target` picker lists `all`, hosts, tags, and groups. Select any combination and press `Enter`, or press `Tab` (or `e`) to type a full target expression such as `tag:web AND NOT tag:staging`. Submitting a non-empty expression overrides the checkboxes.

The `/run` picker has a single command field. Enter the command exactly as you would type it in a shell. The `--sudo` and `--timeout <seconds>` options are supported at the start of the field. `/run` still goes through target containment, risk classification, approvals, sudo prompting, timeouts, redaction, and auditing.

The `/hosts` picker is a persistent workspace. On wide terminals, its left side is a compact preview of the main sidebar with group headings, status glyphs, and target markers; the right side changes between the grouped actions, host/group pickers, the host form, group prompt, and delete confirmations. The workspace header names the current step (`Hosts › Edit host`, `Hosts › Connect hosts`, `Hosts › Move web-01`). The preview stays visible through every step, and the form or confirmation returns to the grouped actions when it closes. Embedded forms use the workspace frame itself: its title, actions, and footer change with the form. On short terminals the workspace uses the full body height, covering the prompt, so the form and preview remain usable at `80x24`. `Esc` steps back to the `/hosts` actions; from the actions view it closes the workspace.

`/themes` opens the **Themes** picker. Use `↑`/`↓` or hover with the mouse to preview a palette live across the whole TUI; each row shows five hue swatches after its name, and the preview is temporary. Press `Enter` or click a row to apply the theme, or `Esc` to cancel and restore the previous one. The applied theme is saved in `state.json` and restored on the next start. Built-in themes are `opsh` (warm dark default), `midnight`, `nord`, `gruvbox`, `light`, and `minimal` (an ANSI-friendly low-color option). A `system` theme follows the terminal's reported palette.

Themes are v2 documents with hue scales (`accent`, `interactive`, `neutral`, plus categorical hues), semantic groups (`text`, `background`, `border`, `scrollbar`, `diff`, `syntax`, `markdown`), stateful action colors, and dialog surfaces. Every panel, dialog, transcript block, native control, and Markdown style reads the same resolved model, so switching themes updates mounted views without a restart. Custom themes are loaded from `~/.config/opsh/themes/*.json` and `<project>/.opsh/themes/*.json`; the project directory overrides a global theme with the same filename. Invalid files are skipped with a warning instead of blocking startup.

`/status`, `/context`, and `/audit` open floating, scrollable report dialogs instead of adding transcript blocks. The idle info bar shows the launch workspace path; `/status` includes the full path.

File and command tools share one catalog and take a `scope`. With scope `local`, `list_files`, `glob`, `grep`, `read_file`, `write_file`, `edit_file`, `delete_file`, `move_file`, `mkdir`, and `run_command` operate on the launch workspace. Local reads are read-only; writes and edits show a diff and ask; deletes are destructive, ask, and move the entry to `.opsh/trash`; move and mkdir ask. Local `run_command` asks unless it is a proven read that stays inside the workspace, because it runs with your user privileges and is not contained by the workspace. With scope `remote`, the same tools take hosts from the target set and use the normal target containment and risk approvals. `upload_file` and `download_file` are explicit approvals that show path, size, and SHA-256, and transfers are UTF-8 text up to 1 MiB. A download returns only that metadata, so its contents reach the model only through `read_file` scope `local`. Writes require an existing parent directory (or create it with `mkdir` first). `/status` groups the active policy, model, effort, target, host count, context usage, and token spend; it shows `window unknown` when the model has no configured or discovered context window. `/audit` shows time, host, risk, approval source, exit status, duration, and command; `opsh audit verify` checks the hash chain outside the TUI. If an audit line is not valid JSON, `/audit` shows the raw lines in the dialog. Use `c` or the clickable `copy` action to copy a report; `Esc`, `Enter`, or the header `esc` closes it. `PgUp`/`PgDn`, the arrow keys, and the mouse wheel scroll it without a line counter. `/hosts` shows host status directly, so it needs no separate list action. Immediate actions mostly change state without a result block; `/new` adds a one-line confirmation. Their effect appears in the status line, sidebar, or screen.

`/btw <question>` asks a side question about the session so far. It uses the current model and the session context, but the question and answer are not added to the conversation, task history, or audit log, so later prompts are unaffected. With no inline question, `/btw` opens a question field. The `/btw` panel opens immediately and floats over the transcript like a picker, with the prompt still visible and dimmed; it shows `Waiting for the model…` and streams the answer as it arrives, formatted as Markdown. The prompt footer also shows `/btw` while it runs. Use `c` or the clickable `copy` action to copy the answer; `Esc`, `Enter`, or the header `esc` closes it. `PgUp`/`PgDn`, the arrow keys, and the mouse wheel scroll a long answer.

| Command | Purpose |
| --- | --- |
| `/target` | Choose the target hosts, tags, groups, or a custom expression |
| `/run` | Enter a command to run directly without the LLM |
| `/btw` | Ask a side question about the session; the answer is not added to the conversation |
| `/runbooks` | Run a saved procedure with variables and a preview |
| `/models` | Choose the active model from your configured entries or connected providers, remove a configured entry, or connect/disconnect a provider preset; model and provider lists are searchable |
| `/themes` | Preview and apply a color theme |
| `/effort` | Choose reasoning effort: `default`, `low`, `medium`, `high` (saved per model) |
| `/policy` | Switch between `plan` and `build` for the next prompt (`Shift+Tab`) |
| `/status` | Show mode, model, effort, target, hosts, usage, and context size in a floating dialog |
| `/upgrade` | Check for a newer release and install it after confirmation; restart opsh afterwards |
| `/sidebar` | Toggle the hosts sidebar |
| `/hosts` | Manage hosts and groups with a live status preview |
| `/mcp` | Show configured MCP servers, connection state, and discovered tools |
| `/packages` | Show loaded opsh packages, versions, scope, and sources |
| `/audit` | Show recent audit entries in a floating dialog |
| `/stop` | Cancel the running task, in-flight commands, and queued prompts |
| `/context` | Show the retained agent context and loaded [context sources](CONTEXT.md) in a floating dialog |
| `/reload` | Re-read `AGENTS.md`, skill files, custom command templates, packages, themes, and MCP configuration, reconnect MCP servers, and report what is available |
| `/sessions` | Resume, rename, or delete a saved session with `Ctrl+R` or `Ctrl+D` (press `Ctrl+D` twice to delete) |
| `/new` | Start a new session, keeping the current one saved; on a blank new session, replace it with a fresh one |
| `/tree` | Switch this tab to another turn; the active path is listed first, sibling branches after |
| `/label` | Set or clear a short label on the active turn; labels appear in `/tree` and fork titles |
| `/fork` | Copy the active branch into a new session and tab |
| `/clear` | Clear the current session and remove its saved file |
| `/help` | Open the command palette and keys reference |
| `/quit`, `/exit` | Exit opsh |

`Ctrl+P` and `/help` open the same overlay. It has two views: **Commands** lets you pick a slash command, and **Keys** is the in-app shortcut reference. Click a view name or use `Tab`, `←`, or `→` to switch views, `↑`/`↓` to move or scroll, `Enter` to run the selected command, and `Esc` to close. Selecting `/help` in the Commands view jumps to the Keys view.

`/upgrade` opens one compact floating dialog and keeps it through the whole flow. It starts with `Checking for updates…`; the same dialog then shows an up-to-date message, the current and new versions with `y install` or `n`/`Esc` cancel, a check or install error, or the installed result. While the standalone binary downloads, the dialog shows a progress bar with percent and bytes, then the checksum, extraction, replacement, and smoke-test stages. The launch check can still be disabled with `ui.checkForUpdates: false`; `/upgrade` always checks when invoked. The install uses the same verified download, atomic replacement, and `--version` smoke test as `opsh upgrade`; npm-managed copies update through npm. opsh keeps running the old build after a successful install, so the header shows `restart` until the TUI is restarted. When a background daemon still runs the old release, the installed result says so and names `opsh daemon restart --wait`; the TUI never restarts it.

## Context

Within a task, the agent sends the message/tool loop to the model on each iteration. Before a request, the history is kept inside the model's context window: when `contextWindow` is known opsh summarizes older turns into a checkpoint and keeps the newest turn verbatim; otherwise it uses `app.maxContextChars` and shortens or omits older output. A provider context-overflow rejection triggers up to two aggressive compactions and retries. Each tool result is also capped at `app.maxToolResultChars` across all hosts. Task history retains the redacted output up to `app.maxCaptureBytes` per stream; the transcript keeps a bounded preview with a truncation marker. Across tasks, opsh keeps structured turns: the prompt, plan, bounded per-host tool and command outcomes, and the final summary, plus the redacted model-facing exchange when available. Recent turns are kept raw; older turns are condensed into a rolling summary. Requests are assembled within an approximate 12k-token budget. A session stores up to 100 turns and the active leaf; the model sees only the selected branch. `/tree` switches leaves, `/label` names the active turn, `/fork` copies the active branch into a new session. A label is one line of at most 60 characters and is shown as `⑂ label` in the prompt status line while that turn is active. Forking never executes anything and never inherits a task's plan approval: the new session starts a fresh approval scope. The context and session metadata are saved under `~/.local/share/opsh/sessions/`; `/sessions` or `opsh --continue` resumes one.

- `/context` shows the summary and recent turns that will be sent with the next task, plus the approximate token size.
- `/clear` clears the current transcript, context, and saved session. Use `/new` to keep the current session and start a fresh one; `/new` replaces a blank new session with a fresh one.
- `/sessions` lists saved sessions only, including closed tabs; use `/new` or the tab strip's `+` for a new one. Selecting a closed tab reopens it; if the current tab is an untouched blank session, resuming replaces it instead of leaving both tabs open. The current session is marked with `●`. Each session keeps its own target selection and approval mode; resuming replays the retained turns and restores them. Highlight a session and press `Ctrl+R` to rename it, or press `Ctrl+D` twice within two seconds to delete it. The first press turns the row red; the second removes it, and the picker stays open so you can rename or delete several before pressing `Esc`. Deleting the current session switches to the next tab, or starts a fresh one when it was the last session.
- `/status` shows the current context size.

## Mode

`/policy` switches the session between `plan` and `build`:

| Mode | Read-only commands | Modifying / destructive | Sensitive read | `write_file` / `edit_file` | Critical write |
| --- | --- | --- | --- | --- | --- |
| `plan` | auto | block | ask | block | block |
| `build` (default) | auto | ask | ask | ask | ask + danger |

A read-only command that contacts a host outside the inventory or `safety.egressAllowlist` is classified as `modifying`: `plan` blocks it and `build` asks. Loopback is always allowed. This covers network clients such as `curl -I`, `dig`, `ping`, and database clients; see [Configuration](CONFIGURATION.md#safety).

opsh uses a restrained default dark palette with a warm accent for interactive chrome. Themes expose hue scales (`accent`, `interactive`, `neutral`, categorical, and status hues), semantic groups (`text`, `background`, `border`, `scrollbar`, `diff`, `syntax`, `markdown`), and stateful action colors (`$hovered`, `$focused`, `$pressed`, `$selected`, `$disabled`); components never contain raw colors. Mode is a separate categorical axis: the `plan` and `build` hue scales are defined by every theme so neither reuses the accent or the warning color. The prompt's top and bottom rules and its `❯` symbol use the mode color while the prompt has focus, so the input area itself shows which mode will run the next prompt; the sidebar divider uses `background.action.primary.focused` while focused and `border.base` otherwise. The status line and each transcript prompt use the mode color too. The target label is neutral context, not a state color, so it does not compete with the mode.

The header is flat with a single rule underneath, and the hosts sidebar is unframed apart from its vertical divider. The prompt uses matching top and bottom rules instead of a full box. Every overlay uses the same `OverlayFrame`: one neutral single-line border, a title row, an optional warning line, a scrollable body, and an optional action footer. Titles truncate before the risk badge, tabs, or header `esc`, and every overlay computes its body height from the same row budget. Risk and feedback colors stay in badges, status text, and action buttons; the border itself stays neutral so every dialog reads as the same surface. Every text field (command-menu inputs, host and group forms, answers, and secret prompts) uses the same row: a `›` focus marker, an aligned `Label:` column that turns accent when focused, and the value on the form-field surface. Inline choices under a field, such as SSH auth methods, platforms, shells, and discovered keys, bracket the current value. Approval dialogs, command pickers, the command palette, and the host form are centered, content-sized panels; the pickers and palette float over the transcript; nested data panels such as summaries, audit output, and approval details use `background.raised.high`. Long approval details scroll once the dialog reaches the available height.

`plan` is a hard ceiling: the agent is told not to modify anything, `write_file`, `edit_file`, and `propose_plan` are not offered, and the engine rejects writes and every modifying or destructive command even if the model asks. Read-only diagnostics still run. Plan mode never asks you to approve a plan: since nothing can execute, the plan is written as the assistant's normal reply for review only. Use build to execute it; the plan is kept in agent context, so after switching to `build` with `/policy` you can say “execute the plan.” Each transcript prompt records the mode it was sent in: the label and its rail use the mode color, and the label reads `Plan` or `Build`. Prompts without a recorded mode, such as older transcripts and slash-command output, keep the `You` label. Mode changes are saved with the session; `/new` keeps the current mode, and a fresh launch starts from the configured profile. The prompt status line shows the mode the next prompt will use. `build` still asks for `write_file`, `edit_file`, sudo passwords, SSH secrets, and plan approval.

The mode can be changed while a task is running with `/policy` or `Shift+Tab`. The running task keeps the mode it started with; the prompt status line shows the mode that will be used for the next prompt. Prompts submitted during a task are queued in that tab: they appear in grey with a `Queued` label, keep the mode that was selected when they were sent, and start in order when the tab's running task ends. Double `Esc` or `/stop` cancels the active tab's running task and clears its queue; any answer already streamed stays in the transcript, followed by a cancellation notice.

A configuration with `approval.profile: plan` is a lock: `/policy` cannot leave it. Edit the configuration and restart to change it.

## Targets

Bare names match host names. The `/target` picker covers hosts, tags, groups, and `all`. For a boolean expression, open `/target`, press `Tab` (or `e`) to focus the expression field, and type it:

```text
web-01
web-01,web-02,db-01
tag:web
tag:web AND NOT tag:staging
group:eu-west
(tag:web OR tag:db) AND group:prod
all
```

Expression syntax supports bare names, comma lists, `tag:`, `group:`, `name:`/`host:`, globs, parentheses, `AND`, `OR`, and `NOT`.

The target set is fixed for the task and enforced for every tool call. Disconnected hosts appear as `skipped`, never silently replaced.

When the target set is empty, a prompt runs as a local-only task: the unified tools stay available for scope `local` (`list_files`, `glob`, `grep`, `read_file`, `write_file`, `edit_file`, `delete_file`, `move_file`, `mkdir`, and `run_command`), while a remote-scope call has no target set and target containment rejects it. Transfers are not offered. The assistant is told to ask for `/target` if the work needs a server. `/run`, runbooks, and `opsh exec` still require a target.

When the selected set contains every configured host, the prompt status shows `all hosts N/N`, even if the expression was an explicit list or tag. The original expression is still kept internally, so hosts added later are not included automatically; use `/status` to see the exact expression.

## Direct commands

Use `/run` when you already know the command and do not need the model. It opens a command field; type the command there:

```text
df -P -h
--timeout 15 systemctl status nginx
--sudo tail -n 100 /var/log/syslog
```

Options go at the start of the field, before the command:

- `--sudo` — run through sudo; prompts for the password only when the host needs one (memory only).
- `--timeout <seconds>` — override the command timeout.

A `/run` command is shown as a prompt block containing the command and its per-host results, instead of a separate user message followed by a tool block. Its label is the mode it ran in (`Plan` or `Build`).

`/run` skips the LLM, but not the safety gate. Target containment, risk classification, approvals, sudo prompting, timeout/kill, redaction, audit, and task history still apply.

## Runbooks

`/runbooks` lists the names of YAML procedures from `~/.config/opsh/runbooks/` and `.opsh/runbooks/`. Press `Ctrl+D` twice within two seconds on a runbook to delete its effective file (the project copy when it overrides a user copy, otherwise the user copy); the picker stays open so several runbooks can be removed in a row. Choosing one opens a **Variables** field when the runbook declares non-secret variables; leave it empty to use defaults, or enter `name=value` pairs with quotes around values that contain spaces. Secret variables are not entered in that field: `source: prompt` opens a hidden **Secret** dialog, `source: env` reads the invoking process environment, and `source: command` asks for confirmation before running its local argv command. The operator then sees a **Run runbook?** preview with the description, every resolved command, risk level, host set, and each secret's source without its value.

Steps execute sequentially on the current target set. Each step appears as a normal tool block, and a modifying or destructive command still asks for approval unless you allowed the same change for the task. A step's `hosts` expression can narrow the current target but never expand it. `when` runs a step only on hosts matching the previous step's result, and `on_failure` decides whether the run stops or continues after a failed step. `plan` mode refuses a runbook containing any change before the first step runs.

A runbook with a [`rollout`](RUNBOOKS.md#rolling-runs) runs in batches of hosts. Its preview lists the batches, and approving it covers the ordinary changes on every listed host; the dialog names the steps that still ask. After the first batch, **Continue rollout?** shows its result and asks once before the other hosts are touched.

To save a session turn as a runbook, right-click its prompt and choose **Save as runbook**. Only successful remote `run_command` actions become steps; host subsets, `sudo`, and `timeout` are preserved, while local, unsupported, or failed actions are listed as skipped. Choose user or project runbooks, id and name, then review the generated YAML in the **Save runbook?** dialog; press `e` to edit the YAML before approving. Overwrites require explicit approval, and redacted or placeholder values are flagged.

The full schema, variable rules, CLI commands, and safety model are in [Runbooks](RUNBOOKS.md).

## Output blocks

Each tool call renders as one block, with a section per host result:

- The collapsed tool line shows the friendly tool label, the command or path once, and a host suffix. A left rail reflects the overall outcome: green when all hosts succeed, amber while something is running, red on failure, and dim when every host was skipped.
- Each host section shows the host, status (`exit 0`, exit code, running, timed out, skipped, or blocked), duration, and hidden-line count when collapsed.
- stdout and, when both are present, a `stderr` label make the streams easy to distinguish. Failed hosts also show the error text when one is available.
- Long stdout/stderr is clipped in the TUI; the full redacted output is stored in the task history file.
- `Ctrl+O` collapses or expands the newest agent turn without changing the transcript scroll position.
- The transcript is line-scrollable, including within one long command output. A host result that arrives without a tool call still renders as a standalone block.

The hosts sidebar shows group headings, connection-status glyphs, a `›` cursor on the focused row, and a `▌` target mark immediately before targeted host names. The markers use separate columns, so both can show at once without one hiding the other or drifting away from the name. The list windows around the cursor, so the selected host stays visible; an overflow counter shows how many hosts are hidden above and below (`… ↑8 · ↓1`), and decorative gaps between groups are dropped before hosts are hidden. Targeted hosts always show the `▌` marker in the target accent color; host names brighten only when the set is a subset of all hosts. Its footer keeps the same four hint rows at every width, aligned with the prompt's top rule: connect, host actions, target, and group actions. The rule above the footer carries the `tab focus` hint. Editing a host updates it in place, so the row keeps its position and the selection stays on the same host.
