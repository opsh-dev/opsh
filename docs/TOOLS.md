# Tools and scope

opsh has one tool catalog for how it acts on files and runs commands. Each
file or command operation takes an explicit `scope`:

| Scope | Meaning |
| --- | --- |
| `local` | The launch directory, treated as a workspace. Paths are relative to it. |
| `remote` | Hosts from the current target set, reached over SSH. Paths are on the remote host. |

This is the same model for both environments: a `read_file` is a `read_file`
whether it runs on your machine or a server. The engine routes it to the
workspace or to the target hosts, and applies the matching containment,
approval, and audit rules.

## Operations

| Tool | `scope: "local"` | `scope: "remote"` |
| --- | --- | --- |
| `list_files` | Lists a workspace directory. | Lists a directory over SFTP on each target host. |
| `glob` | Finds workspace paths matching a glob such as `**/*.ts`. | Uses `find` on resolved Linux targets and SFTP elsewhere. |
| `grep` | Searches workspace file contents by regex or literal text; sensitive files are skipped. | Uses native `grep` on resolved Linux targets and SFTP elsewhere; sensitive files are skipped. |
| `read_file` | Reads a workspace-relative file; `line_offset`/`line_limit` select numbered lines, or `offset`/`max_bytes` select bytes. Sensitive paths ask first. | Reads an absolute path on each target host; line or byte ranges apply per host. Sensitive paths ask first. |
| `write_file` | Atomic write inside the workspace, with a diff and approval. | Atomic write on each target host, with a diff and approval. |
| `edit_file` | Replaces one exact text block in a workspace file; `replace_all` replaces every occurrence. | Replaces one exact text block on each target host; `replace_all` replaces every occurrence. |
| `multi_edit` | Applies several ordered edits to one workspace file in one approval and one diff. | Applies several ordered edits to one target file in one approval and one diff. |
| `delete_file` | Moves the entry to `.opsh/trash` after a destructive approval. | Deletes permanently over SFTP on each target host after a destructive approval; directories need `recursive`. |
| `move_file` | Renames inside the workspace; an existing destination is refused. | Renames over SFTP on each target host; an existing destination is refused. |
| `mkdir` | Creates a directory, including parents, in the workspace. | Creates a directory, including parents, over SFTP on each target host. |
| `run_command` | Runs a shell command in the workspace with your local user privileges. Asks, except for reads proven to stay in the workspace; not sandboxed. | Runs a shell command on each target host with risk classification and approvals. |

Two transfer tools remain deliberately cross-scope:

- `upload_file` copies a workspace file or directory to remote hosts.
- `download_file` copies a file or directory from one remote host into the
  workspace. The model gets its path, size, and hash, not its content.

Both copy files of any type, byte for byte, up to 1 GiB. Content is streamed, so a large file does not need
memory, and a transfer has no total time limit: it stops when nothing moves for
`app.commandTimeoutMs`, or when you cancel.

- While a transfer runs, the TUI shows its progress. Headless text output prints a
  line at most every 10%, and JSON output has `host-progress` events.
- An upload is written beside the target and replaces it only when it is
  complete and matches the approved SHA-256. A replaced file keeps its mode and
  owner; a new one gets mode `0644`. The dialog shows a text up to 20 kB.
- No content is read from the host before you approve a download, so its dialog
  shows the size but not the hash. If the file changed meanwhile, for example a
  growing log, the approved size is copied and the result says so.
- A replaced file is kept as `<name>.opsh.bak` on both sides. A cancelled or
  failed transfer leaves the target unchanged and removes the partial file; if
  the connection is lost, a `<name>.opsh.*.tmp` file can remain on the host.
- With `sudo: true`, the remote file is read or replaced as root, on Linux,
  macOS, and FreeBSD targets. The path must be absolute and must not be a
  symbolic link. A new file downloaded this way is readable only by you.

For a directory:

- Its contents are merged into the destination, which is created if missing.
  Other files there stay. Links, special files, `.opsh.bak` backups, and names
  with a backslash or control character are skipped and counted.
- You approve it once. The dialog lists every file, which ones exist already and
  will be replaced, and which look sensitive. The limits are 5,000 entries and
  1 GiB in total; use an archive for more.
- Each file is replaced on its own, not the directory as a whole. The transfer
  stops at the first failure and says how many files were copied. Those stay.
- A file that appeared or disappeared since the dialog stops the transfer.
- New files are executable if the source is.

Results for one file show the first 32 characters of the SHA-256, to compare with
`sha256sum`. The full 64 characters would be masked by redaction like a key. Use
`read_file` with scope `local` to inspect a downloaded text file.

### Output and background jobs

A large or truncated command result includes an `output_id`. `read_output`
reads more of that redacted output by byte offset, for stdout or stderr. This
covers the output retained by `app.maxCaptureBytes`; it is not an unbounded
stream. Local commands and remote commands both produce output ids. Retained
output lives under `~/.local/share/opsh/outputs/` with mode `0600`; the daemon
prunes sets older than 7 days or beyond 200 retained sets.

`run_command` accepts `background: true` for remote commands. The call returns
a run id immediately; the command keeps running while the task continues. Use
`list_jobs` to find active runs (or `all: true` for finished ones), `job_wait`
to block until a job finishes (with an optional timeout in seconds), `job_output`
to read retained output, and `job_stop` to cancel a job started by the current
task. Local background commands are not supported; run a foreground local
command or start the process outside opsh. Jobs started by another task are
operator-controlled through `opsh runs`.

`update_todo` maintains a small task-local step list. The model sends the full
list on each update; the task record keeps the latest one. It is progress
reporting, not an approval or a target mutation.

`use_skill` loads an advertised [skill](CONTEXT.md#skills) body, or one
supporting file inside that skill directory, by id. It is read-only and
available in plan and build mode; its instructions never grant approvals or
change targets.

Three tools act on the conversation rather than a host. `ask_user` asks the
operator a question when a decision or missing information blocks safe
execution; headless runs answer with the first offered option, or say that no
one is available. `propose_plan` (build mode only) submits a numbered plan for
approval and can list the [exact commands it covers](../SECURITY.md#approving-the-commands-of-a-plan).
`summarize` ends the task with a report; a plain final assistant message also
ends it.

`webfetch` fetches an HTTP or HTTPS URL and reduces HTML to text. It is build
mode only. The destination follows `safety.egress`: inventory and loopback are
allowed, the egress allowlist can add hosts, and any other destination asks for
approval. Redirects are checked against the same policy before they are
followed. Responses are limited to 1 MiB and 120 seconds; URLs with embedded
credentials are refused. Every fetch is audited with the URL and approval
source.

## MCP tools

Configured [MCP](MCP.md) servers expose their tools as `mcp__<server>__<tool>`. They appear in the tool catalog only after the server connects, never receive the SSH target set, and run through the same `ToolExecutor`, approval manager, redaction, result-size limits, and audit path as the built-in tools. A tool listed in that server's `readOnlyTools` is a read-only action; every other MCP tool is `modifying`, asks in `build`, and is hidden and blocked in `plan`. See [MCP](MCP.md) for configuration, trust, and result behavior.

## Scope rules

- `scope: "local"` never takes `hosts`.
- `scope: "remote"` requires a non-empty `hosts` array from the current target
  set.
- If `scope` is omitted, a call with `hosts` is treated as remote for
  compatibility. In a local-only task with an active workspace, an omitted
  scope is treated as local. A call with neither scope nor hosts in a mixed task
  is rejected and must say `scope: "local"` or `scope: "remote"`.
- A target host outside the current target set is rejected before any I/O.
- A local path that uses `..`, a symlink, or a path outside the launch directory
  is rejected. The workspace root is fixed at launch.
- `glob` accepts a workspace-relative pattern (`src/**/*`) or a root plus a
  root-relative pattern (`**/*` with `path: "src"`). When the pattern repeats
  the search path, opsh normalizes it before matching.

Examples:

```json
{ "tool": "read_file", "scope": "local", "path": "src/main.ts" }
```

`read_file` returns numbered lines with `line_offset` and `line_limit`, or at
most `max_bytes` starting at `offset` when using the byte form. A file larger
than the requested range is truncated, not rejected; the result says so. Read
later sections with the next line or offset. Ranges are capped to leave room for
`app.maxToolResultChars`, so prefer ranges that fit that budget.

Prefer `glob` to find files and `grep` to find code before reading whole files.
Both search tools are read-only and remain available in plan mode. Local
`run_command` stays blocked in plan mode.

```json
{
  "tool": "read_file",
  "scope": "remote",
  "hosts": ["web-01"],
  "path": "/etc/nginx/nginx.conf"
}
```

```json
{ "tool": "glob", "scope": "local", "pattern": "src/**/*.ts" }
```

```json
{ "tool": "grep", "scope": "local", "pattern": "runTask", "include": "*.ts" }
```

```json
{
  "tool": "run_command",
  "scope": "local",
  "command": "cargo test"
}
```

```json
{
  "tool": "run_command",
  "scope": "remote",
  "hosts": ["web-01", "web-02"],
  "command": "systemctl status nginx",
  "timeout": 20
}
```

## Local workspace behavior

The launch directory is the only local root. Typed local file operations
canonicalize paths through `realpath`, reject symlinks and traversal, and keep
writes atomic. The capability names are the same in both scopes; scope and risk
decide the outcome:

| Capability | Build mode | Plan mode |
| --- | --- | --- |
| `read` | allow | allow |
| `fs.read.sensitive` | ask | ask |
| `write` | ask | deny |
| `delete` | ask, destructive | deny |
| `exec` scope `local`, contained read | allow | deny |
| `exec` scope `local`, anything else | ask | deny |
| `exec` scope `remote`, read-only | allow | allow |
| `exec` scope `remote`, modifying or destructive | ask | deny |
| `fs.write.critical` | ask + danger | deny |
| `local.transfer.up` / `down` | ask | deny |

`delete_file` with scope `local` does not unlink immediately. It moves the
entry into `.opsh/trash` inside the workspace, so a mistaken deletion is
recoverable. Directories need `recursive: true`; deleting the workspace root or
the trash directory is refused.

`run_command` with scope `local` is the exception to workspace containment. It
runs in the workspace directory but with the operator's full local user
privileges: it can read and write outside the workspace, use the network, and
start processes. It also inherits the operator's environment, including any
secrets in environment variables. In build mode a local command asks
unless it is a proven read of ordinary workspace files (see
[Contained local reads](../SECURITY.md#contained-local-reads)); plan mode blocks
every local command. Local
`sudo` is not supported; use a remote host or run the command yourself.

The model does not get a local shell by accident: the tool is `run_command`
with `scope: "local"`, described as non-sandboxed, and the approval dialog shows
the command and directory. Local commands are recorded in the audit log but are
not added to the remote run journal (`opsh runs`).

## Remote behavior

Remote operations keep the existing safety model:

- `hosts` must be in the target set resolved by `/target` or the sidebar.
- `run_command` is classified by the target profile's command classifier.
  Unknown commands are `modifying`; destructive commands ask with a danger
  badge. `delete_file` is always destructive; `move_file` and `mkdir` are
  modifying unless a path is critical.
- The target's `platform` and `shell` select the classifier, the execution
  wrapper, the file tools, and the privilege model. `platform: auto` is
  detected after connect; while it is unresolved, every remote tool stays
  blocked rather than assuming Linux. See
  [Hosts and targets](HOSTS.md#target-platforms).
- `read_file` and remote `list_files` are read-only; sensitive paths still ask.
  Windows paths use drive-letter-aware sensitivity rules.
- `write_file` and `edit_file` show a diff, and ask once for all hosts in the call. POSIX targets preserve mode and
  ownership; Windows targets write through SFTP without POSIX metadata.
- `write_file`, `edit_file`, and `multi_edit` take `sudo: true` on Linux, macOS,
  and FreeBSD targets, for files the login user cannot change. The diff,
  approval, changed-during-approval check, and `.opsh.bak` backup are the same.
  The path must be absolute and the file must be UTF-8 text. ACLs and security
  labels are kept where the target's `cp -a` keeps them. `upload_file` and
  `download_file` take `sudo` too, for files of any type. The other file tools
  always run as the login user.
- `list_files`, `delete_file`, `move_file`, and `mkdir` use SFTP
  (`readdir`, `unlink`/`rmdir`, `rename`, `mkdir`) on every profile. The target
  needs no `ls`, `rm`, `mv`, or `mkdir`; vendor profiles have no SFTP and these
  tools fail closed.
- `grep` and `glob` use native `grep`/`find` on resolved Linux targets, with
  exclusions for common build directories. Other profiles, unresolved targets,
  and hosts whose `grep` lacks the needed options use the bounded SFTP walker.
  Both return the same format as a local search. With either method, `grep`
  applies the sensitive-path rules of `read_file` to each file and returns
  nothing from the sensitive ones; `glob` can still list their names.
- `move_file` and `mkdir` on a critical path such as `/etc` carry the
  destructive risk, like `write_file`. For a move, either path counts.
- Remote recursive delete walks the tree with `lstat`, removes symlinks instead
  of following them, and refuses more than 10,000 entries or 32 levels below the
  requested path.
- Timeouts and process-group kill apply to POSIX commands. Windows uses
  `taskkill /T /F`; vendor CLIs close the channel, because they have no shell or
  process group.
- Every action is written to the audit log with the host, command or path,
  risk, platform, capabilities, approval source, and policy rule.

A single `run_command` cannot mix POSIX, Windows, and vendor targets: the
command string would mean different things on each. The engine refuses the call
and asks the operator to split it by platform family. File tools are
transport-level and may span POSIX and Windows hosts because they all use SFTP.

## Approvals and modes

The approval mode remains the single operator-facing switch:

- **`plan`** allows read-only local and remote reads, and remote read-only
  commands. It blocks writes, edits, deletes, moves, mkdir, transfers, and every
  local command.
- **`build`** asks before every write, edit, delete, move, mkdir, transfer, and
  local command that is not a contained read. Remote commands ask according to risk; proven read-only
  commands run normally, on one host or several.

Local approvals still use scope-specific request kinds (`local-read`,
`local-write`, `local-delete`, `local-move`, `local-mkdir`, and `local-exec`),
and remote approvals use `command`, `write-file`, `read-file`, and `transfer`;
these are dialog labels, not capability names. The capability set, scope, and
risk are what drive the policy decision. New audit entries use one action
vocabulary (`read`, `write`, `delete`, `move`, `mkdir`, `exec`, `upload`,
`download`, plus `plan`/`target`) and a `scope` field. Older logs may still
contain `command` or `local-*` actions and remain readable. Headless `opsh exec`
and runbook runs fail closed for local mutations, transfers, and local commands
that are not contained reads.

## Architecture

- `src/tools/executor/scope.ts` resolves `scope`, checks target containment, and
  opens the workspace or the hosts for a file tool.
- `src/tools/executor/files.ts` (read, write, edit, list), `search.ts` (glob,
  grep), and `pathOps.ts` (delete, move, mkdir) hold one implementation per tool
  for both scopes. `fileOps.ts` has the two file backends they use.
- `src/tools/executor/transfer.ts` uploads and downloads single files, and
  `transferTree.ts` directories. `transferContext.ts` holds the checks, audit, and
  progress they share.
- `src/tools/executor/shell.ts` routes `run_command` and runs local commands;
  `commands.ts` runs every remote action.
- `src/tools/executor/edits.ts` applies ordered exact edits for `edit_file` and
  `multi_edit`.
- `src/tools/executor/outputs.ts` persists redacted output for `read_output`.
- `src/tools/executor/jobs.ts` lists, reads, and stops background runs.
- `src/tools/executor/webfetch.ts` applies the egress policy and bounded HTTP
  fetch for `webfetch`.
- `src/tools/runs/supervisor.ts` owns remote run handles, retained live output,
  and background start/stop.
- `src/core/workspace.ts` owns local path resolution, containment, atomic
  writes, the trash directory, and local process execution.
- `src/safety/approval.ts` and `src/safety/policy.ts` map capabilities, scope,
  and risk to `allow`, `ask`, or `deny`.
- `src/tools/registry.ts` is the single model-facing catalog. Each tool
  declares a zod input schema, plan/parallel metadata, its transcript
  label and summary, and one handler. `toolsForMode` hides mutations in plan mode and transfers when a
  workspace or target set is unavailable, and every model call is validated
  before it reaches the executor. Invalid arguments return a repair message
  with the failing paths instead of an opaque tool failure.

The transcript, audit log, and approval dialogs use the same tool result shape
for a local operation (one `local` result) and a remote operation (one result
per host).
