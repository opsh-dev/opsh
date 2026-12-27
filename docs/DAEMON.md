# Daemon

opsh is client–server. The TUI, `opsh exec`, and `opsh runbook run` never execute anything themselves: they send each task to a **task server** over one protocol and render what comes back. The server runs the engine, the SSH connections, the approval gates, and the audit.

There are two kinds of task server, running the same code:

| Server | Lifetime | Use it for |
| --- | --- | --- |
| **Shared daemon** (`opsh daemon start`) | A background process per user, shared by every client. | Tasks that must survive closing the terminal; following or approving a run from another terminal. |
| **Private server** | Started inside one TUI or command and stopped with it. Nobody else can connect. | The default when no daemon runs, and `--no-daemon`: SSH connections and cached sudo passwords end with the process, and the shell's own environment is used. |

While the shared daemon runs, a task survives closing the terminal: reopen the session, or run `opsh daemon follow <run-id>`, to see its output and answer its approvals. Without it, closing the terminal is like quitting: opsh cancels its running tasks, stops their remote commands, and saves the sessions.

## Quick start

```bash
opsh daemon start      # start it in the background
opsh                   # the TUI connects to it automatically
opsh daemon status     # pid, clients, and active runs
opsh daemon stop       # stop it once no run is active
```

The daemon is local and per user. It listens on `127.0.0.1` on an ephemeral port and accepts only clients that present the password from its registration file (HTTP Basic). It never listens on a non-loopback address.

The same server exposes the [public local API](API.md) (`apiVersion: 1`) for scripts and other local tools, with the same authentication, approval, audit, and redaction rules as the TUI.

## How clients use it

| Client | Behavior |
| --- | --- |
| TUI | With `daemon.use: auto` (the default), the TUI uses a running daemon for tasks and host connections, and a private server otherwise. It never starts the daemon. `opsh --no-daemon` always uses a private server. |
| `opsh exec`, `opsh runbook run` | Use a running daemon when one is available, and a private server otherwise. `--daemon` starts the daemon first, `--no-daemon` always uses a private server, and `opsh exec --detach` starts the run in the daemon, prints its id, and exits. `--dry-run` executes nothing and stays in the command. |
| `opsh daemon follow` | Replays a run from the start and streams it live. It can answer the run's approvals unless `--no-input` is given. `Ctrl+C` detaches; the run keeps going. |

When the TUI is connected to the shared daemon, it says so at startup and shows `● daemon` in the header. Quitting the TUI detaches: a running task keeps going in the daemon. Reopen its session, with `opsh --continue`, `opsh --session <id>`, or `/sessions`, to follow it again. Its earlier output is replayed. A replay buffer of 32 MiB is kept per run; when a run exceeds it, the oldest host output is dropped first, and the TUI says so.

If the connection to the daemon drops, the TUI starts a private server for new tasks; a task that was running continues in the daemon. The header shows `◌ reconnecting` while it retries, then `○ daemon lost`.

With a private server, the header shows `○ no daemon`. Quitting the TUI or interrupting the command cancels its tasks and stops their remote commands, as opsh always did.

## Approvals and secrets

Both kinds of server apply the same engine, executor, approval gates, audit, and redaction. Only where the question is shown changes.

- An approval or secret prompt is shown to every client attached to the run: the client that started it, and any client that later attached. The first answer wins; other clients see it close.
- A client that is not attached to a run cannot answer its prompts. Attaching is what grants the right to approve.
- When no client is attached, the prompt waits for `daemon.approvalTimeoutMinutes` (15 by default) and is then **denied**. Nothing is approved by absence. The denial is audited with rule `daemon.unattended-timeout`.
- A client can answer "allow for task" only when the server offered it; the server records what it covers, and the grant ends with the run's task.
- Each answer given through the daemon is audited with `action: "approval"`, the decision, and the answering client (for example `tui pid 4242`).
- `opsh exec` and `opsh runbook run` never prompt. Their `--allow-*` flags decide.
- SSH password, key passphrase, and sudo prompts go to the clients of the run that needs them. Without one, an `opsh exec` run fails them at once and a TUI run waits as for an approval.

## Sessions

A TUI that has a session open owns its file: the daemon sends it the conversation, and the TUI saves it. When no TUI has the session open, for example after you quit while a task runs, the daemon saves the session itself when the task ends. Only one task runs per session at a time; the TUI queues new prompts behind a running task.

`opsh exec --session <id>` reads the session's context and leaves the file unchanged.

## Workspaces and configuration

The daemon keeps one set of services (configuration, project hosts, SSH connections, and audit) per operator directory, keyed by its real path. A project's `opsh.yaml` and project hosts therefore apply to runs started from that project, as they do in-process.

The daemon notices changes to `config.yaml`, `hosts.yaml`, `auth.json`, `opsh.yaml`, and the rules directory before each run and rebuilds that directory's services. A directory with an active run finishes the run on its old services first.

The daemon reads model API keys and `SSH_AUTH_SOCK` from **its own** environment and from `~/.local/share/opsh/auth.json`. A key exported only in the shell where you start the TUI does not reach a daemon started elsewhere. Store keys with `/models` or start the daemon from a shell that has them.

## Commands

```text
opsh daemon start            start the background daemon
opsh daemon stop [--force]   stop it; --force cancels active runs
opsh daemon restart [--wait|--force]
                             stop it and start this opsh version; --wait lets
                             active runs finish first, --force cancels them
opsh daemon status [--json]  show whether it runs, its pid, clients, and active runs
opsh daemon list [--all] [--json]
                             list active runs (--all includes finished ones)
opsh daemon follow <run-id> [--json] [--no-input]
                             replay and stream a run; answer its approvals here
opsh daemon cancel <run-id>  cancel a run
opsh daemon serve            run the daemon in the foreground
```

`opsh daemon status` exits `1` when no daemon is running. `follow` exits like `opsh exec`: `0` completed, `1` failed, `130` cancelled or detached.

## Files

| Path | Contents |
| --- | --- |
| `~/.local/share/opsh/daemon/` | Private directory, mode `0700`, owned by you. |
| `daemon/daemon.json` | Registration: pid, loopback URL, protocol, and the per-start password. Mode `0600`. |
| `daemon/daemon.lock` | Held while the shared daemon starts or runs, so two starts cannot race. Mode `0600`. |
| `daemon/daemon.log` | Redacted lifecycle log of the shared daemon. Mode `0600`, rotated at 5 MiB. |

A private server uses an ephemeral loopback port and writes none of these files.

## Lifecycle

- One daemon runs per data directory. A second `opsh daemon start` reports the running one.
- With no client connected and no active run, the daemon stops after `daemon.idleTimeoutMinutes` (30 by default; `0` disables).
- Finished runs stay listed for `daemon.retainRunsMinutes` (one day by default).
- `opsh daemon stop` refuses while runs are active; `--force` cancels them, waits for their remote commands to be stopped, and then exits. `SIGTERM` behaves like `--force`.
- A client of a different protocol version is refused. `opsh daemon stop` and `opsh daemon restart` still work on that daemon, with the same rules for active runs.

### After an upgrade

A running daemon keeps the old release until it restarts. `opsh upgrade` tells you when that is the case and, in a terminal, offers to restart it. The restart waits for active runs and never cancels them; `Ctrl+C` stops waiting and leaves the old daemon running. Without a terminal nothing is restarted, so a script does it explicitly:

```bash
opsh upgrade && opsh daemon restart --wait
```

`opsh daemon restart` starts the daemon if none is running. While runs are active it refuses unless you pass `--wait` or `--force`. A run that is waiting for an approval counts as active until someone answers or the approval times out.

A restart has two side effects:

- The new daemon takes its environment (API keys, `SSH_AUTH_SOCK`) from the terminal that restarts it.
- SSH connections, passwords, and the sudo cache held by the old daemon are gone. An open TUI loses its connection and uses a private server for new tasks until you restart it.

When the daemon and opsh are different releases with the same protocol, the TUI, `opsh exec`, and `opsh runbook run` use the daemon and warn about the difference.

See [Configuration](CONFIGURATION.md#daemon) for the settings and the [Security model](../SECURITY.md#daemon) for the local trust boundary.
