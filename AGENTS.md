# AGENTS.md

Guidance for coding agents working in this repository.

## Project

`opsh` is a terminal operator shell for remote Linux servers. It combines a full-screen OpenTUI TUI, SSH connection management, an LLM agent loop, and a safety layer for target containment, risk classification, approvals, redaction, timeouts, and audit logging.

## Requirements

- Node.js **26.4+** (OpenTUI uses Node FFI)
- npm
- The TUI must be tested in a real interactive terminal; unit tests cannot validate ANSI layout or focus behavior.

## Commands

```bash
npm install
npm run dev          # run the TypeScript entry point with tsx
npm run typecheck    # tsc --noEmit
npm test             # unit + integration tests
npm run test:unit    # test/unit only
npm run test:integration
npm run build        # compile to dist/ and mark dist/cli.js executable
```

Before handing off a change, run at minimum:

```bash
npm run typecheck
npm test
```

Run `npm run build` when changing TypeScript or packaging.

## Project layout

```text
src/
  cli.ts              CLI entry point and TUI launcher
  config/             XDG paths, config/hosts validation, defaults, rules
  core/               target resolution, task model, agent loop
    agent/            runTask, direct commands, tool dispatch, system prompt
  ssh/                ssh2 connection manager, jump hosts, known hosts
  llm/                provider interface, registry, Anthropic/OpenAI/Gemini
  safety/             risk classification, approvals, redaction, audit, sudo
  tools/              tool facade and executor handlers
  ui/                 OpenTUI components and controller facade
    components/       transcript, chrome, sidebar, menus, modal, toast
    *Controller.ts    interactions, navigation, hosts, command menus, agent runtime
test/
  unit/
  integration/        real sshd and Docker fixtures
docs/                 user and developer documentation
```

## Architecture rules

- The engine (`src/core`, `src/tools`, `src/safety`, `src/ssh`, `src/llm`, `src/config`) must not import from `src/ui`.
- In `src/ui`, keep dependencies one-way:
  `types.ts` / `state.ts` → pure rendering and controllers → `AppController.ts` → `App.tsx`.
- Render modules and components must not import `AppController.ts`. Pass state and callbacks instead.
- Only `App.tsx`, `keys.ts`, `clipboard.ts`, and `src/ui/components/` may import React or OpenTUI.
- `test/unit/architecture.test.ts` enforces these boundaries.

When adding behavior to `AppController`, prefer a focused controller/module and delegate from the facade rather than growing one large class.

## UI model

- Slash commands never take inline arguments. A command either runs an action, prints a report, or opens a picker.
- `PALETTE_COMMANDS` in `src/ui/palette.ts` is the command catalog. Keep slash suggestions, the command palette, and dispatch in sync.
- Parameterized commands use `CommandMenu` / `CommandMenuController`.
- `/hosts` is a persistent two-pane workspace: a live host/group preview plus a changing right pane for actions, pickers, forms, and confirmations. Keep the preview mounted across `/hosts` interactions.
- Floating pickers, the command palette, and the theme picker dim the header, sidebar, transcript, and prompt while open. Do not hide the prompt for these.
- Approval dialogs and unrelated interactions still take over the transcript pane.
- OpenTUI owns selection, Markdown, scrolling, text editing, diffs, and list widgets. Do not reintroduce custom Markdown parsing, coordinate selection, or manual wrapping.

## Safety model

The safety layer is a core feature. Do not weaken it to simplify UI work.

- All remote actions go through `ToolExecutor` and `ApprovalManager`.
- Target containment is enforced in the engine, not only in prompts.
- Risk levels are `read-only`, `modifying`, and `destructive`. Unknown commands default to `modifying` and are marked `known: false`.
- Approval modes are `read-only`, `standard`, `trusted`, and `unsafe`. Legacy config values `strict` and `balanced` map to `standard`; `yolo` maps to `unsafe`.
- The mode is the single source of truth for command approval, write approval, multi-host confirmation, and plan-first behavior. Do not add separate approval switches unless explicitly requested.
- `trusted` asks for destructive commands, unknown commands, writes, and multi-host targets.
- `unsafe` removes approval gates, but SSH and sudo credentials still prompt.
- A configured `read-only` profile is a hard lock that `/policy` cannot override.
- Never bypass audit, redaction, target checks, sudo prompting, host-key verification, or timeout/kill behavior.

## Conventions

- TypeScript is strict. Use ESM imports with `.js` extensions in `.ts` / `.tsx` files.
- Keep source files under `src/`; `dist/` is generated and gitignored.
- Preserve existing naming, formatting, and component patterns.
- Tests use Vitest. Add or update tests for behavior changes, especially command dispatch, menu state, policy behavior, and safety gates.
- Update docs when user-facing commands, keys, config, or security behavior changes. Primary docs: `docs/TUI.md`, `docs/CONFIGURATION.md`, `docs/DESIGN.md`, `SECURITY.md`.
- Do not commit secrets, credentials, or generated keys.
- Run `npx tsc -p tsconfig.json --noEmit --noUnusedLocals --noUnusedParameters` when cleaning up or moving code.

## Manual checks

For TUI changes, verify in a real terminal:

- focus movement between prompt, sidebar, menus, and forms;
- keyboard and mouse behavior;
- picker/menu sizing and scrolling;
- transcript visibility and background dimming;
- approval dialogs and `/hosts` embedded forms/confirmations;
- narrow-terminal behavior.
