# Runbooks

A runbook is a saved, parameterized sequence of commands for a target set. It is for procedures you already know and want to repeat without asking the model each time. A command uses the target's language: POSIX `sh`, PowerShell, or a vendor CLI.

A runbook is not a second execution path. Every step still goes through `ToolExecutor` and `ApprovalManager`, so target containment, risk classification, approvals, sudo prompts, timeouts, redaction, audit, and the run journal all apply.

Use a runbook when:

- the same sequence is run regularly (restart a service, rotate a log, check a health endpoint);
- the steps should be reviewed as a unit before anything runs;
- one step needs a narrower host set than the rest;
- the commands should be auditable without an LLM in the loop.

Use `/run` for one command, a session for a conversation, and a configuration-management tool for desired-state automation.

## Files and precedence

Runbooks are YAML files, one runbook per file:

| Layer | Location |
| --- | --- |
| User runbooks | `~/.config/opsh/runbooks/*.yaml` |
| Project runbooks | `<project>/.opsh/runbooks/*.yaml` |

`$XDG_CONFIG_HOME` replaces `~/.config`. A project file overrides a user file with the same id. The id is the filename without `.yaml` or `.yml` and must contain only letters, numbers, dot, underscore, or dash.

Invalid files are skipped by `/runbooks` and `opsh runbook list` with a warning. `opsh runbook run` and `opsh runbook show` report the validation error for the requested file.

## A complete example

`~/.config/opsh/runbooks/restart-nginx.yaml`:

```yaml
version: 2

name: Restart nginx
description: Validate the config, restart nginx, and verify it responds

variables:
  service: nginx
  health_url: http://127.0.0.1/health

steps:
  - name: Validate config
    command: "{{service}} -t"

  - name: Restart service
    command: "systemctl restart {{service}}"
    sudo: true

  - name: Verify service
    command: "systemctl is-active {{service}} && curl -fsS {{health_url}}"
    timeout: 15
```

## Schema

### Top level

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | No | File format version. Missing means `1` (migrated in memory to `2`); a newer version than this opsh supports is refused. |
| `name` | No | Display name. Defaults to the id. |
| `description` | No | One-line summary shown in the runbook preview. The picker lists names only. |
| `variables` | No | Map of variable name to variable settings. |
| `rollout` | No | Run in batches of hosts; see [Rolling runs](#rolling-runs). |
| `steps` | Yes | Non-empty ordered list of steps. |

Unknown keys are rejected. A runbook does not store a target: it runs on the target selected in the session, or the `--target` expression passed to the CLI.

### Variables

A scalar is shorthand for a default value:

```yaml
variables:
  service: nginx
  port: 8080
  debug: false
```

That is equivalent to:

```yaml
variables:
  service:
    default: nginx
  port:
    default: "8080"
  debug:
    default: "false"
```

Strings, numbers, and booleans are converted to strings because variables are literal shell values. Use the object form when you need help text or a required value:

```yaml
variables:
  service: nginx
  environment:
    default: prod
    description: Deployment environment
    required: false
  version:
    required: true
```

An empty value is also a required variable with no default:

```yaml
variables:
  version:
```

| Field | Meaning |
| --- | --- |
| scalar | Shorthand for `default: <value>`. Never required. |
| `default` | Value used when no override is supplied. |
| `description` | Operator-facing help. |
| `required` | Defaults to `true` when there is no default, `false` otherwise. A required variable without a value fails before anything runs. |

### Secret variables

Variables can be marked `secret: true` and resolved from an environment variable, a hidden prompt, or a local password-manager command:

```yaml
variables:
  db_password:
    secret: true
    source: env
    env: OPSH_DB_PASSWORD
    description: Database password

  api_token:
    secret: true
    source: prompt
    description: API token

  vault_secret:
    secret: true
    source: command
    command: ["op", "read", "op://prod/db/password"]
```

| Field | Meaning |
| --- | --- |
| `secret` | Must be `true` to use a secret source. Secret variables cannot have a `default` and are always required. |
| `source` | `env`, `prompt`, or `command`. |
| `env` | Environment variable name when `source: env`. Read from the invoking TUI or CLI process, not the daemon's environment. |
| `command` | Non-empty argv array when `source: command`. It runs locally without a shell, has a 10-second timeout, and its trimmed stdout becomes the value. |

Secret values are resolved on the invoking client before the run starts, then carried separately to the task server. They are never written to runbooks, sessions, task history, audit entries, transcripts, or approval dialogs. The runbook preview shows each secret's source and description, not its value, and step commands show secret placeholders masked.

`source: prompt` uses the TUI's hidden secret dialog; headless CLI runs fail closed. `source: command` shows the exact argv in the runbook preview and asks for interactive confirmation in the TUI; headless CLI runs require the explicit `--allow-secret-command` flag. `source: env` works in headless runs when the variable is set in the invoking process. `--set name=value` and the visible Variables field reject secret variable names. `runbook validate` and `runbook run --dry-run` do not resolve secret sources.

Secrets substituted into shell commands can still be visible in a remote process list; prefer providers that read credentials from the environment or a file when that matters.

Variables are **literal values**. They are quoted for the target's shell language before substitution. A POSIX target uses single quotes:

```yaml
command: "systemctl restart {{service}}"   # becomes: systemctl restart 'nginx'
```

A PowerShell target uses a single-quoted string with doubled quotes. A vendor target uses double quotes and rejects embedded quotes or backslashes. Do not wrap a placeholder in quotes yourself. Newlines and NUL bytes are rejected.

Only declared placeholders are replaced. Other `{{...}}` text is left alone, so a command that contains a Helm template such as `{{ .Values.image }}` is not modified unless it also declares a variable with that exact simple name.

### Steps

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | Yes | Short label shown in the preview and transcript. |
| `command` | Yes | Shell command with optional `{{variable}}` placeholders. |
| `hosts` | No | Target expression that narrows the current target. It cannot add hosts. |
| `sudo` | No | Run through sudo. This prompts for the sudo password once per host, and only on hosts that need one; the risk is that of the command itself. |
| `timeout` | No | Timeout in seconds. The configured timeout ceiling still applies. |
| `when` | No | Run the step based on the previous step's result on the same host: `always` (default), `success`, or `failure`. |
| `on_failure` | No | What to do when the step fails: `stop` (default) or `continue`. |

Steps run sequentially, in file order.

`when` is evaluated per host against the previous step's outcome on that host. `success` runs only on hosts where the previous step succeeded and `failure` only on hosts where it failed; a host that was not in the previous step, or whose previous step was skipped, matches neither. If no hosts remain, the step is skipped without running a command and is listed as skipped in the run summary. `on_failure: continue` runs the remaining steps after a failed step, but the overall run is still marked failed if any executed step failed. A failure-handling step with `when: failure` only runs when the preceding step has `on_failure: continue`; otherwise the run stops at the failed step.

Runbook format version `1` files that use `continueOnError: true` are migrated in memory to `on_failure: continue`; `continueOnError: false` becomes the default `stop`. Explicit version `2` files reject `continueOnError`.

## Rolling runs

By default every step runs on all target hosts at once. A `rollout` runs the whole runbook on one batch of hosts before the next batch starts, so a bad change stops at the first few hosts:

```yaml
rollout:
  batches: [1, 25%]    # one host first, then 25% of the target at a time
  max_failures: 0
  pause: 30

steps:
  - name: Restart service
    command: systemctl restart nginx
    sudo: true

  - name: Verify service
    command: curl -fsS http://127.0.0.1/health
```

| Field | Required | Meaning |
| --- | --- | --- |
| `batches` | Yes | Batch sizes in order, as host counts or percentages of the whole target (rounded up). The last size repeats until every host is done. |
| `max_failures` | No | Stop when more hosts than this fail. Defaults to `0`: the first failed host stops the rollout. |
| `pause` | No | Seconds to wait between batches. |

From the CLI, `--batch 1,25%`, `--max-failures 2`, and `--pause 30` set or override these values; `--batch 100%` runs everything in one batch. `--dry-run` and the **Run runbook?** dialog list the hosts of each batch.

End the runbook with a step that verifies the host. There is no separate health check: a batch is good when its steps succeed.

- **A failed host drops out.** It runs no further steps, and the rest of its batch continues while the number of failed hosts is within `max_failures`. Above it, no other step or batch starts; a command already running in that step finishes on its other hosts, unless `app.failFast` is on; hosts it cancels count as failed.
- **Unreachable hosts count as failed.** So does a host whose command timed out. opsh reconnects a batch's hosts before it starts.
- **`on_failure: continue`** failures do not count towards the limit and the host stays in, but the run is still marked failed.
- **A refused command stops the rollout**, whatever the limit, because no other batch could run it either.
- A step's `hosts` runs in the batches that contain those hosts, not once for the whole run. Keep a step that must run before everything else, such as a database migration, in its own runbook.

In the TUI, opsh asks **Continue rollout?** once, after the first batch. `opsh runbook run` never asks.

### Resuming

The summary lists the hosts that are done, failed, stopped partway, and not started, with the command that finishes the rest:

```bash
opsh runbook run deploy --resume task_20260102030405_1a2b3c4d --allow-modifying
```

A resumed run skips the hosts that are done and runs the others **from the first step**, so steps should be safe to repeat. It keeps the target, variables, and rollout settings of the earlier run; `--set`, `--batch`, `--max-failures`, and `--pause` override them. Approvals, `--mode`, and `--allow-*` flags are never carried over, and secret variables are resolved again. Always use the id of the latest attempt, because it also knows the hosts finished by earlier ones. `--resume latest` finds it for you.

opsh saves the progress before and after every batch, so a run can also be resumed when opsh crashed, was killed, or lost power. The batch it was working on counts as stopped partway. A run whose process is still alive cannot be resumed.

A command that was running at that moment may still be running on its host. Resuming names such commands, with the `opsh runs kill` command that stops each one, but does not wait for them. Check first with `--dry-run`:

```bash
opsh runbook run deploy --resume latest --dry-run
```

Resume is refused when the runbook's steps or variables changed, or when a host of the target is no longer in the inventory. A variable whose saved value was redacted must be passed again with `--set`.

## Targets

Runbooks have no top-level target. They execute on the target set selected in the session, or the `--target` expression passed to `opsh runbook run`. The operator's selection is the single source of truth, so inventory changes cannot silently expand a saved procedure.

A run is refused when the target set mixes platform families (POSIX, Windows, vendor): the same command cannot be correct in more than one language. Split the runbook by family. A PowerShell runbook uses cmdlets; a vendor runbook uses the device CLI and may need `commandAllowlist` prefixes in the host inventory to run read-only steps without approval.

Hosts with `platform: auto` are detected after connecting and before steps are classified. A runbook is refused until every target in the set has a resolved platform; an unresolved auto host never falls back to Linux.

A step can narrow that target with its own `hosts` expression:

```yaml
steps:
  - name: Restart web tier
    hosts: tag:web
    command: systemctl restart nginx

  - name: Check database
    hosts: tag:db
    command: pg_isready
```

The step expression must resolve to a subset of the current target. It cannot add hosts, and a run is refused before any command executes if a step selects hosts outside the current target.

From the TUI, select the target with `/target` or the sidebar first. From the CLI, `--target` is required:

```bash
opsh runbook run restart-nginx --target 'tag:web AND NOT tag:staging'
```

If you have an older runbook with a top-level `target:`, remove that line and select the target for each run. The file is rejected with a migration message until it is removed.

## Running from the TUI

Type `/runbooks` and choose a runbook by name. The run uses the session's current target, so select it with `/target` or the sidebar first. In the runbook picker, press `Ctrl+D` twice within two seconds to delete the selected runbook's effective file; the picker stays open. If a project runbook shadows a user runbook with the same id, deleting removes the project file and the user runbook becomes effective. The full description and resolved commands appear in the **Run runbook?** preview. If the runbook declares variables, a **Variables** field opens:

```text
service=nginx health_url="http://127.0.0.1/health"
```

Leave the field empty to use the declared defaults. Values with spaces must be quoted. Required variables without defaults are listed as a warning and must be supplied.

Before the first step, a **Run runbook?** dialog shows every resolved command, its risk, and its host set. Approve it to start. Each modifying or destructive command still goes through the normal approval dialog; a routine change can be allowed for the rest of the run. In a [rolling run](#rolling-runs), approving this dialog also lets the ordinary changes it lists run once on each host, so you are not asked again in every batch; the dialog names the steps that still ask. `Esc` twice or `/stop` cancels the run and in-flight commands.

During the run:

- each step appears as a normal tool block with per-host output;
- `Ctrl+O` expands or collapses the turn's execution trace;
- the final summary lists step outcomes and the failing step, when there is one.

`plan` mode is a hard ceiling. A runbook that contains any modifying or destructive step is refused as a whole before its first step, rather than partially executing its read-only prefix. A runbook containing only read-only steps can run in `plan` mode.

## Saving a session turn as a runbook

Right-click a prompt in the TUI and choose **Save as runbook**. The draft is built from successful remote `run_command` actions in that stored turn, in order. The option is hidden when the turn has none, for example when it only read files, only ran local commands, or every command failed:

- unsupported actions (file writes, edits, transfers, and other tools) are skipped and listed in the review;
- local commands are skipped, because runbook steps run on the target hosts; a command on an inventory host named `local` is skipped too;
- failed or partially failed commands are skipped rather than guessed at;
- host narrowing is preserved when a command ran on a subset of the turn's target hosts;
- `sudo` and `timeout` are preserved when recorded;
- commands are already redacted; any `[REDACTED]` or `{{placeholder}}` text is flagged for review and shown as a YAML warning comment;
- no target, output, reasoning, plan, or transcript text is copied into the runbook.

Choose **User runbooks** or **Project runbooks**, enter the runbook id and name, then review the generated YAML in the **Save runbook?** dialog. Press `e` to edit the YAML inline; invalid YAML is rejected with the validation error and reopened for editing. Approving validates the document with the same loader as `runbook validate`, writes it atomically with mode `0600`, and refreshes the runbook list. If the file already exists, the dialog becomes **Overwrite runbook?** and requires explicit approval. A warning is also shown when the same id exists in the other layer, because project runbooks take precedence over user runbooks.

## Running from the CLI

```bash
opsh runbook list
opsh runbook show restart-nginx
opsh runbook validate
opsh runbook validate restart-nginx
opsh runbook validate --json
opsh runbook run restart-nginx --target tag:web
opsh runbook run restart-nginx --target tag:web --set service=nginx
opsh runbook run restart-nginx --target tag:web --set service=nginx --set health_url=http://127.0.0.1/health
opsh runbook run restart-nginx --target tag:web --dry-run
opsh runbook run restart-nginx --target tag:web --batch 1,25% --max-failures 2
opsh runbook run restart-nginx --resume task_20260102030405_1a2b3c4d
opsh runbook run rotate-secret --target tag:web --allow-secret-command
```

`opsh runbook validate` checks every runbook file under both directories. With an id, it checks the effective file — the project copy when one exists, otherwise the user copy, matching `opsh runbook run`. It verifies the schema, variable declarations and defaults, and step fields, but does not connect to hosts or resolve `hosts` expressions; use `runbook run --dry-run` for resolved commands and risks.

Validation exits `0` when everything is valid and `1` when any file is invalid or the requested id is missing. Invalid files are already skipped by `/runbooks` and `opsh runbook list` with a warning; `validate` reports the same errors explicitly for editors and CI. `--json` emits one object with `ok`, the valid `runbooks`, and the invalid `issues`.

`--set` takes one assignment per flag, so shell quoting preserves spaces in a value:

```bash
opsh runbook run deploy --target tag:web --set "message=hello world"
```

`--dry-run` resolves variables and the target, classifies every step, and prints the commands and risks without executing. It does not connect when every target has a concrete platform. If the target set contains `platform: auto`, dry-run connects to detect the platform first, because the command language and risk depend on it; a failed detection refuses the dry-run. `--target` is required for every `runbook run` invocation except `--resume`.

`opsh runbook run` is non-interactive and fails closed, like `opsh exec`:

| Flag | Approves |
| --- | --- |
| `--allow-modifying` | Modifying commands. |
| `--allow-destructive` | Destructive commands and writes to critical paths. |
| `--allow-sensitive-read` | Reads of private keys, credentials, and process secrets. |
| `--allow-secret-command` | Run local `source: command` secret-source commands declared by the runbook. |
| `--mode plan` | Read-only mode; change runbooks are refused. |

Sudo password, SSH password, and `source: prompt` secret prompts fail instead of waiting in headless CLI runs. Sudo steps work there on hosts with passwordless sudo. A configured `plan` profile remains a hard lock. `--json` emits agent events and a final result as JSON lines. Exit status is `0` for completed, `1` for failed, and `130` for cancelled.

## Safety and audit

Every step is a normal opsh command:

- target containment is enforced by `ToolExecutor`, not by the runbook file;
- the risk classifier is authoritative; a runbook cannot lower a command's risk;
- command approvals, writes, and sudo prompts use the active mode;
- output and commands are redacted before transcripts, task history, and audit entries;
- resolved secret variables are masked as exact values in every display, persistence, and audit path;
- each step writes the normal audit line and run-journal record;
- the runbook turn is recorded in the session context and task history.

Do not put secrets in runbook YAML or ordinary variable values. Redaction of those is pattern-based and may not recognize every secret. Use secret variables, interactive SSH and sudo prompts, or have the command read a secret from a protected file on the host.

## Limitations

- Steps and batches are sequential: no parallel groups, loops, or dependency graph. The only condition is `when`, based on the previous step's result on the same host.
- No desired-state management and no automatic idempotency. A restart step runs every time.
- After a crash, resuming repeats the whole interrupted batch, also on hosts that had finished their steps. Without Linux process start times, on macOS and Windows, a run also counts as alive when another program reused its process id; use `--target` with the remaining hosts then.
- No rollback engine. File writes keep their normal `.opsh.bak` behavior, but runbooks do not coordinate multi-step rollback.
- Variables are literal shell values. If a command needs a variable to be a command fragment or a list of options, keep that fixed in the runbook.
- A step has one command. Use a pipeline when the output needs shaping; do not join independent steps with `;`.
- Ordinary variables are not secret. Use a [secret variable](#secret-variables) for credentials; its value can still be visible in a remote process list.
