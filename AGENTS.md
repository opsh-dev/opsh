# AGENTS.md

Guidance for coding agents. Deeper context lives in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), [docs/DESIGN.md](docs/DESIGN.md), and [SECURITY.md](SECURITY.md).

## Environment and verification

- Node.js 26.4+ (OpenTUI uses Node FFI). If the environment is older, say so explicitly and report only what you verified.
- Run `npm run typecheck`, `npm test`, and `npm run build` when TypeScript or packaging changed. Run `npm run lint` when imports, files, or cleanup changed.
- For TUI changes, run `npm run build && node scripts/tui-smoke.mjs` with steps that reach your change and read the screens it prints; see [Smoke-testing the TUI](docs/DEVELOPMENT.md#smoke-testing-the-tui). Report what you could not check: it cannot show colors, dimming, or themes, and does not use the mouse.
- TUI changes require real-terminal verification: focus, keyboard/mouse behavior, overlays, themes, transcript dimming, approval/`/hosts` forms, and `80x24` plus wide layouts. Fixture stories live in `src/ui/stories.ts`; the native component harness runs on Node 26.4+ or Bun and skips on older runtimes.

## Architecture

- Engine layers (`util → schema → llm → config → core → safety/ssh → tools → agent → protocol → server/client → update → cli`) may import only lower layers, and never `ui`. `test/unit/architecture.test.ts` enforces boundaries; update its named-module lists when moving or adding files it mentions.
- In `src/ui`, render modules and components never import `AppController`; only `App.tsx`, `keys.ts`, `clipboard.ts`, and `components/` may import React or OpenTUI. `AppController` exposes its focused controllers; call those directly, and add a method to it only to coordinate several of them.
- Every task, `/run`, and runbook runs in a task server (shared daemon or private server via `src/cli/taskServer.ts`); never add a second execution path. The UI may import `client`, `protocol`, and `update`, never `server` or `cli`.

## Safety

Do not weaken safety to simplify code; read `SECURITY.md` before changing policy, approvals, target profiles, redaction, audit, or SSH.

- All remote actions, including every runbook step, go through `ToolExecutor` and `ApprovalManager`. Target containment is enforced in the engine.
- `plan`/`build` mode is the single source of truth for approvals; configured `plan` is a hard lock. Never bypass audit, redaction, target checks, sudo/SSH prompts, host-key verification, or timeout/kill behavior. `opsh attach` is operator-only.
- File and command tools share one catalog with explicit `scope` (`local` workspace or `remote` hosts); do not add a second `local_*` tool family. Local commands ask in build unless `src/safety/localReads.ts` proves a read contained in the workspace, are blocked in plan, and are not sandboxed.
- `plan` allows only proven read-only remote commands; `build` asks before mutations, writes, and unknown commands. Unknown commands default to `modifying`.
- Internal hooks (`src/core/hooks.ts`) are observer-only: they must never alter decisions, results, records, or outcomes, or block execution.

## TUI rules

- Never hardcode colors, border styles, spacing, glyphs, or key-hint wording in panels. Use `src/ui/design.ts`, `useTheme()`, and v2 tokens; color literals live only in `src/ui/theme/assets/*.json`.
- Use shared primitives: `OverlayFrame`, `SearchableList`, `DialogActions`/`dialogActions`, `FormField`/`FormBody`, and `RiskBadge`. Add a shared action instead of inline footer strings.
- Every menu, picker, and context menu is a `MenuState` with a `MenuKind` and definition (`menu/menu.ts`, `menu/menuDefinitions.ts`, `MenuController`, `Menu`/`MenuBody`); do not add another menu component, state field, or key branch. Slash commands are cataloged in `PALETTE_COMMANDS`.
- OpenTUI owns Markdown, selection, scrolling, editing, diffs, and lists; do not reintroduce custom parsers, manual wrapping, or native select menus.
- Menus stay minimal (title and options; descriptions/subtitles/hints only when needed); approval dialogs never trim safety detail. Keep the main window and every overlay usable at `80x24`.
- The transcript is virtualized: keep row-local state in `useExpanded`, preserve object identity for unchanged turns and rows, and never mount the whole transcript.

## Conventions

- TypeScript is strict; use ESM with `.js` extensions on relative imports.
- Prefer focused modules and surgical changes; preserve existing patterns and remove imports only when your change makes them unused.
- Add or update tests for behavior changes, and update docs for user-facing commands, keys, config, or security behavior.
- Follow `CONTRIBUTING.md` for branches and pull requests; do not push to `main`; never commit secrets, credentials, or generated keys.

Bias toward caution over speed: state assumptions, keep the solution minimal, and verify before finishing.
