# Local API

opsh exposes a loopback-only HTTP and server-sent-events API for scripts, editors, and other local tools. The API runs in the same task server as the TUI and `opsh exec`, so every run uses the same target containment, risk classification, approvals, redaction, audit, and process supervision.

The daemon is a local per-user service. `opsh daemon start` starts it; the TUI and CLI use it automatically when available. See [Daemon](DAEMON.md) for lifecycle and configuration.

## Versioning

- **`apiVersion: 1`** is the public API version, returned by `GET /api/info`.
- **`protocol`** is the internal client/daemon wire version. It is not a public compatibility promise.
- Additive fields and methods remain within v1. Breaking changes require a new API version.
- The bundled client and daemon refuse a mismatched internal `protocol` and ask for a daemon restart. Public clients check `apiVersion`.

## Connection and authentication

The shared daemon writes `~/.local/share/opsh/daemon/daemon.json` with mode `0600`:

```json
{
  "protocol": 4,
  "version": "0.2.6",
  "pid": 1234,
  "url": "http://127.0.0.1:43127",
  "password": "…per-start password…",
  "startedAt": "2026-12-20T12:00:00.000Z"
}
```

Every request uses HTTP Basic with username `opsh` and the registration password. `GET /api/info` needs only the password. Every other request also identifies the client with these headers so the daemon can keep one attachment set across requests:

```text
x-opsh-client-id: a-stable-client-id
x-opsh-client-kind: cli | exec | tui
x-opsh-client-pid: <process id>
x-opsh-client-version: <client version>
```

The daemon binds `127.0.0.1` only. Any process running as the same user can read the registration and authenticate, exactly as it can read `auth.json` or the session files. See [Security model](../SECURITY.md#daemon).

## Typed client

The Node.js client is exported from the existing package as `@opsh-dev/opsh/client`; the package root resolves to the same module. Importing the package never starts the CLI:

```ts
import { connect } from '@opsh-dev/opsh/client';

const client = await connect();
try {
  const hosts = await client.listHosts(process.cwd());
  const target = await client.resolveTarget(process.cwd(), 'tag:web');
  console.log(hosts.map((host) => host.name), target);

  const run = await client.startRun({
    kind: 'prompt',
    prompt: 'Check nginx health on the selected hosts and report findings.',
    cwd: process.cwd(),
    workspaceRoot: process.cwd(),
    targetExpression: 'tag:web',
    mode: 'plan',
    approvals: { kind: 'interactive' },
  });

  const subscription = await client.followRun(run.id, {
    event: (envelope) => {
      if (envelope.event.type === 'assistant-text') process.stdout.write(envelope.event.text);
    },
    interaction: (interaction) => {
      if (interaction.kind !== 'approval') return;
      void client.reply(interaction.id, {
        kind: 'approval',
        decision: { approved: true },
      });
    },
    end: (finalRun, context) => {
      console.log('\nfinished:', finalRun.status);
      void context;
    },
  });

  // subscription.detach() stops receiving; subscription.cancel() stops the run.
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  subscription.detach();
} finally {
  client.close();
}
```

`connect()` reads the running shared daemon registration and checks the public API version. Pass `{ registration }` to connect to a private server or a test daemon.

### Client methods

| Method | Purpose |
| --- | --- |
| `info()` | Daemon version, API version, pid, URL, and active runs. |
| `listHosts(cwd)` | Credential-free host metadata and connection status. |
| `resolveTarget(cwd, expression)` | Resolve a target expression to host names and missing terms. |
| `listSessions()` / `getSession(id)` | Read saved session summaries or one redacted session. |
| `listRuns(filter?)` | List active or finished runs, optionally by `sessionId`. |
| `mcpStatus(cwd, { reconnect? })` | Credential-free configured MCP servers, connection state, discovered tools, and configuration warnings for one directory. `reconnect: true` resets connections before reporting. |
| `startRun(input)` | Start a prompt, direct command, or runbook run. If `targetHosts` is omitted, the client resolves `targetExpression` through the daemon first. |
| `followRun(runId, handlers, options?)` | Attach to a run, replay buffered events, and stream live events. `options.fromSeq` skips earlier events. |
| `reply(interactionId, reply)` | Approve, deny, answer a question, or provide a secret for a pending interaction. |
| `cancelRun(runId)` | Cancel a run and its supervised commands. |
| `close()` | Close the client and detach its streams. |

`startRun` accepts the same request shapes as the TUI:

- `prompt`: an agent task, with optional `workspaceRoot`, `mentions`, `sessionId`, `persistSession`, `modelId`, `effort`, and `context`.
- `direct`: a `/run`-equivalent command on the target set.
- `runbook`: a runbook body (with an optional `rollout`), resolved variables, and optional secret variables. `completedHosts` lists hosts of the target that an earlier rollout finished; they are skipped.

Use `approvals: { kind: 'interactive' }` when a client can answer prompts. Use `approvals: { kind: 'headless', allowModifying, allowDestructive, allowPlan, allowSensitiveRead }` only for unattended runs; unattended interacting prompts are denied after the daemon's `approvalTimeoutMinutes`.

## Headless JSONL contract

`opsh exec --json`, `opsh runbook run --json`, and `opsh daemon follow <run-id> --json` write one JSON object per line to stdout. Diagnostics and prompts stay on stderr, and non-interactive runs fail closed instead of prompting. The schema is versioned independently of the internal daemon protocol:

```ts
type HeadlessRecord =
  | {
      schemaVersion: 1;
      runId: string;
      sessionId: string | null;
      seq: number;
      type: 'started';
      data: { run: RunInfo };
    }
  | {
      schemaVersion: 1;
      runId: string;
      sessionId: string | null;
      seq: number;
      type: 'event';
      data: AgentEvent; // same event shapes as the daemon `event` envelope
    }
  | {
      schemaVersion: 1;
      runId: string;
      sessionId: string | null;
      seq: number;
      type: 'result';
      data: {
        status: 'running' | 'completed' | 'failed' | 'cancelled';
        exitCode: number;
        exitReason: 'completed' | 'failed' | 'cancelled';
        taskId?: string;
        summary: string;
        usage?: { inputTokens: number; outputTokens: number; costUsd: number; cacheReadTokens?: number; cacheWriteTokens?: number };
        error?: string;
      };
    };
```

- `started` uses `seq: 0`; events preserve the daemon run's monotonic `seq`; `result` uses the next sequence number after the last delivered event.
- A `waiting` event marks the time a run waits for an answer: `since` (epoch ms) is present when the wait starts and absent when it ends, and `waitedMs` is the total of the completed waits. `task-end` carries the final `task.waitedMs`.
- The final `task-end` event of a rolling runbook carries `task.rollout` with `done`, `failed`, `allowed`, `partial`, and `notStarted` hosts.
- `opsh exec --detach --json` prints only the `started` record and exits; attach later with `opsh daemon follow <run-id> --json`.
- `opsh runbook run --dry-run --json` prints a single `{ schemaVersion: 1, type: 'dry-run', runbook, target, hosts, steps }` record, plus `rollout: { batches, maxFailures, pause }` for a rolling run. `opsh runbook validate --json` prints `{ schemaVersion: 1, type: 'runbook-validate', ok, runbooks, issues }`.
- Records are redacted with the active configured redaction patterns as a final safety net; the daemon/engine also redacts before events enter the run buffer.
- Exit codes: `0` completed, `1` failed, `130` cancelled. `opsh daemon follow` cancelling on SIGINT detaches with `130` and leaves the run going.
- stdout is reserved for protocol records; use stderr or the structured `error`/`notice` events for diagnostics.

Example consumer:

```bash
opsh exec --target tag:web --json "Check nginx" |
  jq -c 'select(.type == "event" and .data.type == "assistant-text") | .data.text'
```

## HTTP reference

All requests are JSON over loopback HTTP. Authenticate with `Authorization: Basic base64("opsh:<password>")`; for example:

```bash
REG="${XDG_DATA_HOME:-$HOME/.local/share}/opsh/daemon/daemon.json"
URL="$(jq -r .url "$REG")"
AUTH="opsh:$(jq -r .password "$REG")"

curl -s -u "$AUTH" "$URL/api/info" | jq
```

Non-info requests also need the four `x-opsh-client-*` headers shown above.

| Method and path | Request | Result |
| --- | --- | --- |
| `GET /api/info` | — | `DaemonInfo` including `apiVersion`, `protocol`, `pid`, `version`, `url`, `clients`, and active `runs`. |
| `GET /api/hosts?cwd=<dir>` | — | `HostSummary[]`: name, address, port, user, tags, group, configured platform/shell, status, attempt, and redacted error. Credentials are never included. |
| `POST /api/target/resolve` | `{ cwd, expression }` | `{ expression, hosts: string[], missingTerms: string[] }`. |
| `GET /api/sessions` | — | `SessionSummary[]`, newest first. |
| `GET /api/sessions/:sessionId` | — | One redacted `SessionFile`; 404 when missing. |
| `POST /api/mcp/status` | `{ cwd, reconnect? }` | `{ servers: McpServerSummary[], problems, warnings }` without env/header values. `reconnect` resets and reconnects enabled servers first. |
| `POST /api/run` | `RunRequest` | `RunInfo` for the started run. |
| `GET /api/runs?sessionId=&active=true` | — | `RunInfo[]`. |
| `POST /api/run/:runId/attach` | `{ fromSeq? }` | `{ run, events, truncated, interactions, context? }`. Attaches this client to the run and replays events after `fromSeq`. |
| `GET /api/run/:runId/event?fromSeq=` | SSE | `event`, `run-end`, `interaction`, `interaction-resolved`, and `fatal` frames. Also accepts `Last-Event-ID`. |
| `POST /api/run/:runId/detach` | — | Detaches this client from the run; the run continues. |
| `POST /api/run/:runId/cancel` | — | Cancels the run. |
| `POST /api/interaction/:interactionId/reply` | `{ reply }` | `{ accepted: boolean }`. Only clients attached to the run, or otherwise entitled by the server, can answer. |

### Raw run example

```bash
CWD="$PWD"
curl -s -u "$AUTH" \
  -H "x-opsh-client-id: example-cli" \
  -H "x-opsh-client-kind: cli" \
  -H "x-opsh-client-pid: $$" \
  -H "x-opsh-client-version: 0.2.6" \
  -H 'content-type: application/json' \
  -d "{\"cwd\":\"$CWD\",\"expression\":\"all\"}" \
  "$URL/api/target/resolve" | jq
```

An interactive client should call `/api/run/:id/attach`, then open the run SSE stream with `fromSeq` set to the last sequence it received. On `interaction`, answer with `/api/interaction/:id/reply`. The daemon denies an unanswered prompt when no client is attached and the configured timeout passes.

### Approval rules

The public API does not add an approval path:

- A client can answer a prompt only while attached to its run (or while it owns the relevant host action).
- The first valid answer wins; later answers return `accepted: false`.
- Claims such as `forTask` are applied only when the server offered that grant.
- Every answer is audited with the answering client label, for example `cli pid 4242`.
- Headless requests never prompt; their `--allow-*` equivalents are explicit fields in the run request.

## Errors

Errors are JSON with a stable code and a redacted message:

```json
{ "error": { "code": "bad-request", "message": "opsh: invalid run.start parameters at prompt: Required" } }
```

Codes: `bad-request`, `unauthorized`, `protocol-mismatch`, `not-found`, `busy`, `denied`, and `internal`.
