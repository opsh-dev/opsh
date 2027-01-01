# Architecture

`opsh` is a terminal operator assistant with a deliberate safety boundary between an LLM and real remote hosts. Implementation details live next to the code; this document describes the shape of the system.

## Goals

- Make multi-host operations convenient without letting a model silently expand scope.
- Put every command through one target, risk, approval, timeout, redaction, and audit path.
- Keep the engine usable without the TUI so it can be tested with a scripted model.
- Prefer explicit configuration over hard-coded provider or model names.

Non-goals: a shell sandbox, full shell-language semantic analysis, or protection from a compromised local account.

## Stack

- **TypeScript on Node.js 26.4+.** One language for the SSH engine, provider clients, CLI, and tests.
- **`ssh2`.** Explicit host-key verification, concurrent channels, jump-host forwarding, keepalives, keyboard-interactive prompts, and programmatic timeouts. No parsing of OpenSSH stderr or terminal prompts.
- **OpenTUI.** React components over OpenTUI's native cell renderer for the transcript, sidebar, approvals, host forms, and inline plan editor. The TUI runs in the terminal's alternate screen. Rendering lives in `src/ui/`; the engine imports no UI modules.
- **Provider interface.** Anthropic, OpenAI-compatible, OpenAI Responses, and Gemini implementations cover hosted and local endpoints. A registry resolves model ids, key environment variables, base URLs, pricing, and the active selection. Tests use `MockLLMProvider`.

## Layers

```text
CLI (src/cli.ts → src/cli/commands/)
  ├─ subcommands: hosts import/list/add/remove, models list/use/remove,
  │               sessions list/export/remove, runs list/show/kill,
  │               runbook list/show/validate/run, exec, attach, audit tail/verify,
  │               config validate, daemon start/stop/status/list/follow/cancel/serve
  ├─ protocol/  HTTP API types, SSE framing, schemas, registration, health,
  │             and the versioned headless JSONL record contract (headless.ts)
  ├─ server/    task server: HTTP API, client registry, runs, interactions, services
  ├─ client/    daemon client, ordered run streams, discovery and spawn
  ├─ update/    release checking and installation shared by the CLI and TUI
  └─ TUI (src/ui/App.tsx → AppController.ts)
        ├─ ui/remote/           task server client: runs, approvals, host status, inventory
        │
        ├─ config/packages.ts   package declarations, manifests, lock, hashes, resource discovery
        ├─ config/packageInstall.ts  local/npm/git staging and package command operations
        ├─ config/projectTrust.ts    project MCP/packages config trust hashes
        ├─ agent/services.ts    config/SSH/tool assembly shared by TUI and CLI
        ├─ agent/headless.ts    flag-based HeadlessApprover for non-interactive runs
        ├─ agent/runbooks.ts    runbook schema, loading, variables, step target narrowing
        ├─ agent/runbookPlan.ts shared target checks and step classification for runbooks
        ├─ agent/rollout.ts     batches, failure limits, and resume for rolling runbooks
        ├─ agent/runbookRunner.ts  sequential runbook execution through ToolExecutor
        ├─ agent/engine.ts      agent facade: provider, context, persistence
        │    └─ agent/          task loop, direct path, tool dispatch, system prompt,
        │                       turn projection, conversation context, session store
        ├─ schema/              canonical Zod schemas and inferred shared types
        ├─ core/hooks.ts        observer-only hook registry for internal extensions
        ├─ core/target.ts       target expression parser/resolver
        ├─ core/profile.ts      per-host platform/shell capability profile
        ├─ core/targetRuntime.ts session target state, detection, and resolved profiles
        ├─ core/hostTarget.ts   shared host target validation and persisted-field rules
        ├─ tools/executor.ts    tool facade: validation, audit, events
        │    ├─ tools/executor/ per-tool handlers (commands, files, agent tools)
        │    ├─ tools/mcp/      MCP client manager, tool catalog builder, names
        │    └─ tools/runs/     run supervisor and durable run journal
        ├─ safety/              classifier, capability policy, path rules,
        │                       approvals, redaction, hash-chained audit, sudo
        ├─ ssh/manager.ts       connection state, reconnect, sessions
        │    └─ ssh/terminal.ts operator-only PTY channel
        └─ llm/                 provider interface, registry, providers
```

`ToolExecutor` is the only path from the agent to the remote side. `ConnectionManager` is the only path to SSH. The sidebar can request connect/disconnect actions, but command execution always goes through the safety gate.

`core/profile.ts` resolves a target profile from each host's optional `platform` and `shell`: the command family (`posix`, `windows`, `vendor`, or `unknown` while undetected), the classifier (`posix`, `powershell`, `vendor`, or `none`), whether sudo applies, whether SFTP metadata is meaningful, and whether SFTP is available. New and imported hosts use `platform: auto`; `core/targetRuntime.ts` owns connection preparation, runs the fixed probe after connect and before the system prompt or any classification, caches the result for the session, and leaves the host unresolved on failure. Missing fields in existing inventories default to Linux `sh`, so they are unchanged. The profile is not a UI label: `safety/risk.ts` selects a classifier with it, `ssh/connection.ts` selects the execution wrapper and stop strategy with it, `tools/executor/files.ts` selects path sensitivity and metadata behavior with it, and `tools/executor/commands.ts` refuses a target set that mixes command families. An unresolved profile has no capabilities and fails closed; a shell without a classifier (`cmd`) also fails closed.

### UI module layout

`AppController` wires the focused controllers and exposes them (`nav`, `menu`, `dialogs`, `hostsUi`, `sessions`, `views`, `updates`). `App.tsx`, `keys.ts`, and tests call those directly. `AppController` has a method only when one action must coordinate several controllers, such as saving the session after a mode change:

```text
src/ui/
  state.ts                 UIState snapshot
  controllerDeps.ts        shared controller dependency contracts
  store.ts                 external store, transcript append, toasts, command folding
  navigationController.ts  focus, sidebar, prompt editing, scrolling
  preferences.ts           persisted theme, sidebar layout, model, and effort
  session/                 durable session load/save/new/resume, tab labels and
                           windowing, per-tab view state, pure view building,
                           session picker shortcuts, and history restore
  agentRuntime.ts          run queue, remote run requests, transcript events
  modelSession.ts          provider, active model, effort, context window, /btw, titles
  dialogViewController.ts  scroll, copy, and close state for floating dialogs
  stories.ts               fixture-driven UI stories for pure and native harnesses
  reports.ts               /status, /context, /audit
  layout.ts                pure frame geometry
  transcript/
    types.ts               transcript items and live turn state
    blocks.ts              grouped blocks and turns
    transcriptModel.ts     transcript items → blocks and turns
    transcriptRows.ts      blocks → rows
    virtualRows.ts         row heights and the mounted window
    transcriptStream.ts    agent and tool events → transcript items
    toolGroup.ts, hostOutputText.ts, turnSummary.ts   labels and text
  menu/
    menuController.ts      opening, nesting, cursor, search, and selection for every menu
    menuDefinitions.ts     what each menu shows and does
    menu.ts                pure menu models, titles, actions, and widths
    palette.ts             slash-command catalog
  models/
    modelController.ts     model and provider choices, stored keys, model removal
  hosts/
    hostController.ts      add/edit/delete/import and (dis)connect
    hostActions.ts         host and group actions shared by context menus and /hosts
    hostForm.ts            host-form values and fields
  interaction/
    interactionController.ts approval/plan/secret/host-form queue
  input/
    bindings.ts            every shortcut and its help text, and key dispatch
    keys.ts                keyboard routing hook
    commands.ts            slash-command router
    clipboard.ts           OpenTUI native clipboard service adapter
```

The render layer (`transcriptModel`, components) depends only on `state.ts`, feature `types.ts` files, and pure modules, never on `AppController`. Keep that direction: types and pure logic at the bottom, the controller facade above them, React at the top. `components/ThemeProvider.tsx` supplies the active resolved v2 theme through React context; panels call `useTheme()` instead of reading a mutable global. Built-in color literals live in `ui/theme/assets/*.json`; the engine in `ui/theme/` validates, resolves, and merges custom documents, and `ui/design.ts` owns border style, spacing, overlay widths (`menuMinWidth`, `menuWidth`, `listWidth`, `workspaceWidth`), content-width and row budgets, glyphs, overflow labels, and the shared key labels. `ui/dialogActions.ts` owns the action groups and width fitting; `DialogActions` renders the one clickable footer used by dialogs. Shared `OverlayFrame` (neutral border and optional header `esc`), `Menu`/`MenuBody`, `FormBody`, `SearchableList`, `FormField`/`InlineChoices`, and badge primitives keep menus, modals, forms, and pickers on one layout and interaction model; panels never pass raw border colors or build their own input rows. `SearchableList` has a one-row windowed mode for menus and pickers and a wrapped, scrollable mode for question answer choices. Menus track item identity rather than array identity so caller-created rows do not reset wheel scrolling.

Transcript blocks are rendered with OpenTUI's native `<markdown>`, `<diff>`, and text renderables inside a native `<scrollbox>`. Do not reintroduce a custom Markdown parser or pre-wrapped row model; OpenTUI owns parsing, wrapping, syntax highlighting, tables, and scrolling.

## State

### Connections

`HostView` combines immutable host metadata with mutable status:

```text
disconnected -> connecting -> connected
                    │             │
                    ├-> auth-failed (terminal until manual action)
                    ├-> error       (host key mismatch, config failure)
                    └-> reconnecting (exponential backoff) -> connected
```

Reconnect attempts increment `attempt`. Auth failures and host-key mismatches are not retried blindly. A disconnect increments a generation counter so stale reconnect timers cannot resurrect a manually closed session.

SSH passwords, key passphrases, and sudo passwords live only in memory and are cleared on shutdown.

### Models

`llm.models` is a list of model entries. Each entry carries an id, provider, served model name, optional key environment variable, base URL, stream settings, and per-model pricing. The registry falls back to legacy single-model fields when the list is empty.

A curated bundled provider catalog (`src/llm/catalogData.ts`) is the offline fallback. On startup `src/llm/catalogSource.ts` loads `~/.local/share/opsh/models.json`, replaces the active catalog from the models.dev public feed, and refreshes it in the background every five minutes. Providers whose API opsh cannot speak are filtered out at normalization time. Configured `llm.models` entries always win when ids collide. `/models` lists configured entries under **Custom** and groups the models of key-backed providers under the provider name; the active model stays visible even if its key is removed. `/models` resolves both configured and catalog ids, so a preset selection persists exactly like a hand-written model id.

API keys are resolved per model at provider construction from the environment first, then from `~/.local/share/opsh/auth.json` (mode `0600`). `/models` writes the file only after a hidden prompt; the key is never included in config, state, transcripts, audit entries, or task history.

`llm.active` is the configuration default. `/models` and `opsh models use <id>` persist an override in `state.json`. Reasoning effort is stored per model in the same file; switching a model restores that model's effort. `/themes` previews palettes live and persists the confirmed theme there as well. `UiPreferences` owns those writes together with the persisted sidebar layout, so concurrent UI and model changes cannot overwrite each other. Switching a model swaps the provider object; agent context and target state are unchanged.

### Tasks

```text
TaskRecord:
  id, prompt (redacted), target expression, target hosts,
  plan { text, status }, tool calls, full redacted per-host results,
  summary, status, iterations, usage { input/output tokens, cost }
```

The engine emits `AgentEvent`s (streaming text, tool starts, host output, plans, usage, completion). The TUI is one consumer; tests consume the same events without a terminal.

Within a task, the agent resends the message/tool loop to the model on each iteration. The loop is split by concern: `src/agent/runTask.ts` owns setup, target preparation, the iteration limit, output continuation, and the final status; `taskContext.ts` owns the live history, token/character budgets, background summary, and compaction/overflow recovery; `modelTurn.ts` performs one streamed request and its overflow retry; `toolTurn.ts` schedules tool calls and records approved or rejected plans; `taskUsage.ts` prices and emits usage; and `activity.ts` keeps the bounded execution steps. Before every request, `compactMessages` keeps the history inside the model's context window. When the selected model reports a `contextWindow`, opsh budgets tokens (reserving room for the response and a buffer) and asks the model to summarize older turns into a compact checkpoint while keeping a recent tail verbatim (`app.compactionKeepTokens`, capped on small windows) and preserving tool-call/result pairing. A background summary starts before the ceiling and is swapped in only when its older prefix and the live tail still fit; otherwise the summary is written synchronously. The summary call declares no tools; tool calls and results are flattened to text first, and all content is redacted. If the summary fails, or the model has no known window, opsh falls back to the character budget in `app.maxContextChars`: the newest tool results stay intact, older output is shortened and then omitted, and old `write_file` bodies are stubbed. A provider `context_overflow` rejection triggers up to two aggressive compactions and retries rather than ending the task. Each tool result is also capped at `app.maxToolResultChars` across all hosts, and read chunks are capped to leave room for the model-facing header. Captured stdout/stderr is bounded by `app.maxCaptureBytes`; the task record keeps the retained head and tail with a truncation marker. Across tasks, `ConversationContext` keeps structured turns: prompt, plan, bounded per-host tool/command outcomes, and summary. The newest turns stay raw; older turns are condensed into a rolling summary, and the request is assembled within an approximate 12k-token budget. The context is persisted with the session. `/context` shows the summary and retained messages; `/sessions` resumes a saved session, and `/new` starts a fresh one.

### Sessions

`src/schema/session.ts` owns the canonical session schemas and types; `src/agent/session.ts` owns durable session storage. Each session is one append-only JSON Lines log under `~/.local/share/opsh/sessions/<id>.jsonl` with a header, turn entries, a rolling summary, an optional in-progress `pendingTurn`, and UI metadata (target expression, target hosts, approval mode, model id, and effort). A turn carries a stable id, an optional operator `label`, and a `parentId`, and the session stores the active `leafId`; the model and transcript follow that root-to-leaf branch while sibling turns stay in the log. Each turn also stores the redacted model-facing exchange (`messages`) when it has one, so later tasks see the real requests and tool results instead of only the clipped action projection. Provider-signed thinking blocks are never persisted. Saves append changed turns, summary, pending turn, UI state, and metadata; the file is rewritten only when the turn order changes or it grows past the size cap, and a v1 `.json` session is migrated on its next save with a `.v1.bak` backup. The log keeps up to 100 turns for the transcript and branching, while the live model request uses the rolling summary plus the recent turns that fit the context budget. `/tree` switches the active leaf without running anything; `/label` sets or clears the active turn's label. Right-clicking a prompt offers copy, switch, and fork actions for the turn that prompt started, and hovering the prompt raises its background. `/fork` copies the active branch into a new session and tab, using the active label for the fork title when present. It copies only context and UI state, never a task's plan approval. A session starts untitled (`New session`); its first agent prompt asks the active model, in a separate tool-free request with low reasoning effort, for a short title. `/run` and `/runbooks` use a local title from the command or runbook name, so a tab that has executed work does not stay untitled without a model request. The title is applied only while the session is still untitled, so a manual rename always wins, and it is stored with a `titleSource` marker. Approvals and questions carry their session id; a dialog never switches the active session, its tab blinks while the dialog waits, the dialog is visible only in that session, and it names the session. The pending turn is checkpointed when a task starts and after each tool result, so a crash does not lose that turn's prompt, reasoning, commands, or results; the next load promotes it to a cancelled/interrupted turn. The session's latest context-token count and model window are persisted with its UI metadata so the info-bar percentage survives a restart. Initial writes and rewrites use a same-directory temporary file and rename; later saves append one JSON object per line. Files are mode `0600`; invalid lines and oversized documents are skipped. The log contains only already-redacted prompts, plans, summaries, bounded action outcomes, and bounded model-facing messages; raw host output stays in the task files.

A fixed-width session strip below the header, spanning the sidebar and transcript, lists the tabs that were open when the last process exited plus the current one; normal launch restores that row, appends an untouched scratch tab at the right, and makes it active; the ordered open ids are persisted in `state.json` and untouched scratch tabs are not saved; new tabs are appended on the right, a session created from the strip is written immediately so its tab survives a switch, and hovering a tab reveals `×` to close it and scrolls a long title within the fixed cell with a right-to-left slide; right-clicking a tab opens anchored actions for new session, rename, copy id, delete, and close; new and resumed tabs slide open; a session with content is kept in `/sessions`, while an untouched blank session is deleted; closing the current tab moves to the next open tab or starts a fresh one, while `+` or `×` on a blank scratch tab replaces it with another blank tab, sliding the old tab closed right-to-left (`×`) or showing the new tab first and then closing the old one (`+`); each tab owns an independent runtime, transcript, queue, approvals, and tool executor, so tasks continue when the tab is not active and a spinner marks it running. the active tab is highlighted, chevrons page through overflow, and clicking a tab saves the current session before loading the selected one. `AgentEngine` exposes `contextSnapshot()` and `restoreContext()`; `AgentRuntime` keeps a pending snapshot until the lazy agent is created. `AppController` saves on task completion, target/mode/model changes, session switches, and shutdown. A resumed session restores the model-facing context, rebuilds the visible transcript from the retained turns (`src/ui/session/sessionHistory.ts`), and restores that session's target and mode when they still resolve. `/clear` removes the current session file; `/new` saves the current session and starts another, or replaces a blank scratch session with a fresh one; `/sessions` deletes a saved session after a double `Ctrl+D` confirmation; deleting the current session switches to the next tab or starts a fresh session. Launch restores the saved open-tab order from `state.json`, appends one fresh scratch `New session` tab, and makes it active; `opsh --continue` opens the latest saved session active and `opsh --session <id>` opens that session. The CLI exposes `opsh sessions list|export|remove`, `opsh --continue`, and `opsh --session <id>`. Two opsh processes that open the same session can interleave appends; the last meta entry wins, so do not share one session between live processes.

### Targets

The target set is resolved once per task from an expression and copied into the tool context. Every host list from the model is checked against the allowed set before any I/O. A violation rejects the whole call and returns a model-visible error. Disconnected hosts remain in the set and become per-host `skipped` results.

The target set may be empty. A prompt then runs local-only: the engine skips host preparation and the connected-host check, keeps the unified tools available for scope `local`, rejects remote-scope calls through target containment, hides transfers, and tells the system prompt that no remote host is available. Sessions persist an intentionally empty selection and restore it without falling back to all hosts. `/run`, runbooks, and `opsh exec` still reject an empty target.

### Local workspace

`core/workspace.ts` is the local counterpart to target containment. The launch directory is the only root; `@` suggestions recursively index its files and folders without changing the root. Every typed local file operation canonicalizes through `realpath`, rejects symlinks and traversal, and stays inside the launch directory. File and command tools are unified and take an explicit `scope`: `read_file`, `write_file`, `edit_file`, `multi_edit`, `delete_file`, `move_file`, `mkdir`, `list_files`, `glob`, `grep`, and `run_command` route to the workspace when `scope` is `local` and to target hosts when `scope` is `remote`. Local typed file tools use the same `read`, `write`, and `delete` capabilities as remote operations; with scope local, `glob` and `grep` stay workspace-contained, and in both scopes they skip sensitive files; `run_command` uses `exec`, which asks for scope local in build mode unless the command is a contained read, is denied in plan mode, and is not sandboxed to the workspace. `upload_file` / `download_file` add `local.transfer.up` / `local.transfer.down` and reuse the remote atomic-write path. The prompt `@` suggestions insert workspace-relative references; the model explores them with `glob`, `grep`, and `read_file` scope local. Each sent turn keeps the referenced paths as `PromptMention` records, rendered as `file`/`dir` chips under the operator message and persisted with the session.

### Approvals and denials

`RiskClassifier` combines the configured pattern rules with a read-only proof: `shell.ts` lists every command in the line and `readOnly.ts` checks each against an argument-aware allowlist. Extend the allowlist there, and add both a read-only and a must-ask case to `test/unit/safety/readOnly.test.ts`. See [SECURITY.md](../SECURITY.md) for how the two interact.

`ApprovalManager` is the central policy gate. Auto-approved read-only commands still pass through it. It evaluates `PolicyEngine` with the capabilities attached by the tool handler, applies the mode preset as a hard ceiling, and returns `allow`, `deny`, or `ask` plus obligations. Multi-host confirmation is cached per task and target set. Denied commands are stored in a session-wide set of parsed, whitespace-normalized keys, so a cosmetic retry cannot slip through later in the same process.

`PolicyEngine` (`safety/policy.ts`) composes capabilities instead of treating risk as a single scalar: `read`, `write`, `delete`, `exec`, `fs.read.sensitive`, `fs.write.critical`, `net.egress`, `priv.escalate`, and the transfer capabilities. Scope (`local`, `remote`, `transfer`) and risk are policy inputs; `exec` is allowed for proven read-only remote commands, asks for local commands that are not contained reads, and asks for modifying or destructive remote commands. `safety/paths.ts` classifies read and write paths independently: `/etc/nginx/nginx.conf` is an ordinary read but a critical write, while `/etc/shadow` is a sensitive read. `safety/capabilities.ts` derives the set from the classifier and caller context. Obligations drive the UI: `diff` and `snapshot` for writes and `audit` for sensitive reads, deletes, and execution. Destructive commands and critical writes use the same `y`/`n` approval dialog as other actions, with a destructive danger badge and the policy rule that made the action critical.

### Internal hooks

`core/hooks.ts` is a small in-process `HookRegistry` for observer-only internal
extensions. It emits approval requested/decided, task started/ended, tool
started/finished/blocked, and audit appended events. Hooks cannot change
decisions, tool results, or audit records, and listener failures are isolated so
they never block execution. They are the seam for future integrations before any
external plugin runtime is considered; they are not a second execution path and
must not weaken safety controls.

### Declarative packages

`src/config/packages.ts` loads user `packages.yaml` and, only when `.opsh/packages.yaml` is covered by project trust, project declarations. A lock under `~/.local/share/opsh/packages/lock.json` maps each declaration to its installed path, name, version, and SHA-256 tree hash. `src/config/packageInstall.ts` stages local paths directly and npm/git sources through argv-only child processes (`npm install --ignore-scripts` and `git clone`, no shell), strips `.git`, and stores npm/git copies content-addressed under `packages/installed/<hash>/`. Loading hashes the package directory again, skips changed content with a warning, reads `package.json` (`opsh` paths or conventional `skills/`, `commands/`, `runbooks/`, `themes/` directories), verifies resources stay inside the real package root, and returns them to the existing loaders. No package code executes. Precedence is user packages, user local files, project packages, project local files; `/context`, `/status`, `/packages`, and `/reload` expose package state and provenance.

### MCP integration

`src/config/mcp.ts` loads user `~/.config/opsh/mcp.yaml` and, only when the project is trusted through `src/config/projectTrust.ts`, `<workspace>/.opsh/mcp.yaml`; one invalid entry or missing `${VAR}` skips only that server with a warning. `src/tools/mcp/manager.ts` owns stdio and streamable HTTP connections, tool discovery, timeouts, cancellation, process cleanup, and result normalization. `src/tools/mcp/tools.ts` builds dynamic `ToolSpec`s from connected tools, and each task's `ToolCatalog` combines them with the built-in catalog without mutating the global tool map. Tool names are `mcp__<server>__<tool>` with deterministic collision/length handling. `ToolExecutor.mcpTool` sends every call through `ApprovalManager.approveMcpCall`: tools in the operator’s `readOnlyTools` list use the read capability and pass in both modes, while every other MCP tool is a modifying local action that asks in `build`, is hidden and blocked in `plan`, and is remembered after denial. Results are redacted, capped, optionally persisted for `read_output`, and audited with `action: mcp` and host `mcp:<server>`. MCP connections belong to a workspace’s `Services`, are reported through the internal `mcp.status` task-server method, and are closed with the workspace context.

### Policy switching

For a routine remote command the request carries `taskGrant`, the changes named by `safety/effects.ts`. If the operator allows them for the task, `ApprovalManager` keeps `change × host` pairs under the task id and skips the dialog only when a later command is fully covered; the policy still runs first.

The operator can switch the session between `plan` and `build` with `/policy`. The mode is the single source of truth for approval risk and writes; configuration does not carry separate switches. Mode selection is operator-only and saved with the session.

Each task captures its mode when it is submitted. Changing `/policy` during a running task updates the prompt box for future work without changing the running task; queued prompts keep the mode that was selected when they were sent and apply it when their turn starts. `plan` is a hard ceiling: the system prompt and tool list are rebuilt for the next task, `write_file`, `edit_file`, and `propose_plan` are withheld, and `ApprovalManager` rejects writes and non-read-only commands even if the model attempts them. A failed write is therefore a policy denial, not an approvals prompt. A configured `plan` profile is a hard lock that `/policy` cannot override. `build` keeps the normal approval gates for modifying commands, writes, sudo, and SSH credentials.

### Context sources

Before each model task, `src/agent/contextSources.ts` loads optional user/project `AGENTS.md` guidance (each capped and redacted) and discovers `SKILL.md` directories under `~/.config/opsh/skills/` and `<workspace>/.opsh/skills/`. `buildSystemPrompt` includes guidance under a non-policy heading and advertises only skill ids and descriptions; the read-only `use_skill` tool loads a skill body or one contained supporting file for that task. `src/agent/customCommands.ts` discovers user/project Markdown prompt templates and expands `$ARGUMENTS`/`$1` placeholders into ordinary environment prompts in the TUI; no template can execute shell blocks or override mode, target, model, or approvals. Mode, target containment, approvals, and tool availability stay in the hard safety section and are enforced by the engine. `/context` shows the loaded sources and `/reload` refreshes them.

## Agent protocol

1. Resolve and fix the target set. The operator selected it, so it is not confirmed again.
2. Send the model the fixed target list, host metadata, safety rules, and conversation.
3. Stream text and structured tool calls.
4. In build mode, the model may call `propose_plan`; nothing requires it, and multi-host work is gated by per-action approvals, which show the full host list. Rejecting a plan ends the task. The operator can edit the plan inline; edits become the approved plan. `propose_plan` may carry exact `commands`; `assessCommand` classifies them as `run_command` would, and `ApprovalManager.approvePlan` keeps one use per `command × sudo × host` for the ordinary changes, which `authorize` consumes (`plan.approved`). An edited plan keeps none. In plan mode, `propose_plan` is not offered: the plan is the assistant's normal final answer, with no approval dialog, because nothing can execute.
5. Execute independent read-only tools in parallel; mutations, commands, plans, and approvals stay serial. A call may also fan out across hosts in parallel (`app.concurrency`, default 10).
6. Send truncated tool results with omission notes back to the model. Full redacted results stay in `TaskRecord`.
7. End on `summarize` or a plain final assistant message.
8. Check the optional iteration cap and the cost cap every turn. `/stop` and pressing `Esc` twice abort streams and remote commands.

## Command path

```text
model tool call (scope: local | remote)
  -> scope routing (workspace or target hosts)
  -> remote: target subset validation
  -> local: workspace containment and local path checks
  -> risk classification
  -> capability derivation (risk, sudo, egress, sensitive path, write/delete/exec path)
  -> denied-command check (parsed key)
  -> policy: allow | deny | ask + obligations
  -> mode ceiling + interactive approval (danger badge for destructive actions)
  -> execution: ConnectionManager for remote, workspace/local process for local
  -> streaming redaction
  -> decision audit (allow or deny, rule, capabilities, plan hash)
  -> task result (full redacted) + truncated tool result
```

There is no alternate execution path in the TUI or CLI. `opsh exec` runs the same `AgentEngine`, `ToolExecutor`, and `ApprovalManager`; only the approver and event printer differ, and it fails closed instead of prompting.

`/run` skips the LLM, but calls the same command path with the same target set, classifier, approval manager, concurrency, timeout, redaction, audit, and task history. It is implemented by `AgentEngine.runDirectCommand` and is not a safety bypass.

Runbooks are a coordinator, not a second executor. `AgentEngine.runRunbook` resolves variables and step targets, classifies every step, optionally takes a whole-runbook preview approval, then calls `ToolExecutor.runCommand` once per step. With a `rollout`, `agent/rollout.ts` splits the hosts into batches and the runner repeats the steps for each one, records progress per host in `TaskRecord.rollout`, and `--resume` sends the same target with the finished hosts as `completedHosts`. Runbooks do not store a target: they execute on the current target, and a step can narrow it but never expand it. The CLI requires `--target` explicitly. Plan mode refuses a runbook containing any modifying or destructive step before the first step executes. The TUI and `opsh runbook run` share the same runner and safety path.

## Daemon

Every task runs in a task server (`src/server/`); frontends only send requests and render events. There is one execution path. The server's public API v1 (`API_VERSION`, separate from the internal `PROTOCOL_VERSION`) adds credential-free host metadata, target resolution, redacted session reads, and a typed client exported as `@opsh-dev/opsh/client`; all run and approval methods still go through the same server path. See [Local API](API.md). The server comes in two scopes started by the same `startDaemon`: `shared`, the user's background daemon found through its registration file, and `private`, started inside one TUI or `opsh exec` process on an ephemeral loopback port with no registration, no idle stop, and no log file. `src/cli/taskServer.ts` picks one; the UI receives it through `TaskServerSource`, because `protocol` sits above `agent`, `server` and `client` sit above `protocol`, `update` sits above those, and `cli` sits above `update`; the UI may use `client`, `protocol`, and `update` but never `server` or `cli`. `test/unit/architecture.test.ts` enforces this.

The TUI keeps only what needs no execution: configuration and inventory (`loadWorkspace`, `LocalHostInventory`), each tab's conversation (`AgentRuntime` holds a `ConversationContext`, sends it with each run, and takes the updated one back with `task-end`), and model-only helpers (`/btw`, session titles, and context-window discovery). If the shared daemon goes away, the TUI starts a private server for new tasks.

- **Transport.** A loopback HTTP API with JSON requests and server-sent events. The daemon binds `127.0.0.1` on an ephemeral port and writes a `0600` registration with its URL, pid, protocol, and a per-start HTTP Basic password. Clients probe `/api/info` before use and ask the operator to restart on a protocol mismatch. Bodies and SSE frames are capped at 16 MiB; a client that stops reading for 64 MiB is disconnected. Request calls are ordinary HTTP; pushes are `event`, `run-end`, `run-status`, `interaction`, `interaction-resolved`, `hosts`, and `notice`. A run feed replays its buffer from `fromSeq` before streaming live, so a client can attach mid-run without losing output.
- **Workspace contexts.** `WorkspaceContexts` keeps one `Services` bundle per real operator directory, because project `opsh.yaml` and project hosts depend on it. A fingerprint of the config files decides when to rebuild; a context with active runs is retired and closed after them. Idle contexts are evicted LRU.
- **Runs.** `RunManager` validates a `RunRequest` (session, plan lock, hosts, workspace, runbook, model) before anything runs, then starts the task after the `run.start` response so no event precedes the run id. Each run keeps a 32 MiB replay buffer of sequence-numbered events: host data is dropped first and only the latest checkpoint is kept. `RunStream` attaches to get the snapshot and buffered events, then opens the SSE feed from the last delivered sequence and drops duplicates by sequence number. Pending interactions raised before the feed opens are kept by the daemon client until its stream attaches.
- **Interactions.** `InteractionBroker` delivers approvals and secret prompts to the clients attached to the run, accepts the first valid reply from a current recipient, and denies on timeout when nobody is attached. SSH and sudo prompts reach the owning run through `AsyncLocalStorage` (`promptScope`). Approval managers are per session in the daemon so remembered denials last across that session's runs.
- **Sessions.** An attached TUI saves its sessions as before. The daemon writes a session file only when no TUI is attached, reloading it before each write and merging with `mergeContextSnapshot`, the same logic the TUI uses.
- **Audit.** Every process with an `AuditLog` serializes its own writes per path and re-reads the chain head when the file size differs from its last write, so the daemon, the TUI, and `opsh exec` can share one log.

## Process ownership

Every remote command is a supervised run, not an `await` hidden in a tool handler:

- `RunSupervisor` assigns a `run_…` id, tracks `starting → running → stopping → exited/failed/timeout/killed/interrupted`, and owns the SSH handle. `start()` returns a run id immediately for a background command; bounded, redacted streamed output stays available through `getOutput()` for `job_output` until the record is pruned. `wait(id)` resolves when a run becomes terminal so `job_wait` can block without polling.
- `SshConnection.startExec` returns that handle. `stop()` sends TERM to the remote process group, then KILL after a short grace, and always resolves through `ExecResult` so the audit trail survives cancellation. A sudo run is stopped through sudo (`src/ssh/remoteKill.ts`).
- Cancelling a task calls `stopTask(taskId)` before the task is finalized. Shutdown drains the registry before the SSH connections close.
- `RunJournal` writes redacted start/exit records atomically under `~/.local/share/opsh/runs/` (mode `0600`, no output). Startup marks records whose owner process is gone as `interrupted`; a live owner is never reconciled. `opsh runs list|show` reads them, and `opsh runs kill <id> --yes` reconnects to kill an orphan.
- `opsh attach` opens an operator-only PTY. It is deliberately not an agent tool, because a PTY would bypass risk classification and approval.

`ToolExecutor` remains the only path from the agent to the remote side. `ConnectionManager` remains the only path to SSH.

## SSH details

- Host-key verification parses `known_hosts`. Unknown keys are refused in `strict` mode; `accept-new` appends only first-seen keys.
- Jump hosts resolve from `hosts.yaml` or `user@host:port`, recursively through a chain; `forwardOut` creates the next hop.
- Each POSIX command runs in a new remote session/process group and prints a PID marker. On timeout or an explicit stop, `opsh` opens a second channel and sends TERM then KILL to the group. Linux uses util-linux `setsid`; macOS/FreeBSD run without it and use a child-process fallback (a daemonized grandchild can escape). The run registry keeps the handle, so cancellation and `opsh runs` use the same path.
- Windows commands run through `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand` (UTF-16LE base64), which works whether the SSH default shell is PowerShell or cmd. `$PID` supplies the marker; `taskkill /PID <pid> /T /F` stops the tree.
- Vendor commands are sent as one-shot CLI lines with no shell wrapper or PID marker. A timeout or stop closes the channel, because there is no portable process-group to kill.
- `TCP_NODELAY` is set, as OpenSSH does; without it every small SFTP request waits about 40 ms.
- Keepalives are configured. Reconnect delay is `min(maxDelayMs, initialDelayMs * 2^(attempt - 1))`.
- SFTP handles size-limited reads, atomic writes, and directory/file operations. `ssh/sftpTransfer.ts` streams `upload_file` and `download_file` in 32 KiB chunks with 64 requests in flight, shared by up to 32 files of a directory, stops on cancel or stall, and backs up a replaced file with a hard link, or a copy where links are not supported. `ssh/sudoTransfer.ts` does the same as root through fixed scripts. Both implement `TransferSession` (`ssh/transfer.ts`). A directory is one approval and then one atomic transfer per file (`tools/executor/transferTree.ts`). `list_files`, `delete_file`, `move_file`, and `mkdir` use `readdir`, `unlink`/`rmdir`, `rename`, and `mkdir` instead of target utilities, so they work on Windows and do not depend on GNU flags. `glob` and `grep` run fixed `find`/`grep` commands on hosts detected as Linux and fall back to SFTP `readdir`/`readFile` elsewhere or when that command fails. POSIX mode/owner preservation is skipped on Windows.

## Configuration and rules

Defaults live in code. `config.yaml` and `./opsh.yaml` are deep-merged, then validated with Zod. Errors name the file and key path. Risk rules are data files in `rules/` with regex, risk, description, reason, and enabled fields. User redaction patterns extend the built-ins.

## Safer defaults

- Host keys: `strict`.
- Unknown commands: `modifying`. Recognized changes are judged by the parsed command (`safety/effects.ts`), with the regex rules as a backstop.
- Approval: everything except read-only prompts by default.
- Sudo commands: judged by the command they run; passwords never persisted.
- Disconnected hosts: skipped, never silently executed elsewhere.
- Denied commands: blocked for the session under a normalized key.
- Sensitive reads: ask for approval in `plan` and `build`; headless denies without `--allow-sensitive-read`.
- Destructive commands and critical writes: explicit danger-labeled approval in the TUI; headless needs `--allow-destructive`.
- Audit: every decision, including denials, is hash-chained; `opsh audit verify` checks it.
- Project config can override user config, but redaction patterns can only be extended.
- `read_file`, `write_file`, and `edit_file` are target-checked; writes always require approval, except that `plan` blocks them entirely. On POSIX targets, writes preserve an existing file's mode and ownership; Windows uses SFTP without POSIX metadata. Writes refuse truncated or unreadable old content, replace through a same-directory temporary file, keep a `.opsh.bak`, and verify the approved snapshot immediately before rename. `edit_file` replaces one exact unique text block.

## TUI rendering

The TUI renders a full-height layout: a one-line header, sidebar, transcript viewport, and prompt. Transcript blocks use OpenTUI's native Markdown, code, table, diff, and text renderables inside a native scrollbox. OpenTUI owns selection, highlighting, wheel scrolling, and sticky-bottom follow. The prompt is a native OpenTUI textarea with native cursor movement, wrapping, selection, undo, and paste; opsh only adds slash completion, history, and submit routing. Approval plans use a native textarea, write approvals use a native diff, answer choices use the shared searchable list, and host-form fields use native inputs. The sidebar stays custom because grouping, connection glyphs, target markers, drag/reorder, and reconnect counts do not map cleanly to the shared one-line list rows. `createOpshClipboard` wraps OpenTUI's clipboard service: the native host clipboard is used locally and OSC 52 is used through the renderer over SSH. The root uses the full terminal width; each top-level component keeps one column of inner horizontal padding, so the visible content stays off the terminal border without an outer margin. OpenTUI renders at a 60fps target and repaints only damaged cells; unchanged frames emit no output. `UIStore` coalesces subscriber notifications to one per frame so token streams cannot starve input.

## Testing

- Unit tests cover target expressions, risk rules, redaction, approvals, reconnect backoff, known-hosts parsing, SSH config parsing, model registry/provider behavior, mouse parsing, and the agent loop with a mocked model.
- Integration tests start real unprivileged OpenSSH daemons with generated keys. They cover key auth, concurrency, jump hosts, host-key refusal, auth failure, SFTP, and remote timeout kills.
- A Docker OpenSSH fixture is available for containerized runs. CI runs unit tests on every push and integration tests on demand or nightly.
