# Hosts and targets

Host inventory lives in `~/.config/opsh/hosts.yaml`. It contains connection metadata only; passwords and passphrases are never stored there.

`version` is the file format version; a missing version is read as `1`, and a newer version than this opsh supports is refused. See [file format versions](CONFIGURATION.md#file-format-versions).

## Host file

```yaml
version: 1
groups: [eu-west, staging]   # optional; keeps empty groups and fixes their order
hosts:
  - name: web-01
    address: 10.20.0.11
    port: 22
    user: deploy
    auth:
      type: key
      keyPath: ~/.ssh/id_ed25519
      # passphraseEnv: OPSH_WEB_KEY_PASSPHRASE   # optional, memory only
    tags: [web, prod]
    group: eu-west
    # connect: eager
    # platform: auto               # default for new hosts; detected on connect
    # shell: sh                    # optional override; defaults from the platform

  - name: win-dc-01
    address: 10.20.0.30
    user: administrator
    auth:
      type: key
      keyPath: ~/.ssh/id_ed25519
    platform: windows
    shell: powershell
    tags: [windows, dc]

  - name: edge-router
    address: 10.20.9.1
    user: ops
    auth:
      type: key
      keyPath: ~/.ssh/id_ed25519
    platform: ios
    shell: vendor
    commandAllowlist: [show version, show ip interface brief]
    tags: [network]

  - name: bastion
    address: bastion.example.com
    user: ops
    auth:
      type: agent
    tags: [infra]
    group: eu-west

  - name: behind-jump
    address: 10.20.1.5
    user: deploy
    auth:
      type: agent
    proxyJump: bastion

  - name: ssm-app
    address: i-0123456789abcdef0
    user: ec2-user
    auth:
      type: key
      keyPath: ~/.ssh/id_ed25519
    proxyCommand: aws ssm start-session --target %h --document-name AWS-StartSSHSession --parameters portNumber=%p
    hostKeyAlias: app-prod
```

Fields:

| Field | Required | Notes |
| --- | --- | --- |
| `groups` | no | Ordered group names for the sidebar; keeps empty groups. |
| `name` | yes | Unique name used by targets, commands, and audit entries. |
| `address` | yes | Host name or IP address. |
| `port` | no | Defaults to `22`. |
| `user` | yes | SSH user. |
| `auth` | yes | See authentication below. |
| `proxyJump` | no | Configured host name, `user@address:port`, or a comma-separated chain. |
| `proxyCommand` | no | Local command that carries the connection. Not together with `proxyJump`. See [proxy commands](#proxy-commands). |
| `hostKeyAlias` | no | Name to look up in `known_hosts` instead of the address and port. See [host keys](#host-keys). |
| `tags` | no | List of strings used by `tag:` targets. |
| `group` | no | Group name used by `group:` targets. |
| `connect` | no | `eager` or `lazy`; overrides `app.connectMode` for this host. |
| `platform` | no | Remote OS: `auto` (new-host default), `linux`, `darwin`, `freebsd`, `windows`, `esxi`, `ios`, `junos`, or `generic`. An omitted platform keeps the historical Linux default. |
| `shell` | no | Command language: `sh`, `bash`, `powershell`, `cmd`, or `vendor`. Defaults from the detected platform; set it only to override an unusual login shell. `cmd` is accepted but fails closed until it has a classifier. |
| `commandAllowlist` | no | Vendor profiles only: literal command prefixes the operator declares read-only. Everything else asks. |

## Target platforms

opsh does not assume every target is Linux. A host's `platform` and `shell` select the execution wrapper, the risk classifier, the file tools, and the privilege model:

| `platform` | Default shell | Behavior |
| --- | --- | --- |
| `auto` | detected | Probe the host after connecting. The detected platform selects the default shell and profile. Detection never falls back to Linux. |
| `linux` | `sh` | POSIX classifier, `sudo`, POSIX file metadata, process-group timeout kill. |
| `darwin` | `sh` | POSIX classifier with macOS-specific read-only commands. `sudo` works. Without util-linux `setsid`, timeout kill uses a child-process fallback. |
| `freebsd` | `sh` | POSIX classifier with BSD account-file rules and the same `setsid` fallback. |
| `windows` | `powershell` | PowerShell classifier; commands run through `powershell.exe -EncodedCommand`. No `sudo`; SFTP file tools with no POSIX mode/owner preservation. |
| `esxi` | `sh` | POSIX classifier plus read-only `esxcli` and `vim-cmd` checks. No `sudo`. |
| `ios` | `vendor` | Read-only `show`, `dir`, `more`, `ping`, `traceroute`, and terminal-size commands. Configuration commands ask or are refused. |
| `junos` | `vendor` | Read-only `show` and `monitor traffic` commands. `configure`, `set`, `delete`, `commit`, and rollback are refused without approval. |
| `generic` | `vendor` | Only `commandAllowlist` prefixes are proven read-only; everything else asks. |

Rules that apply to every non-Linux profile:

- A single `run_command` cannot mix platform families (POSIX, Windows, vendor). Split the work by family; the engine refuses the whole call with a clear error.
- An explicit `shell` overrides the platform default. `shell: cmd` has no classifier yet, so execution is blocked rather than guessed.
- `commandAllowlist` is a literal prefix list for vendor profiles: `show version` allows `show version` and `show version ...`, not `show version2`.
- Configuration output on IOS and Junos (`show running-config`, `show startup-config`, `show configuration`) asks before it reaches the model because it can contain secrets.
- Runbooks refuse a target set that mixes platform families. Steps still narrow hosts within that family.

### Auto-detection

`platform: auto` is the default for new and imported hosts. opsh probes the host after it connects and before the first task uses it. The probe is fixed and read-only; it is recorded in the audit log with `rule: platform.auto`.

- A successful detection fills the platform for the session and derives the default shell. It is not written back to `hosts.yaml`; run `opsh hosts detect <name> --write` or edit the host to persist it.
- A detected platform can still be overridden with an explicit `shell`.
- Vendor devices are not guessed: if detection cannot identify IOS, Junos, or a generic device, set `platform` explicitly.
- If detection fails, the host stays unresolved. Remote commands and file tools are blocked for it, and a runbook that includes it is refused. opsh never falls back to Linux when `platform: auto` was requested.
- Hosts with no `platform` field keep the historical Linux behavior. Existing inventories do not start probing until you set `platform: auto` explicitly.

## Authentication

| `auth.type` | Behavior |
| --- | --- |
| `agent` | Uses `$SSH_AUTH_SOCK`. |
| `key` | Reads `keyPath` at connection time. Encrypted keys prompt for a passphrase; it stays in memory. |
| `password` | Prompts on demand. No password field exists in the schema. |
| `keyboard-interactive` | Prompts for the password, then shows any other question the server asks. |

When a server asks for something else during login, such as a one-time code, opsh shows its question in the hidden prompt and sends your answer. This works with `keyboard-interactive`, and with `agent` or `key` when the server wants a second factor after accepting the key. An `agent` host refuses password questions; use `key` or `keyboard-interactive` when the server wants a password as well. Answers are never cached, so a reconnect asks again. The connection timeout pauses while you type, but the server's own login time limit still applies. Headless runs fail instead of asking.

Disconnecting a host closes its open login prompt. Stopping a task does the same, unless another task is waiting for that connection.

Optional `passphraseEnv` names an environment variable containing a key passphrase. The value is read from memory at connection time and is never written to disk.

## Import from `~/.ssh/config`

On first launch, `opsh` imports concrete hosts from `~/.ssh/config`. You can re-run the import:

```bash
opsh hosts import
opsh hosts import --update
```

- `hosts import` adds missing hosts; existing entries are left alone.
- `hosts import --update` replaces an existing host's connection fields with values from `~/.ssh/config`, and keeps everything else: tags, group, `connect`, `platform`, `shell`, and `commandAllowlist`. SSH config has no equivalent for those fields, and resetting them would silently change target sets or the target's command language.
- Wildcard `Host` blocks are not imported as hosts, but their options still apply as defaults to matching entries (for example, a trailing `Host *` block). Add wildcard hosts explicitly to `hosts.yaml` if you need them.
- `Match` blocks apply as in OpenSSH when they use only `all`, `host`, `originalhost`, `user`, and `localuser`, also negated with `!`. `host` and `user` test the `HostName` and `User` set above the block, so `Match host web` does not match an alias `web` with another `HostName`. A block with any other condition is skipped with a warning that names it; `Match exec` never runs its command. `Match` blocks do not add hosts of their own.
- `Include` files are read in place, with the same rules as OpenSSH: `*`, `?`, and `[...]` wildcards, several paths on one line, `~`, and relative paths starting at `~/.ssh`. An `Include` inside a `Host` or `Match` block applies only where that block does. Missing files are ignored; files that cannot be read, include themselves, or use `%` tokens or `${VAR}` in the path are skipped with a warning.
- `ProxyJump` keeps every hop with its user and port, for example `ops@b1:2222,b2`. A hop that names a host in the inventory uses that host's settings; a user or port in the hop overrides them. If an earlier opsh version imported a shortened value, run `opsh hosts import --update`.
- `HostName` expands `%h`, and `IdentityFile` expands `%d`, `%h`, `%n`, `%p`, `%r`, and `%u`. A host in opsh has one key: the first `IdentityFile` that exists is used, with a warning when there are several. `IdentityFile none` adds no key, and a host without any key uses the agent.
- `ProxyCommand` is imported as it is written, and `HostKeyAlias` too. Hosts imported by an earlier opsh version connect directly until you run `opsh hosts import --update`. When a host sets both `ProxyJump` and `ProxyCommand`, the first one read counts, as in OpenSSH.
- Values follow OpenSSH's first-match rule: the first value found while reading the file wins. Put specific `Host` entries before general `Host *` defaults, or override the value in the specific entry.
- Newly imported hosts are marked `platform: auto`, so opsh detects their platform when they connect. Edit `platform`/`shell` if you prefer a fixed profile, or run `opsh hosts detect <name> --write`.

### Proxy commands

`proxyCommand` runs a command on this machine and speaks SSH over its standard input and output, like OpenSSH's `ProxyCommand`. Use it for AWS Session Manager, `cloudflared`, SOCKS or HTTP proxies, and similar tools. Prefer `proxyJump` for a plain SSH bastion.

- `%h`, `%p`, `%r`, and `%n` become the host's address, port, user, and name; `%%` is a percent sign. A value with spaces or shell characters is refused instead of being placed in the command.
- The command runs in your `$SHELL` (`cmd.exe` on Windows), in your home directory, with the environment of opsh. With the [background daemon](DAEMON.md) that is the daemon's environment, so start the daemon from a shell that has, for example, `AWS_PROFILE`.
- It has no terminal, so it cannot ask questions. Log in to the tool first, for example with `aws sso login`. If it fails, its error output is shown with the connection error.
- opsh starts it on each connection attempt and ends it, with the processes it started, when the connection closes.
- When a `proxyJump` chain is used, only the first hop's `proxyCommand` runs; the other hops are reached through it.
- Only `hosts.yaml` can set `proxyCommand` and `hostKeyAlias`. A project `opsh.yaml` that sets either is refused.

Other host commands:

```bash
opsh hosts list
opsh hosts add --name web-01 --address 10.0.0.11 --user deploy --key ~/.ssh/id_ed25519 --tags web,prod
opsh hosts detect web-01
opsh hosts detect web-01 --write
opsh hosts add --name win-dc-01 --address 10.0.0.30 --user administrator --key ~/.ssh/id_ed25519 --platform windows --shell powershell --tags windows,dc
opsh hosts add --name edge-router --address 10.0.0.1 --user ops --key ~/.ssh/id_ed25519 --platform ios --allow-command "show version,show ip interface brief"
opsh hosts add --name web-02 --address web-02.internal --user deploy --proxy-command "nc -X 5 -x proxy:1080 %h %p" --host-key-alias web-02
opsh hosts remove web-01
```

When `hosts add` updates an existing host, omitted `--platform`, `--shell`, and `--allow-command` values keep that host's current target metadata. Specifying a new `--platform` resets the shell to that platform's default unless `--shell` is also given.

`opsh hosts detect <name>` connects and runs fixed, read-only probes (`uname -s`, `cmd /c ver`, and the PowerShell OS platform value) through a raw SSH channel, then prints the `platform` and `shell` to set. `--write` stores the detected platform in `hosts.yaml`. It is operator-initiated, never an agent tool, and detection is recorded in the audit log. It intentionally does not guess IOS/Junos: those still need an explicit `platform`. It also cannot bypass password/key prompts, so use key or agent auth for non-interactive detection.

Project-local `hosts:` entries in `./opsh.yaml` are merged over `hosts.yaml` by name; the project entry wins. It is never written to `hosts.yaml`: the TUI cannot edit a project host, and moving one to another group or deleting it lasts until opsh restarts. An entry of your own that a project host replaces stays in `hosts.yaml` unchanged.

## Editing hosts

Use `a`, `e`, and `d` in the sidebar to add, edit, and delete hosts. Editing updates the host in place: the row keeps its position and the sidebar selection stays on the same host, including when the name changes. Renaming a host that is in the current target set keeps it targeted under its new name. Existing connections for that host are closed so the new configuration is used next time.

In the host form, the `auth` field is a selector rather than a free-text field. Focus it with `↑`/`↓` or `Tab`, then use `←`/`→` or click an option to choose `agent`, `key`, `password`, or `keyboard-interactive`. Typing into `auth` is ignored; use the arrow keys or the choices. `agent` uses keys already loaded in `ssh-agent`, `key` reads a private key file, `password` prompts for the account password at connect time, and `keyboard-interactive` prompts for OTP/MFA challenges. Password and keyboard-interactive secrets are never stored.

`platform` and `shell` are selectors too, with `←`/`→` cycling their values or clickable choices. New hosts start on `platform: auto`; the shell field is hidden and derived when the host connects. Choosing a concrete platform reveals the shell field, which follows that platform's default until you override it. `allow commands` appears only for `ios`, `junos`, and `generic` hosts; it takes a comma-separated list of literal read-only prefixes.

`key path` is shown and navigable only when `auth` is `key`. It disappears for the other auth methods, and field navigation skips it automatically.

When `key path` is focused, opsh offers the private keys it finds under `~/.ssh`. Use `↑`/`↓` or click one to choose it, or type a custom path. Selecting `key` auth with an empty key path pre-fills the first detected key.

The form shows only the fields and their values; there is no per-field description row. Use `←`/`→` or click a choice for `auth`, `platform`, or `shell`, and `↑`/`↓` or click a choice for `key path`.

The list follows the configured order: `hosts.yaml` order, with project `opsh.yaml` entries merged in by name. `opsh` does not alphabetically sort hosts, so a deliberate order (for example a primary host first) is preserved. Group headings follow the `groups` list first; any group only present on a host is appended, and `ungrouped` is always last. Groups persist even when they have no hosts.

## Groups

`groups:` in `hosts.yaml` stores the group order and groups that are currently empty. A host belongs to its explicit `group`, otherwise to its first tag, otherwise to `ungrouped`.

In the sidebar:

- Right-click a group heading for `Add host`, `Rename`, `Delete`, and `Move up` / `Move down` where the group can move.
- Right-click empty sidebar space for `Add host` (`a`) and `New group` (`n`).
- Keyboard: `g` opens the group picker (rename, delete, move up/down), `m` moves the selected host to another group, and `n` creates a group.
- Drag a host row onto a group heading, or onto a host in another group, to move it. Dropping onto `ungrouped` clears the explicit group and a first tag matching that group.
- Drag a group heading onto another group heading: dragging down places it after that group, dragging up places it before it. Drop it on `ungrouped` or the empty space below the list to move it last. An accent line marks the insertion point while dragging.
- Renaming updates every member host and persists the new name. Deleting clears the group assignment, removes a matching first tag so the group does not reappear, and leaves the hosts themselves intact.

## Host keys

`ssh.hostKeyPolicy` defaults to `strict`:

- `strict` — unknown and changed keys are refused.
- `accept-new` — a first-seen key is appended to `known_hosts`; a **changed** key is still refused.

With `hostKeyAlias`, the key is checked and recorded under that name, without a port, as OpenSSH does. This suits addresses that change or are shared, such as a forwarded port on `127.0.0.1`.

Changes to `known_hosts` apply to the next connection attempt; no restart is needed. A mismatch is shown in the sidebar and connection error text. `opsh` never silently accepts a changed host key.

## Target expressions

The target set controls every tool call. Select hosts in the sidebar with `Space`, or run `/target` and choose hosts, tags, and groups from the picker. With no host selected, a prompt runs as a local-only task using the launch workspace; `/run` and runbooks still require a target. For a boolean expression, press `Tab` (or `e`) in the picker to focus the expression field:

```text
web-01
web-01,web-02,db-01
tag:web
tag:web AND NOT tag:staging
group:eu-west
(tag:web OR tag:db) AND group:prod
name:web-*
all
```

Supported terms:

| Term | Matches |
| --- | --- |
| `name` | Exact host name. |
| `name:web-*` / `host:web-*` | Host name glob (`*` and `?`). |
| `tag:web` | Any host tag matching the glob. |
| `group:eu-west` | Host group matching the glob. |
| `all` | Every configured host. |

Operators: `AND`, `OR`, `NOT`, parentheses, comma-separated unions, and quoted terms. When a target expression contains an unknown term, it is reported as missing rather than silently ignored.

Disconnected hosts stay in the target set and appear as `skipped` results. They are never silently replaced by other hosts.

## Connection behavior

- `connectMode: lazy` connects target hosts on first use; `eager` connects at startup.
- Reconnect uses exponential backoff: `min(maxDelayMs, initialDelayMs * 2^(attempt - 1))`.
- A manual disconnect prevents stale reconnect timers from resurrecting the session.
- Auth failures and host-key mismatches are surfaced and are not retried blindly.
