# AGENTS.md

Guidance for coding agents working in this repository.

## Project and requirements

`opsh` is a terminal operator shell for remote Linux servers: an OpenTUI TUI, SSH connection management, an LLM agent loop, and a safety layer for target containment, risk classification, approvals, redaction, timeouts, and audit logging.

- Node.js **26.4+** (OpenTUI uses Node FFI) and npm.
- TUI changes must be checked in a real interactive terminal; unit tests cannot validate ANSI layout or focus behavior.

## Commands and verification

```bash
npm install
npm run dev          # TypeScript entry point with tsx
npm run typecheck    # tsc --noEmit
npm test             # unit + integration tests
npm run test:unit
npm run test:integration
npm run build        # compile to dist/ and mark dist/cli.js executable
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
  cliCommands.ts      non-interactive subcommands, loaded on demand
  startup.ts          code cache and lazy native bindings
  config/ core/ ssh/ llm/ safety/ tools/   engine
  ui/
    theme.ts          facade for the v2 theme engine
    theme/            theme schema, resolver, registry, and JSON assets
    design.ts         borders, spacing, overlay widths, glyphs, key hints
    components/       shared primitives, transcript, chrome, sidebar, menus, modal
    *Controller.ts    interactions, navigation, hosts, menus, agent runtime
test/
  unit/
  integration/        real sshd and Docker fixtures
docs/                 user and developer documentation
```

## Architecture rules

- The engine (`config/`, `core/`, `ssh/`, `llm/`, `safety/`, `tools/`) must not import from `src/ui`.
- In `src/ui`, dependencies flow one way: `types.ts` / `state.ts` → pure rendering and controllers → `AppController.ts` → `App.tsx`.
- Render modules and components must not import `AppController.ts`; pass state and callbacks.
- Only `App.tsx`, `keys.ts`, `clipboard.ts`, and `src/ui/components/` may import React or OpenTUI.
- `test/unit/architecture.test.ts` enforces these boundaries.
- Color literals live in `src/ui/theme/assets/*.json` theme documents. TypeScript theme modules must derive colors from those documents. Components read the resolved v2 model with `useTheme()`.
- `src/ui/design.ts` owns border style, spacing, overlay widths, glyphs, and key-hint wording; do not hardcode those in panels.
- Menus, pickers, workspaces, and modals use `OverlayFrame`; picker/menu/answer lists use `SearchableList`; overlay footers use `KeyHints`; approval risk labels use `RiskBadge`.
- Overlay borders use `OverlayFrame`'s semantic `tone` (`neutral`, `accent`, `info`, `warning`, `danger`), never a raw color. Text inputs in overlays use `FormField`; inline choice rows use `InlineChoices`. Footer hints come from `HINTS`; add a new entry rather than an inline `{ keys, label }`.
- Menus stay minimal: a title and options. Add a description only when a label is not enough, a subtitle only for a warning, and a hint only for an unconventional key (never arrows, Enter, or Esc). Offer only context-menu actions that apply. The current value is a `●` left of its label; widths follow the content. Approval dialogs are exempt: never trim safety information.
- Keep the main window and every overlay usable at `80x24`; long content scrolls instead of clipping borders.
- The transcript is virtualized: rows mount only near the viewport, so keep row-local state in `useExpanded` and preserve object identity for unchanged turns and rows. See "Performance" in `docs/DEVELOPMENT.md`.
- Prefer a focused controller/module and delegate from `AppController` rather than growing the facade.

## UI model

- Slash commands never take inline arguments. They run an action, print a report, or open a picker.
- `PALETTE_COMMANDS` in `src/ui/palette.ts` is the command catalog; keep suggestions, the palette, and dispatch in sync.
- Every menu (pickers, palette, themes, context menus, `/hosts` steps) is one `MenuState`: built in `menu.ts`, given behavior in `menuDefinitions.ts`, navigated by `MenuController`, rendered by `Menu` / `MenuBody`. Add a `MenuKind` and a definition; do not add another menu component, state field, or key branch.
- Host and group actions live in `hostActions.ts`, shared by context menus and `/hosts`. Forms, secrets, and confirmations render through `FormBody`, framed by `Modal` or the `/hosts` workspace.
- `/hosts` is a persistent two-pane workspace; keep its preview mounted across interactions. On short terminals it may use the full body height so embedded forms fit.
- Floating pickers, the command palette, and the theme picker dim the background but keep the prompt visible. Approval dialogs take over the transcript pane.
- Native OpenTUI `<select>` menus are intentionally gone. Use `SearchableList` for pickers, context menus, and answer choices. The prompt's slash-suggestion window is part of the input surface, not an overlay.
- OpenTUI owns selection, Markdown, scrolling, text editing, diffs, and list widgets. Do not reintroduce custom Markdown parsing, coordinate selection, or manual wrapping.

## Safety model

The safety layer is core. Do not weaken it to simplify UI work.

- All remote actions go through `ToolExecutor` and `ApprovalManager`.
- Target containment is enforced in the engine, not only in prompts.
- Risk levels are `read-only`, `modifying`, and `destructive`. Unknown commands default to `modifying` and are marked `known: false`.
- Approval modes are `read-only`, `standard`, `trusted`, and `unsafe`. Legacy values `strict` and `balanced` map to `standard`; `yolo` maps to `unsafe`.
- The mode is the single source of truth for command approval, write approval, multi-host confirmation, and plan-first behavior. Do not add separate approval switches unless explicitly requested.
- `trusted` asks for destructive commands, unknown commands, writes, and multi-host targets. `unsafe` removes approval gates, but SSH and sudo credentials still prompt.
- A configured `read-only` profile is a hard lock that `/policy` cannot override.
- Never bypass audit, redaction, target checks, sudo prompting, host-key verification, or timeout/kill behavior.

## Conventions

- TypeScript is strict. Use ESM imports with `.js` extensions in `.ts` / `.tsx` files.
- Keep source under `src/`; `dist/` is generated and gitignored.
- Preserve existing naming, formatting, and component patterns.
- Use v2 tokens (`text.*`, `background.*`, `border.*`, `scrollbar.*`, `hue.*`, `categorical`, `diff.*`, `syntax.*`, `markdown.*`, and feedback/action state colors). Never add raw colors or literal color props to panels.
- Use `GLYPHS`, `KEY_LABELS`, `HINTS`, and `SPACING` from `src/ui/design.ts`; do not add one-off glyphs or key-hint wording.
- Tests use Vitest. Add or update tests for behavior changes, especially theme tokens/contrast, list windowing, command dispatch, menu state, policy behavior, and safety gates.
- Update docs for user-facing commands, keys, config, or security behavior: `docs/TUI.md`, `docs/CONFIGURATION.md`, `docs/DESIGN.md`, `SECURITY.md`.
- Do not commit secrets, credentials, or generated keys.

## Coding guidelines (Karpathy-derived)

Bias toward caution over speed; use judgment for trivial tasks.

- **Think before coding.** State assumptions. If multiple interpretations exist, present them. If something is unclear, stop and ask. Push back when a simpler approach is warranted.
- **Simplicity first.** Write the minimum code that solves the problem. No speculative features, single-use abstractions, unrequested configurability, or error handling for impossible scenarios.
- **Surgical changes.** Touch only what you must. Do not refactor unrelated code or rewrite adjacent formatting. Remove imports/variables/functions only when your change made them unused.
- **Goal-driven execution.** Define success criteria, state a short plan with a verification step per item, and loop until verified.
