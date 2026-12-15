# AGENTS.md

Guidance for coding agents working in this repository.

## Project and requirements

`opsh` is a terminal operator shell for remote Linux, macOS/BSD, Windows, and network-device targets: an OpenTUI TUI, SSH connection management, an LLM agent loop, a per-host target-profile layer, and a safety layer for target containment, risk classification, approvals, redaction, timeouts, and audit logging.

- Node.js **26.4+** (OpenTUI uses Node FFI) and npm.
- TUI changes must be checked in a real interactive terminal; unit tests cannot validate ANSI layout or focus behavior.
- Fixture TUI stories live in `src/ui/stories.ts`; the native component harness runs on Node 26.4+ or Bun and skips on older Node runtimes.

## Commands and verification

```bash
npm install
npm run dev          # TypeScript entry point with tsx
npm run typecheck    # tsc --noEmit
npm test             # unit + integration tests
npm run test:unit
npm run test:integration
npm run build        # compile to dist/ and mark dist/cli.js executable
npm run build:binary # Bun-compiled standalone binary (Bun 1.4+)
```

Before handing off a change, run:

1. `npm run typecheck`
2. `npm test`
3. `npm run build` when TypeScript or packaging changed
4. `npx tsc -p tsconfig.json --noEmit --noUnusedLocals --noUnusedParameters` when imports, files, or cleanup changed

For TUI changes, also verify in a real terminal:

- focus movement between prompt, sidebar, menus, and forms;
- keyboard and mouse behavior, including hover, click, wheel, and text selection;
- picker/menu sizing, scrolling, empty/loading states, and breadcrumbs;
- theme switching updates mounted views, menus, borders, native controls, and Markdown without artifacts;
- transcript visibility and background dimming;
- approval dialogs and `/hosts` embedded forms/confirmations;
- `80x24` and wide-terminal behavior with no clipped borders or overlapping text.

If the environment runs Node.js older than the project requires, say so explicitly and report which commands were verified instead.

## Project layout

```text
src/
  cli.ts              CLI entry point and TUI launcher
  cli/                non-interactive subcommands, loaded on demand
    commands/         hosts, models, audit, config, sessions, runs, runbook, exec, attach, daemon, upgrade, uninstall
    spec.ts           command metadata, dispatch specs, and generated help
    taskServer.ts     picks the shared daemon or starts a private task server
    args.ts           command-line argument parsing
    services.ts       one-shot config and host assembly
  startup.ts          code cache and lazy native bindings
  util/ schema/ llm/ config/ core/ safety/ ssh/ tools/ agent/   engine, lowest layer first
    agent/runbooks.ts, agent/runbookRunner.ts           schema, variables, target narrowing, execution
    agent/context.ts / conversation.ts / turnProjection.ts  context facade, projection, and budgets
    core/hooks.ts                                        observer-only internal hook registry
  protocol/           HTTP/SSE wire types, schemas, registration, and health
  server/             task server: HTTP API, client registry, runs, interactions, services
  client/             task-server client, run streams, discovery
  update/             release check, download, verification, and installation shared by CLI and TUI
  ui/
    App.tsx  AppController.ts  state.ts  store.ts  shell and shared state
    theme.ts          facade for the v2 theme engine
    theme/            theme schema, resolver, registry, and JSON assets
    design.ts         borders, spacing, overlay widths, glyphs, key hints
    components/       shared primitives, transcript, chrome, sidebar, menus, modal
    transcript/       transcript items, grouping, rows, event stream
    menu/             menu models, definitions, controller, palette
    models/           model and provider choices, stored keys
    hosts/            host and group actions, forms, sidebar model
    interaction/      approvals, secrets, confirmations, and form queue
    session/          session load/save/resume, tab labels, and per-tab view state
    input/            keys, slash commands, prompt text, mouse, clipboard
test/
  support/            shared fixtures and the mock LLM provider
  unit/               mirrors src/
  integration/        real sshd and Docker fixtures
docs/                 user and developer documentation
```

## Architecture rules

- The engine must not import from `src/ui`. Its folders are layered, and each may import only lower ones: `util` → `schema` → `llm` → `config` → `core` → `safety`, `ssh` → `tools` → `agent` → `protocol` → `server`, `client` → `update` → `cli`.
- Every task, `/run`, and runbook runs in a task server, never in the TUI or CLI process directly: the shared daemon or a private server from `src/cli/taskServer.ts`. The UI may import `client`, `protocol`, and `update`, never `server` or `cli`. Do not add a second execution path.
- In `src/ui`, dependencies flow one way: `state.ts` and each feature's `types.ts` → pure rendering and controllers → `AppController.ts` → `App.tsx`.
- Render modules and components must not import `AppController.ts`; pass state and callbacks.
- Only `App.tsx`, `keys.ts`, `clipboard.ts`, and `src/ui/components/` may import React or OpenTUI.
- `test/unit/architecture.test.ts` enforces these boundaries. Update its module lists when you move or add a module they name.
- Color literals live in `src/ui/theme/assets/*.json` theme documents. TypeScript theme modules must derive colors from those documents. Components read the resolved v2 model with `useTheme()`.
- `src/ui/design.ts` owns border style, spacing, overlay widths, glyphs, and key labels; do not hardcode those in panels.
- Menus, pickers, workspaces, and modals use `OverlayFrame`; picker/menu/answer lists use `SearchableList`; overlay footers use `DialogActions`; approval risk labels use `RiskBadge`.
- Overlay borders are the shared neutral `OverlayFrame` border; semantic colors stay in risk badges, status text, and action tones. Text inputs in overlays use `FormField`; inline choice rows use `InlineChoices`. Footer actions come from `DialogAction` groups with `DialogActions`; every visible action must work with both its shown key and a click. Add a shared action rather than an inline footer string.
- Menus stay minimal: a title and options. Add a description only when a label is not enough, a subtitle only for a warning, and a hint only for an unconventional key (never arrows, Enter, or Esc). Offer only context-menu actions that apply. The current value is a `●` left of its label; widths follow the content. Approval dialogs are exempt: never trim safety information.
- Keep the main window and every overlay usable at `80x24`; long content scrolls instead of clipping borders.
- The transcript is virtualized: rows mount only near the viewport, so keep row-local state in `useExpanded` and preserve object identity for unchanged turns and rows. See "Performance" in `docs/DEVELOPMENT.md`.
- Prefer a focused controller/module and delegate from `AppController` rather than growing the facade.

## UI model

- Slash commands do not take inline arguments, except `/btw <question>`, which asks a side question without adding it to the conversation. Other commands run an action, print a report, or open a picker.
- `PALETTE_COMMANDS` in `src/ui/menu/palette.ts` is the command catalog; keep suggestions, the palette, and dispatch in sync.
- Every menu (pickers, palette, themes, context menus, `/hosts` steps) is one `MenuState`: built in `menu/menu.ts`, given behavior in `menu/menuDefinitions.ts`, navigated by `MenuController`, rendered by `Menu` / `MenuBody`. Add a `MenuKind` and a definition; do not add another menu component, state field, or key branch.
- Host and group actions live in `hosts/hostActions.ts`, shared by context menus and `/hosts`. Forms, secrets, and confirmations render through `FormBody`, framed by `Modal` or the `/hosts` workspace.
- `/hosts` is a persistent two-pane workspace; keep its preview mounted across interactions. On short terminals it may use the full body height so embedded forms fit.
- Floating pickers, the command palette, and the theme picker dim the background but keep the prompt visible. Approval dialogs take over the transcript pane.
- Native OpenTUI `<select>` menus are intentionally gone. Use `SearchableList` for pickers, context menus, and answer choices. The prompt's slash-suggestion window is part of the input surface, not an overlay.
- OpenTUI owns selection, Markdown, scrolling, text editing, diffs, and list widgets. Do not reintroduce custom Markdown parsing, coordinate selection, or manual wrapping.

## Safety model

The safety layer is core. Do not weaken it to simplify UI work.

- All remote actions go through `ToolExecutor` and `ApprovalManager`, including every runbook step.
- Target containment is enforced in the engine, not only in prompts. Local files are a separate scope: workspace-contained file tools, never a selectable remote host.
- Each host resolves a `TargetProfile` (`src/core/profile.ts`) from `platform` and `shell`. The profile selects the execution wrapper, command classifier, file tools, and privilege model. `platform: auto` is resolved by fixed probes after connect and before classification (`src/core/targetRuntime.ts`); an unresolved host stays closed. An omitted platform in existing configs stays Linux `sh`; an unknown shell or mixed platform family must fail closed.
- File and command tools share one catalog and take an explicit `scope`: `local` for the launch workspace, `remote` with hosts from the target set. Route in one unified handler; do not add a second `local_*` tool family.
- Local writes, deletes, moves, mkdir, and uploads/downloads go through the capability policy and approvals. Local command execution is a model tool (`run_command` with `scope: "local"`); it always asks in build, is blocked in plan, and is not sandboxed to the workspace.
- Read-only network clients are limited to inventory hosts, loopback, and `safety.egressAllowlist`; other destinations are classified as `modifying`.
- Risk levels are `read-only`, `modifying`, and `destructive`. Unknown commands default to `modifying` and are marked `known: false`.
- Approval modes are `plan` and `build` (default), defined in `src/safety/modes.ts`.
- The mode is the single source of truth for command approval, write approval, multi-host confirmation, and plan-first behavior. Do not add separate approval switches unless explicitly requested.
- `plan` auto-runs read-only commands and blocks modifying and destructive commands and file writes. `build` auto-runs read-only commands and asks before every modifying, destructive, or unknown command, every write, and multi-host targets above `confirmThreshold`. SSH and sudo credentials always prompt.
- A configured `plan` profile is a hard lock that `/policy` cannot override.
- Never bypass audit, redaction, target checks, sudo prompting, host-key verification, or timeout/kill behavior.
- Headless `opsh exec` uses the same engine, executor, and gates, and fails closed: modifying, destructive, write, and plan approvals require explicit flags. `opsh attach` is operator-only and must never be exposed as a model tool, because a PTY bypasses risk classification.

## Conventions

- Follow [CONTRIBUTING.md](CONTRIBUTING.md) for branch names, pull requests, and local verification; do not push directly to `main`.
- TypeScript is strict. Use ESM imports with `.js` extensions in `.ts` / `.tsx` files.
- Keep source under `src/`; `dist/` is generated and gitignored.
- Preserve existing naming, formatting, and component patterns.
- Use v2 tokens (`text.*`, `background.*`, `border.*`, `scrollbar.*`, `hue.*`, `categorical`, `diff.*`, `syntax.*`, `markdown.*`, and feedback/action state colors). Never add raw colors or literal color props to panels.
- Use `GLYPHS`, `KEY_LABELS`, and `SPACING` from `src/ui/design.ts`; do not add one-off glyphs or key-hint wording. Dialog sizing and action fitting live in `src/ui/dialogActions.ts`.
- Tests use Vitest. Add or update tests for behavior changes, especially theme tokens/contrast, list windowing, command dispatch, menu state, policy behavior, and safety gates.
- Update docs for user-facing commands, keys, config, or security behavior: `docs/TUI.md`, `docs/CONFIGURATION.md`, `docs/DESIGN.md`, `SECURITY.md`.
- Do not commit secrets, credentials, or generated keys.

## Coding guidelines (Karpathy-derived)

Bias toward caution over speed; use judgment for trivial tasks.

- **Think before coding.** State assumptions. If multiple interpretations exist, present them. If something is unclear, stop and ask. Push back when a simpler approach is warranted.
- **Simplicity first.** Write the minimum code that solves the problem. No speculative features, single-use abstractions, unrequested configurability, or error handling for impossible scenarios.
- **Surgical changes.** Touch only what you must. Do not refactor unrelated code or rewrite adjacent formatting. Remove imports/variables/functions only when your change made them unused.
- **Goal-driven execution.** Define success criteria, state a short plan with a verification step per item, and loop until verified.
