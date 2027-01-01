# Security model

`opsh` runs commands on real servers. The safety layer is a primary feature. This document describes what is enforced, what is best-effort, and where the sharp edges are.

## Threat model

In scope:

- An LLM proposing a host, command, path, or plan that could damage a server.
- Operator mistakes such as the wrong target set or an ambiguous approval.
- Secret leakage into transcripts, task files, audit logs, or model requests.
- A changed SSH host key (possible man-in-the-middle).
- Commands surviving a timeout or a task continuing after the kill switch.

Out of scope:

- A compromised local account, SSH agent, or `opsh` binary.
- A malicious remote server with valid credentials. Once authenticated, it can lie about output.
- Protecting data from an operator who deliberately approves destructive actions.
- Full shell-language semantic analysis.

## Enforced controls

### Target containment

The resolved target set is copied into every tool execution context. A remote-scope call to `run_command`, `read_file`, `write_file`, `edit_file`, `multi_edit`, `delete_file`, `move_file`, `mkdir`, `list_files`, `glob`, or `grep`, and the remote side of `upload_file` and `download_file`, rejects the entire call if any requested host is outside that set or unknown. This is enforced in the engine (`src/tools/executor.ts`), not only in the prompt. The model cannot expand the target set; only the operator can use `/target` or the sidebar.

### Target platforms

Every host resolves a target profile from its `platform` and `shell` (`src/core/profile.ts`). An omitted platform defaults to Linux, preserving existing inventories. New and imported hosts use `platform: auto`, which is detected after connecting and before the first task classifies commands. The profile selects the execution wrapper, the command classifier, the file tools, and the privilege model:

- **Linux and POSIX hosts** use the POSIX `sh` parser and allowlist. macOS and FreeBSD exclude Linux-only commands and add their own read-only commands. ESXi adds read-only `esxcli` and `vim-cmd` checks and has no `sudo`.
- **Windows hosts** use a separate PowerShell classifier (`src/safety/powershell.ts`). It proves one simple read-only cmdlet with no separators, pipelines, script blocks, subexpressions, redirection, or write parameters; everything else asks. Running PowerShell through the POSIX classifier would be unsafe, so the two are never mixed. Windows has no `sudo`; elevation is out of scope.
- **Vendor hosts** (IOS, Junos, generic) use a literal command grammar (`src/safety/vendor.ts`). IOS and Junos allow a small set of read-only `show`/`ping`/`traceroute` commands; configuration commands are `destructive` or ask. A generic host is read-only only for the operator's `commandAllowlist` prefixes.
- **`cmd`** has no classifier yet. It fails closed: execution is blocked rather than misclassified.
- A single `run_command` cannot mix POSIX, Windows, and vendor families. The engine refuses the call and asks the operator to split it. Runbooks refuse mixed-family target sets for the same reason.

An unknown or unsupported profile never silently falls back to a weaker classifier. File tools use SFTP on POSIX and Windows and fail closed on vendor profiles. POSIX recursive delete removes symlinks instead of following them and is bounded by entry and depth limits.

Auto-detection is the one fixed-probe path outside the agent tool call. For a host with `platform: auto`, opsh sends fixed, read-only probes (`uname -s`, `cmd /c ver`, and the PowerShell OS platform value) over a raw SSH channel after the host connects and before the task builds its prompt or classifies a command. The probe strings are not model-controlled, the result is cached in memory only, and each detection is audited with `rule: platform.auto`. Detection is opt-in through `platform: auto`; an omitted platform keeps the Linux default.

`opsh hosts detect <name>` exposes the same probe as an explicit operator command. It is never a model tool, takes no free-text command, and `--write` is the only path that persists a detected platform. If automatic detection fails, the host stays unresolved: commands and file tools are blocked, runbooks refuse the target set, and opsh never falls back to Linux. All agent actions still go through `ToolExecutor`.

### Context files and skills

`AGENTS.md`, `SKILL.md`, and custom command templates are advisory model context, not policy. The system prompt labels guidance as non-policy and keeps the hard safety rules, mode, target set, approvals, and tool availability in force; the engine enforces those independently of the prompt. Content is redacted before it is sent to the model, files are size-limited, and workspace files that are symlinks or non-regular files are ignored. Loading a skill never executes its instructions. Custom commands expand only `$ARGUMENTS` and positional placeholders into a normal prompt; they have no shell interpolation or `!command` blocks and cannot change mode, target, model, effort, or approvals. Any commands or edits suggested by a skill or command still use the normal tools, approvals, target containment, audit, and redaction path. See [Context and skills](docs/CONTEXT.md).

### Packages

Packages are declarative resource bundles only: `skills/`, `commands/`, `runbooks/`, and `themes/` validated through the same loaders as user/project files. This version has no package extension runtime, no custom tools, no hooks, and no MCP presets; packages cannot change policy, approvals, targets, or mode. npm installation uses `--ignore-scripts`, git clones disable terminal prompting (`GIT_TERMINAL_PROMPT=0` and SSH `BatchMode=yes` unless `GIT_SSH_COMMAND` is set) and `.git` is excluded from stored copies, and no package lifecycle hooks run. Package specs, repositories, and refs that start with `-` are rejected, and sources are passed to npm and git after `--`, so a source can never become a command-line option. Package resource paths must be relative and are resolved and checked against the real package root; symlinks, traversal, and non-directory resources are skipped. A SHA-256 tree hash (excluding `.git` and `node_modules`) is recorded in `~/.local/share/opsh/packages/lock.json` (mode `0600`) and re-verified on every load; changed local/npm/git content is skipped until the operator runs `opsh packages update`. Project `.opsh/packages.yaml` is ignored until `opsh trust` records its hash (alongside `.opsh/mcp.yaml`), and editing either file invalidates trust. Local package paths are referenced in place and therefore remain mutable; the hash check makes changes fail closed rather than silently loading unreviewed content. Installed package copies are content-addressed under `~/.local/share/opsh/packages/installed/`; removal prunes unreferenced copies. Full behavior is in [Packages](docs/PACKAGES.md).

### MCP integrations

MCP servers are configured in `~/.config/opsh/mcp.yaml` and, only after `opsh trust`, `<workspace>/.opsh/mcp.yaml`. Project trust records SHA-256 hashes of `.opsh/mcp.yaml` in `~/.local/share/opsh/trusted-projects.json` (mode `0600`); editing the file invalidates trust until the operator runs `opsh trust` again. `opsh trust` shows the exact contents of every covered file, with control characters made visible, and asks before trusting; it records the hashes of the contents shown and refuses if a file changed after review. `--yes` skips the question and is required without a terminal. Stdio servers run as local processes with the operator's privileges, a safe default environment plus configured overrides, and the workspace as cwd; treat third-party servers as trusted local software. `${VAR}` references in environment/header values are expanded at load time; missing variables skip the server with a warning naming only the variable. Disabled servers are not expanded.

Every MCP tool call goes through `ToolExecutor` and `ApprovalManager`. Tools listed in a server's `readOnlyTools` are treated as read-only local actions (`read` capability) and may run without approval, but are still audited. Server-declared MCP annotations are not trusted as proof of safety. All other MCP tools are `modifying` local execution: `build` asks before each call with redacted arguments, `plan` hides and blocks them, and denial is remembered for the session by server, tool, and arguments. MCP tools never receive or expand the SSH target set and cannot change policy or mode. Results are redacted and capped before transcript/model output; configured env/header values are masked from manager errors. Audit entries use `action: mcp` and host `mcp:<server>`. Configured HTTP MCP endpoints are operator-configured integrations, like model provider base URLs; use TLS and header `${VAR}` templates for credentials. MCP resources, prompts, sampling, elicitation, and OAuth are not supported in this version. See [MCP](docs/MCP.md).

### Local workspace

Local files are a separate scope from remote targets. The launch directory is the only workspace root; typed local file tools reject `..`, symlink escapes, non-regular files, and paths outside it. The `@` suggestions recursively list non-hidden files and folders, but they never change that root.

File and command tools share one catalog and take an explicit `scope`. With `scope: "local"`, `list_files`, `glob`, `grep`, `read_file`, `write_file`, `edit_file`, `multi_edit`, `delete_file`, `move_file`, `mkdir`, and `run_command` operate on the launch workspace. Local reads are read-only; sensitive files such as keys and `.env` ask before their contents reach the model. Local writes and edits show a diff and ask; deletes are destructive, ask, and move the entry to `.opsh/trash`; move and mkdir ask. Local `run_command` asks in build mode, except for [contained local reads](#contained-local-reads), and is **not sandboxed**: it runs in the workspace directory with the operator's user privileges and can reach outside the workspace. Plan mode blocks every local mutation and local command. `upload_file` and `download_file` are separate data-flow approvals showing local and remote paths, hosts, size, and SHA-256. The remote side reuses the normal atomic-write and target-containment path. A download writes the file into the workspace and returns only its path, size, and hash to the model; its contents reach the model only through `read_file` with scope local, which applies the sensitive-file check.

A prompt with no selected hosts runs in local-only mode: the unified tools remain available for scope `local`, while a remote-scope call has no target set and is rejected by target containment. Transfers are not offered. `/run`, runbooks, and `opsh exec` still require a target.

#### Contained local reads

In build mode a local command runs without asking only when every check passes (`src/safety/localReads.ts`):

- it is proven read-only, with no egress outside the policy;
- every command is on a short list of file and text tools, `git` reads, and basic system state. Commands that show the environment, containers, or services ask;
- every path, after symlinks are resolved, is inside the workspace, and no argument uses a variable or substitution;
- no named file is sensitive, and for a recursive `grep`, a glob, a directory `diff`, or `find | xargs`, no sensitive file or outside link is in the directories it covers. `.git` and `node_modules` are not scanned, and a source file such as `credentials.ts` is not treated as a secret there. `xargs` programs that print only names, counts, or hashes skip this scan.

Local commands on Windows always ask. The check happens before the command starts, so it does not protect against another process changing files at the same moment. It also applies to `opsh exec`.

### Risk classification and approvals

Every command is classified before execution. Rules live in `~/.config/opsh/rules/*.yaml` and extend the built-ins. The highest matching risk wins. Unknown commands are treated as `modifying`.

A command line is `read-only` only when opsh can prove it. `src/safety/shell.ts` parses the `sh` syntax and lists every command in pipelines, subshells, substitutions, loops, and conditionals. Each one must match the argument-aware allowlist in `src/safety/readOnly.ts`: `ip addr` is a read and `ip link set` is not; `sort` is a read and `sort -o` is not. Redirecting to `/dev/null` or between descriptors is harmless; any other output redirection is a write. Syntax the parser does not cover (backticks, heredocs, functions, arithmetic), unlisted commands or options, and assignments such as `PATH=` are not proven, so opsh asks.

That proof overrides built-in `modifying` patterns, which match text anywhere in the command, and the built-in `shutdown` and `disk-wipe` patterns. All other destructive patterns apply to a proven command line. Rules you add or edit always apply as well. A custom `read-only` rule covers the whole command line when no stricter rule matches, so anchor it at both ends. Setting `sudo: true` does not change the risk: a proven read-only command runs with sudo in both modes, the same as when `sudo` is typed in the command, and the password prompt and sensitive-path checks still apply. Any other sudo command asks in build and is blocked in plan.

Commands that are not read-only are also checked by what they run, not only by text (`src/safety/effects.ts`). On POSIX targets opsh looks at each parsed command, through wrappers such as `sudo`, `env`, `xargs`, `find -exec`, and literal `sh -c` scripts:

- **Destructive.** Known ways to lose data or access, whatever their spelling: for example `zfs destroy`, `kubectl delete`, `docker volume rm`, `redis-cli FLUSHALL`, `rsync --delete`, `chown -R` on a system directory, `ip link set … down`, a write to a system path, or a script piped into a shell. This only raises the risk of a line.
- **Routine.** Every command in the line is read-only or a recognized change limited to what it names: starting, restarting, or reloading named services or containers, installing named packages, creating a directory or file outside system paths, removing named files in `/tmp` or `/var/tmp`, and backing up a file. These are still `modifying` and still ask, but can be [allowed for a task](#allowing-a-change-for-a-task). Services that remote access may depend on, such as `sshd` or the network, are never routine.
- **Everything else** stays `modifying`.

When every command in a line is recognized and none is destructive, the built-in `modifying` patterns and the `rm-forced` and `etc-boot-write` patterns no longer apply, because they misread lines such as `rm -f /tmp/x` or `cp /etc/hosts /tmp/hosts`. A line that names a sensitive file keeps every pattern.

### Capability policy

`RiskClassifier` produces the coarse risk level. The tool handler derives composable capabilities from the effect and context: `read`, `write`, `delete`, `exec`, `fs.read.sensitive`, `fs.write.critical`, `net.egress`, `priv.escalate`, and the cross-scope `local.transfer.up` / `local.transfer.down`. `PolicyEngine` (`src/safety/policy.ts`) takes the capability set, the mode, the operation scope (`local`, `remote`, or `transfer`), and the risk, then returns `allow`, `deny`, or `ask` plus obligations (`diff`, `snapshot`, `audit`). The mode remains the single operator-facing switch; the policy is the explicit, unit-tested rule table behind it.

| Mode | `read` | remote `exec` read-only | local `exec` | `write` / `delete` | `fs.read.sensitive` | `fs.write.critical` | transfers |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `plan` | allow | allow | deny | deny | ask | deny | deny |
| `build` (default) | allow | allow | ask, except contained reads | ask | ask | ask + danger | ask |

Selecting several hosts does not ask by itself: the target set is the operator's own selection, it is enforced on every call, and every approval shows the hosts it covers. Proven read-only commands therefore run on all selected hosts without a dialog.

`build` asks before every modifying or destructive command, every write, delete, move, mkdir, transfer, and every local command that is not a contained read. A write to several hosts asks once, showing the full host list and every distinct diff; denying it writes nowhere, and each host is still checked against its own approved snapshot. Destructive commands and writes to system configuration, boot files, account databases, or executables use the same explicit `y`/`n` approval dialog with a destructive danger badge. The dialog also shows the capabilities, the policy rule, and the reason. `write_file` and `edit_file` show a diff and require approval; changes too large to diff inline get a bounded preview and an explicit warning. On POSIX targets, writes preserve an existing file's mode and ownership unless `mode` is explicitly provided; Windows targets write through SFTP without POSIX metadata. Writes refuse to overwrite when the old content was truncated or unreadable, write through a same-directory temporary file, keep a `.opsh.bak` copy, and verify the file still matches the approved snapshot before replacing it. Symlinks are refused. `edit_file` requires `old_text` to match exactly once. A denied command is remembered in memory for the session under a parsed, whitespace-normalized key, so cosmetic retries are blocked too.

The operator can switch between `plan` and `build` at runtime with `/policy`; the change is session-only and is never available to the model. Changing the mode during a task affects the next task only: the running task keeps the mode it started with. `plan` is a hard ceiling: `write_file`, `edit_file`, `delete_file`, `move_file`, `mkdir`, transfers, and local commands are withheld or rejected; `ApprovalManager` refuses modifying/destructive remote commands and every local command even if the model attempts them; the system prompt also tells the model not to modify anything. A configured `plan` profile is a hard lock that `/policy` cannot override. Otherwise, changing the configured default requires editing configuration and restarting.

### Allowing a change for a task

When every change in a remote command is [routine](#risk-classification-and-approvals), its approval dialog also offers **allow for task** (`a`). The dialog lists exactly what that covers, for example `restart or reload service nginx` on `web-01, web-02`. Until the task ends, a command whose changes and hosts are all covered runs without asking, whatever its exact wording. `y` still approves one command only.

- A change on another host, another resource, or beside anything not covered asks again. Destructive, unknown, sensitive, and egress commands, remote-access services, file writes, deletes, transfers, and local commands can never be allowed this way.
- The risk is computed again for every command, so a rule you add still applies. Sudo does not change what a grant covers; the password prompt stays.
- The grant lives in memory in the task server, ends with the task, and does not exist in `plan`. The next prompt starts with none. Headless runs cannot create one.
- The server decides what a grant covers; a client only answers yes. The answer is audited with `taskGrant`, and each command it lets through is audited with `approvalSource: "auto"` and `policyRule: "grant.task"`.
- A grant covers repeats, so a misled model could restart an allowed service many times within the task. Use `y` when one time is enough.

### Approving the commands of a plan

A plan in `build` can list the exact remote commands it will run. opsh, not the model, classifies each one, and the plan dialog shows the checked list above the model's own text. Approving the plan lets every ordinary change in that list run **once on each listed host** without another dialog.

- The command text, host, and sudo setting must match exactly, and a repeat asks again. The risk is computed again when the command runs.
- Destructive commands, sensitive reads, and egress are listed under **These still ask when they run**, and so is a command that holds a redacted value or invisible characters. File changes and local commands cannot be listed.
- An unrecognized command can be covered, because you see its exact text. The dialog marks it `not recognized by opsh`.
- Editing the plan covers nothing, a new plan replaces the previous one, and everything ends with the task. `plan` mode and headless runs never create this permission.
- The answer is audited with `taskGrant`, and each command it lets through with `approvalSource: "auto"` and `policyRule: "plan.approved"`.

### Sensitive reads

`read_file` and any read-only command that mentions a private key, credential file, account database, or process secret (`/etc/shadow`, `/etc/sudoers`, `~/.ssh/id_*`, `*.pem`, `*.key`, `.env`, `/proc/<pid>/environ`, Windows `System32\config\SAM`/`SECURITY`/`SYSTEM`, `ntuser.dat`, and similar) gain `fs.read.sensitive` and ask for approval even though they do not modify the host. Windows paths use drive-letter-aware matching. IOS `show running-config` / `show startup-config` and Junos `show configuration` ask because the output can contain secrets. The file contents are then visible to the model and may be retained in task history. This closes the obvious `cat /etc/shadow` → `curl` exfiltration chain; it is detection, not a sandbox. See [Known limitations](#known-limitations).

### Network egress

Read-only proof answers "can this command write on the host?" It does not answer "can this command send data off the host?" `curl -I`, `dig`, `host`, `nslookup`, `ping`, `nc -z`, and database clients accept a destination as a literal argument, so a prompt-injected model could read a secret in one step and encode it into a URL path or DNS name in the next.

`safety.egress` defaults to `inventory`. When a command is proven read-only but any destination is outside the configured host names and addresses, loopback, and `safety.egressAllowlist`, `opsh` attaches the `net.egress` capability and downgrades it to `modifying`. `plan` blocks it; `build` asks. `allowlist` allows only loopback and `egressAllowlist`; `any` disables the check. Matching is host-based (exact names, `*`/`?` globs, IP addresses, and IPv4 CIDRs), not port-based. The check covers `curl`, `wget`, `dig`, `host`, `nslookup`, `ping`, `traceroute`, `tracepath`, `nc`, `pg_isready`, `getent` network databases, `resolvectl query`, `mysql`/`mariadb`/`psql` host connections, and `openssl s_client`. It does not inspect redirects, endpoints read from a client configuration file, or destinations produced by a remote command; use network policy or an outbound firewall for defense in depth.

The `webfetch` tool, available in `build` only, applies the same destination policy: a URL outside it asks before the fetch, and a redirect outside it is refused. See [Tools](docs/TOOLS.md#output-and-background-jobs).

### Sudo and SSH secrets

- SSH passwords and key passphrases are prompted hidden, used for the connection attempt, and cached only in process memory. A rejected one is forgotten, including a jump host's, so the next attempt asks again.
- Other questions a server asks during login, such as one-time codes, are prompted hidden and never cached. The question text comes from the server and the dialog names the host that asked. A rejected key does not become a password prompt: `key` hosts show questions only after the server accepts the key, and `agent` hosts never show a password question.
- Before the first sudo use on a host, opsh runs a no-op through `sudo -n` to learn whether the login user needs a password. If not, nobody is asked. The check changes nothing but appears in the host's sudo log, as a refusal when a password is needed. It is not written to opsh's audit log.
- A password that sudo refuses is forgotten, so the next use asks again.
- Sudo passwords are prompted hidden, stored only in `InMemorySudo`, and sent over the encrypted SSH channel via stdin. They are not placed in command text, transcripts, audit lines, task files, or model requests.
- `write_file`, `edit_file`, and `multi_edit` accept `sudo` on POSIX hosts. The write adds the `priv.escalate` capability, always asks, says "with sudo" in the dialog title, and is refused in `plan` before anything runs as root. The current file is read as root before the dialog, because the diff needs it. The replacement is a fixed script: the path is a quoted argument and the content travels over stdin. It checks the content hash, mode, and owner against the approved version, then renames the new file into place.
- `upload_file` and `download_file` accept `sudo` in the same way: `priv.escalate`, a dialog that says "with sudo", and no use of root in `plan`. Content travels over the stdin or stdout of a fixed script, so it is never staged in a directory other users can reach. Uploading one file runs nothing as root before the approval. A download first reads the file's size, and a directory transfer reads which files exist. Links are refused, because a user of the host could point one at any file, and a new downloaded file is readable only by you.
- SSH and sudo credentials always prompt when the host needs them, because they cannot be auto-approved; use non-interactive auth and passwordless sudo if you want no credential prompts.
- Model API keys come from the environment variable named by `apiKeyEnv`, or from `~/.local/share/opsh/auth.json` written by `/models`. The file is created with mode `0600` and contains only environment-variable names and keys. Environment variables take precedence. Keys are never written to `config.yaml`, `state.json`, transcripts, audit lines, task files, or model requests.
- The persisted selected-model file contains only the model id.
- The hosts schema has no password or passphrase fields.
- Custom and local OpenAI-compatible endpoints may be unauthenticated or use plain HTTP on localhost. The operator is responsible for the endpoint's trustworthiness and network path.

### Redaction

Built-in patterns cover common `password=`, `token:`, `Authorization: Bearer`, provider token prefixes, private-key blocks, and long base64-looking values. Additional patterns can be configured and are additively merged with the built-ins. Object keys are redacted only for credential-like names (`password`, `secret`, `authToken`, `api_key`, and similar); accounting fields such as `inputTokens` and `outputTokens` are preserved so task history remains useful.

Redaction is applied to:

- user prompts before model requests and before display in the transcript;
- automatic session-title requests: the redacted first prompt is sent to the same provider with no tools, and the generated title is stored in the session file;
- assistant text and tool inputs before they are sent back to the model;
- command output, command text, file contents, errors, and summaries;
- audit entries and task history;
- approval previews;
- context-compaction summaries: older history is re-sent to the same provider, after this redaction, when the model window requires a checkpoint.

Secret prompts render only a masked length, never the value.

### Terminal output

Host output, file contents, model text, errors, and notices can carry terminal control sequences that clear the screen, move the cursor over an approval, set the window title, write the clipboard (OSC 52), or hide text. Every task server message is made terminal-safe in the client before the TUI, `opsh exec`, or `opsh daemon follow` displays it (`src/util/terminalText.ts`, applied in `src/client/client.ts`); restored sessions and `/btw` answers get the same treatment.

- Output views drop color (SGR) sequences, turn carriage returns into line breaks, and show every other C0, DEL, and C1 control character as a visible symbol such as `␛`, `␇`, or `\x9b`. Nothing reaches the terminal as a control byte. Characters that Unicode draws as nothing, such as bidirectional overrides, zero-width and tag characters, and blank fillers, are shown as escapes such as `\u202e` or `\u{e0041}`. Only the emoji and text style selectors (U+FE0E, U+FE0F) stay as they are.
- Approval and secret prompts remove nothing: every control and invisible character, including color sequences, a lone carriage return, and style selectors, is shown, so the dialog displays exactly what will run or be written. `opsh runs list` and `opsh audit tail` show recorded commands the same way.
- This is a display filter. Commands, file writes, and the model-facing conversation context keep the exact bytes, and `opsh exec --json` events carry the filtered text.

### Runbook secret variables

Runbook variables marked `secret: true` resolve from `source: env`, `source: prompt`, or `source: command`. Resolution happens in the invoking TUI or CLI process, not in an older daemon environment. Prompt source uses the hidden dialog; command source runs an argv array locally with no shell, a 10-second timeout, and explicit confirmation in the TUI or `--allow-secret-command` in the CLI. `validate` and `dry-run` never execute secret sources.

Resolved secret values are carried separately from ordinary runbook variables and masked as exact literal values (including shell-quoted forms) by a run-scoped redactor. They are excluded from previews, approvals, transcripts, session checkpoints, task history, audit records, run journals, and persisted command output. The redactor is discarded after the run and is not shared with other concurrent runs. Secret substitution still places the value in the remote shell command, so it can be visible in a remote process list; this is documented as a residual risk.

### Remote timeout kill

Commands run in a new remote session/process group and print their remote PID. On timeout or an explicit stop, `opsh` opens a separate SSH channel and sends TERM then KILL to the group, so a remote `sleep` or build process is not merely abandoned. A command started with `sudo: true` is killed through sudo with the same credentials, because the login user may not signal a root process. If the process is still there afterwards, the result says that it may still be running. Integration tests verify the PID disappears. A command that calls `sudo` in its own text is killed only as the login user, so its root processes can survive.

### Run journal and orphan cleanup

Each command is a supervised run with an id. Start and exit records are written atomically to `~/.local/share/opsh/runs/` with mode `0600`. A record contains the redacted command, host, pid, status, exit code, duration, and byte counts, never captured output. On startup, a run whose recorded owner process is gone is marked `interrupted`; a record owned by a live process is left alone. `opsh runs list` and `opsh runs show <id>` read the journal. `opsh runs kill <id> --yes` reconnects to the host, kills the recorded process group, and appends an audit entry; without `--yes` it only prints what it would do. It reports a failure when the process survives. For a sudo run it kills through sudo, asking for the password when the host needs one, and first compares the process's age with the record, so a reused pid is never signalled as root. The journal does not resume a crashed run: it records what happened and lets the operator stop an orphan.

### Kill switch

`/stop` or pressing `Esc` twice on a running task aborts the provider request, denies pending interactions, aborts in-flight command promises, and triggers the remote kill path. The task is marked cancelled. `Ctrl+C` never exits the TUI and never cancels a running task; it only clears the prompt. Use `/exit` or `/quit` to leave.

### Host key verification

`ssh.hostKeyPolicy` defaults to `strict`. `KnownHosts` parses plain, wildcard, negated, and hashed `known_hosts` entries. Unknown keys are refused in strict mode. `accept-new` trusts a first-seen key but still refuses a **changed** key. Like OpenSSH, opsh asks the server for the key types already listed for the host, so a server with several keys is checked against the one you verified. A key marked `@revoked` for the host is refused in both modes, even when another line trusts it. A mismatch is surfaced in the sidebar and connection error text; `opsh` never silently accepts a changed key.

With `hostKeyAlias`, the key is checked under that name instead of the address. The policy is unchanged: an unknown or changed key under the alias is refused in the same way.

### Proxy commands

A host's `proxyCommand` runs a local command each time opsh connects to that host. It is operator configuration, like `ProxyCommand` in `~/.ssh/config`, so it runs without an approval, also in `plan`, and is not written to the audit log.

- Only `hosts.yaml` can set it, including through the import of your own `~/.ssh/config`. A project `opsh.yaml` that sets `proxyCommand` or `hostKeyAlias` is refused, so a cloned repository cannot run a command on connect or have a key recorded under another host's name. No agent tool manages the inventory, but opsh does not protect `hosts.yaml` from ordinary local writes: a write or local command that you approve can change it, so review one that touches opsh's configuration.
- Host, user, port, and name are placed in the command only when they contain no shell characters and do not start with `-`. This also covers a project host that jumps through one of your hosts with a crafted user name.
- The command runs in the home directory, not in the workspace, and without a terminal, so it cannot read what you type or draw over an approval. Its error output is shown with control characters made visible.
- It has your privileges and the full environment of opsh, and is not sandboxed.

### Audit

Every gated action is appended to `~/.local/share/opsh/audit.jsonl` as JSON Lines: executed commands, denied commands, target-containment blocks, file reads, file writes, deletes, moves, mkdir, transfers, and local commands. Each record carries the task id, host, scope (`local`, `remote`, or `transfer`), redacted command or path, risk, approval source, decision (`allow` or `deny` after the ask is resolved), classifier rule, capability-policy rule, capabilities, the approved plan hash when one exists, exit code, duration, timeout flag, redacted prompt, and cwd. The file is created with mode `0600`. Task history files containing fuller output are also `0600`. Auditing cannot be disabled.

Appends from every opsh process are serialized by an exclusive `audit.jsonl.lock` file held while the last hash is read and the record is written, so the daemon, the TUI, and `opsh exec` extend one chain. A lock whose owner exited, or older than 10 seconds, is broken automatically; a lock still held after 15 seconds is waited out by appending without it, because a dropped record is worse than a link `opsh audit verify` will flag. `audit.fsync: true` flushes each record to disk before the action continues.

Records are chained: each line includes `prevHash` and a SHA-256 `hash` over the unsigned record. `opsh audit verify` recomputes the chain and reports broken links, modified records, and unsigned records after the chain starts. The chain detects accidental or partial tampering; it is not a signature, and a local attacker who rewrites the entire file can rebuild a valid chain. Older unsigned records are accepted as `legacy` before the first signed record.

### Sessions

Conversation sessions are stored under `~/.local/share/opsh/sessions/` as append-only JSON Lines files with mode `0600`. A session contains the redacted conversation context (prompts, plans, summaries, bounded action outcomes, and bounded model-facing tool results), the target selection, approval mode, model id, and effort. Switching the active turn and forking restore context only: no command is replayed, a copied plan is marked stale, and a new session still needs its own plan approval before multi-host mutations. Full command output remains in task history. `/clear` removes the current session file; `/sessions` deletes a saved session, including the current one, after a double `Ctrl+D` confirmation; `opsh sessions remove <id>` deletes one from the CLI. Two opsh processes writing the same session are not coordinated: the last meta entry wins, and concurrent appends can interleave, so do not share one session between live processes.

Shared prompt recall history is stored in `~/.local/share/opsh/prompt-history.jsonl` with mode `0600`. It contains the exact submitted prompt text, so treat it like shell history. Slash commands are not stored. It is separate from conversation sessions and is not redacted.

### Direct commands

`/run` lets the operator execute a command without the LLM. It is not a bypass: target containment, risk classification, approvals, sudo prompting, timeouts, remote kill, redaction, and audit all still apply. Only the model request is skipped.

### Runbooks

A runbook is a YAML file of sequential commands and variables. It does not store a target; every run uses the operator's current target, and the CLI requires an explicit `--target`. A step may narrow that target with `hosts` but can never expand it. A runbook is not a new execution path: every step goes through `ToolExecutor` and `ApprovalManager`, so target containment, risk classification, approvals, sudo prompting, timeout/kill, redaction, audit, and the run journal still apply. A configured `plan` profile refuses a runbook containing any modifying or destructive step before the first step executes. The TUI shows a whole-runbook preview before the first step; each changing command still asks for approval, except in a [rolling run](#rolling-runbooks). `opsh runbook run` is non-interactive and fails closed with the same `--allow-modifying`, `--allow-destructive`, and `--allow-sensitive-read` flags as `opsh exec`. Runbook variables are shell-quoted literals, not command fragments, and are not a secret store.

### Rolling runbooks

A runbook with a `rollout` repeats its steps for each batch of hosts. So that the operator does not answer the same question in every batch, approving its **Run runbook?** dialog lets the ordinary changes among its steps run **once on each listed host**, under the same rules as [the commands of a plan](#approving-the-commands-of-a-plan):

- The command text, host, and sudo setting must match exactly, and the risk is computed again when the command runs. A repeat, another host, or another command asks.
- Destructive commands, sensitive reads, egress, and commands with a redacted value or invisible characters are listed under **These still ask in every batch**.
- Unrecognized commands can be covered and are marked `not recognized by opsh`.
- It ends with the run and does not exist in `plan`. `opsh runbook run` never creates it; its `--allow-*` flags apply to every batch.
- The answer is audited with `taskGrant`, and each command it lets through with `approvalSource: "auto"` and `policyRule: "runbook.approved"`.

A refused command stops every batch. `--resume` reads the host lists and non-secret variables from the task file, runs the current runbook only if its steps are unchanged, and carries over no approval; every command is classified and approved again.

### Headless execution

`opsh exec --target <expr> "<prompt>"` runs the same engine without a TUI. It uses the same target containment, risk classification, capability policy, audit, redaction, timeouts, and remote kill. It never prompts: read-only commands run normally, and modifying, destructive, write, sensitive-read, and plan approvals are denied unless the operator passes `--allow-modifying`, `--allow-destructive`, `--allow-sensitive-read`, or `--allow-plan`. A write, move, or new directory on a critical path carries the destructive risk and needs `--allow-destructive`; `--allow-modifying` alone is not enough. A configured `plan` profile remains a hard lock; `--mode build` is refused. SSH password, key passphrase, and sudo prompts fail instead of waiting. `--json` emits versioned `started`/`event`/`result` JSON Lines records (`schemaVersion: 1`) with redaction applied as a final safety net; stdout carries only protocol records and diagnostics stay on stderr. `opsh runbook run --json` and `opsh daemon follow --json` use the same envelope and exit codes (`0` completed, `1` failed, `130` cancelled). See [Local API](docs/API.md#headless-jsonl-contract).

### Daemon

Every task, direct command, and runbook runs in a task server: the shared daemon (`opsh daemon start`, see [docs/DAEMON.md](docs/DAEMON.md)) or a private server inside the TUI or command process. Both run the same engine, `ToolExecutor`, `ApprovalManager`, capability policy, redaction, audit, timeouts, and remote kill. The server changes where a question is shown, not what is asked. A private server has no registration file, listens on an ephemeral loopback port, and stops with its process; the rest of this section is about the shared daemon unless it says otherwise.

- **Local, same-user boundary.** The daemon binds `127.0.0.1` on an ephemeral port; it never listens on a network interface. Its registration lives in `~/.local/share/opsh/daemon/`, which must be a real directory owned by the user with mode `0700`; a directory owned by someone else or a symlink is refused. Every request must present the 256-bit per-start password from `daemon.json` (mode `0600`, ownership checked on read) as HTTP Basic; the password is compared in constant time, and a wrong password or protocol version is refused. Any process running as the same user can read the password, exactly as it could read `auth.json` or the audit log: the daemon is not a boundary between processes of the same user.
- **Who can approve.** An approval or secret prompt goes only to clients attached to its run, and only they can answer; the first valid answer wins. Every answer is audited with the answering client. A prompt with nobody attached is **denied** after `daemon.approvalTimeoutMinutes`; nothing is approved by absence or by a client disconnecting.
- **Headless runs stay headless.** `opsh exec` through the daemon sends its `--allow-*` flags and never prompts; SSH and sudo prompts fail. A configured `plan` profile is checked by the client and again by the daemon.
- **Validated requests.** Every request is schema-checked. Hosts must exist in the directory's inventory, a runbook is re-parsed, and the target set is resolved by the daemon's own loader; a client cannot add hosts or tools.
- **Public API v1.** The [local API](docs/API.md) uses the same loopback binding, per-start password, client identity, schema validation, approval ownership, timeout denial, redaction, and audit path. Host metadata omits credentials (no auth method, key path, password, or passphrase); session reads are read-only and expose the same redacted durable session data. Public approval replies follow the existing attached-client rule and are audited with the answering client.
- **Shared credentials.** The daemon keeps one connection pool and one sudo cache per operator directory, shared by every client of that user. A sudo password entered for one run can be used by another run in the same directory until the daemon stops or reloads that directory. SSH passwords and passphrases are cached the same way. A private server's caches belong to its one process and end with it; use `--no-daemon` or `daemon.use: never` when sharing is not wanted.
- **Its own environment.** The daemon uses its own environment for model API keys and `SSH_AUTH_SOCK`, not the client's.
- **Logs.** `daemon.log` (mode `0600`) records lifecycle events and run ids, redacted; prompts, output, and secrets are not written there.

### Interactive attach

`opsh attach <host> [command]` opens an operator-only PTY. It is not exposed to the model and is not an agent tool, so it cannot be used to bypass risk classification or approval. Treat it as an explicit operator action with the full privileges of the remote user: it is audited with the host, command, duration, and `approvalSource: user`. `Ctrl-]` detaches. Non-interactive terminals are refused.

### Release integrity

Prebuilt binaries are published on GitHub Releases with a `SHA256SUMS` file. The installers, `opsh upgrade`, and the TUI `/upgrade` flow verify that checksum before writing anything, and they run the new binary's `--version` before deleting the previous copy. npm releases are published with provenance from GitHub Actions. The checks defend against a corrupted download, not against a compromised upstream account; review release notes and prefer the official `opsh.dev` installer.

## Known limitations

1. **Classification is not a sandbox.** The read-only check trusts that the remote `PATH` runs the standard tools under their usual names. It also trusts the tools' own configuration: `git`, for example, can run programs named in a repository's `.git/config`. Destructive detection is a list of known commands and text patterns: aliases, variables, custom binaries, interpreters, or an unlisted tool can evade it. Such commands still require approval, but a destructive command can masquerade as modifying. Review destructive-looking commands.
2. **The model sees command output.** Redaction is pattern-based. Secrets that do not look like known patterns may reach the model or transcript. Prefer narrow commands and use `read_file` sparingly.
3. **Prompt injection.** Remote output is untrusted text and may contain instructions aimed at the model. Target and approval rules still apply, but the model may propose misleading steps. Review plans and approvals.
4. **Approval fatigue.** Approving quickly defeats the purpose. `build` asks before every change; do not treat repeated prompts as a formality.
5. **Sudo model (POSIX targets).** `opsh` assumes `sudo -S` accepts a password on stdin. It runs commands through `sh`, so a sudoers rule that allows only specific commands, with or without a password, does not match. Custom prompts, OTP, or hardware tokens may not work. Windows and vendor profiles have no sudo. Process memory can reveal temporarily cached secrets.
6. **SSH agent use.** `opsh` uses the agent socket but does not enable agent forwarding. The security of the agent is the operator's responsibility.
7. **Known-hosts coverage.** Common OpenSSH formats are parsed. Certificate-authority lines are skipped rather than validated; revoked markers cause refusal. Exotic key types and custom verification callbacks are not supported.
8. **Host identity changes on legitimate rebuilds.** Strict mode refuses until the operator verifies the new fingerprint and updates `known_hosts`. That friction is intentional.
9. **Audit integrity.** The log is hash-chained and `opsh audit verify` detects modified or reordered records, but it is not signed and not protected from a local attacker who rewrites the whole chain. Records are flushed to disk per line only with `audit.fsync: true`. Rotate and ship it externally.
10. **Task history and transcripts.** Redacted output is stored in task JSON files up to `app.maxCaptureBytes` per stream; the transcript keeps a smaller head/tail preview. Both may contain sensitive infrastructure details that are not recognized as secrets.
11. **Terminal output.** Control and invisible characters are [made visible](#terminal-output) before display, but look-alike letters, such as a Cyrillic `а` in a Latin name, are not flagged. Escaping also splits emoji built with a zero-width joiner. `opsh attach` is a raw PTY and passes the remote terminal through unchanged by design.
12. **Provider support.** Anthropic, OpenAI (Chat Completions and Responses), Gemini, and OpenAI-compatible endpoints are implemented. Other APIs need a new `LLMProvider` implementation and a security review.
13. **Local inference trust.** A local or remote model server sees the same prompts, host metadata, command text, and redacted output as a hosted provider. If it is untrusted, it can log or leak that data.
14. **Denylist lifetime.** A denied command is remembered for the current process only, under a parsed and whitespace-normalized key. Restarting `opsh` clears it. In the daemon it is remembered per session until the daemon stops. This keeps policy operator-controlled.
15. **No OS sandbox.** Commands run with the remote user's (or sudo's) full privileges. `opsh` does not use containers, seccomp, or least-privilege wrappers on the remote side.
16. **Ordinary runbook variables are not secrets.** Only variables marked [`secret: true`](#runbook-secret-variables) are masked as exact values, and even those can be visible in a remote process list. Ordinary variables are quoted literals (`sh`, PowerShell, or vendor quoting, depending on the target) and may appear in approvals, task history, and audit prompts. Do not put credentials in runbook YAML or `--set` values. Runbooks are sequential procedures, not a state manager or rollback engine.
17. **Egress policy is not a firewall.** It checks destinations that `opsh` can parse from the command line. A client that reads its endpoint from a config file or environment (for example `kubectl`), a command that opens a raw socket, a redirect, or a destination chosen by remote output is not covered. Use host firewall rules, an egress proxy, or network policy for defense in depth.
18. **Plan hashes are evidence, not a contract.** Only the commands listed in the plan dialog are [enforced](#approving-the-commands-of-a-plan); the plan's prose is not. An approved plan is hashed and recorded with subsequent audit entries. Plans are optional: no command or write requires one, including on multi-host targets. `opsh` does not prove that each executed command matches a step in the prose; target containment, the listed commands, and per-command approval are the enforcement points. Treat the prose as a review aid, and review the listed commands as you would a command approval.
19. **Sensitive-read detection is heuristic.** It looks for known secret paths in the command line and in `read_file`. A command that computes a path at runtime, reads a secret through an interpreter, or copies data with an unrecognized tool may not be detected. Redaction is still pattern-based.
20. **The audit lock is advisory and local.** Every opsh process honors `audit.jsonl.lock`, but other programs that write the file do not, and the lock relies on exclusive file creation, which network file systems may not guarantee. A writer that waits more than 15 seconds for a live lock appends without it, and a link that races then fails verification. Keep the audit log on a local disk and ship records to a serialized sink if that matters.
21. **A download is approved by size, not content.** Nothing is read from the host before the approval, so the dialog cannot show a hash. Uploads are bound to the SHA-256 in their dialog, and each file of a directory to the content read for it. Transfer content is copied unchanged and is not redacted; only a text read later with `read_file` is.
22. **The local workspace is not an OS sandbox.** Typed local file tools stay inside the launch directory, subject to approvals for sensitive paths. `run_command` with `scope: "local"` does not: it runs in the workspace directory but with the operator's full user privileges, filesystem, process, network access, and environment variables. Apart from contained local reads, approval is the only gate, and plan mode blocks it. Launch opsh from the project you intend to work on and review local commands as carefully as remote ones.
23. **PowerShell proof is intentionally small.** The Windows classifier accepts one simple read-only cmdlet and rejects pipelines, script blocks, subexpressions, redirection, and many legitimate read-only commands. That is a usability tradeoff, not a complete PowerShell analysis. When it cannot prove a command, it asks.
24. **Vendor profiles are allowlist-first.** IOS and Junos prove only a small read-only `show`/`ping`/`traceroute` grammar; a generic device proves only the operator's `commandAllowlist` prefixes. There is no vendor-specific parser for every platform, and an operator-supplied prefix can be too broad. Configuration output can contain secrets and asks, but operators must still review it. Vendor CLIs are one-shot sessions; paging may require terminal settings outside the tool.
25. **Non-Linux POSIX timeout kill is best-effort.** macOS and FreeBSD lack util-linux `setsid`, so opsh runs the command without a new session and kills the visible process tree. A process that daemonizes into a new process group can escape the kill. Linux keeps the process-group kill guarantee.
26. **Windows elevation is out of scope.** There is no generic non-interactive `runas` over SSH. Use an account with the required privileges, or run an approved command through a configured tool. Windows SFTP also does not preserve POSIX mode/owner metadata, and drive-letter paths under a virtual SFTP root may differ from local Windows paths.

## Reporting

Report suspected vulnerabilities privately to [contact@opsh.dev](mailto:contact@opsh.dev). Do not open a public issue.

Treat it as a security bug if you find a way for the model to execute on a host outside the target set, bypass approval for a modifying or destructive command or a sensitive read, reach a network destination outside the inventory or `safety.egressAllowlist` without approval, recover a sudo/SSH secret from logs, transcripts, or model requests, tamper with the audit chain, or silently accept a changed host key.

Include the opsh version, the affected control, and a minimal reproduction. Never include live credentials, private keys, or real host data.
