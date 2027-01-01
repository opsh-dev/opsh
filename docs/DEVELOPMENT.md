# Development

## Setup

```bash
npm install
npm run dev       # tsx src/cli.ts
npm run typecheck
npm run lint
npm test
npm run build     # tsc to dist/
```

Node.js 26.4 or newer is required; OpenTUI uses Node's FFI. The TUI requires an
interactive terminal; non-interactive use is available through CLI subcommands
such as `hosts`, `models`, `audit`, `config`, `sessions`, `runs`, `exec`, and
`attach`.

npm 12 and newer block dependency lifecycle scripts by default. A fresh `npm ci`
with those versions warns that `esbuild`, `ssh2`, and `cpu-features` were
skipped; installs and tests still work because esbuild uses its platform package
and `ssh2` falls back to pure JavaScript. To build the optional native crypto
binding, approve the scripts and rebuild:

```bash
npm install-scripts approve esbuild ssh2 cpu-features
npm rebuild
```

The npm version bundled with Node 26.4 predates this policy, so this only
applies if you installed a newer npm separately.

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Run the TypeScript entry point directly with `tsx`. |
| `npm run build` | Compile to `dist/` and mark the CLI executable. |
| `npm run build:binary` | Build a standalone binary with Bun (requires Bun 1.4+). |
| `npm run typecheck` | Type-check without emitting files. |
| `npm run lint` | Strict TypeScript check with unused-local and unused-parameter errors. |
| `npm test` | Run unit and integration tests. |
| `npm run test:unit` | Run only `test/unit`. |
| `npm run test:integration` | Run only `test/integration`. |
| `npm run test:hosts` | Run the SSH tests against disposable containers. See [Disposable hosts](#disposable-hosts). |
| `npm run release` | Create a release pull request or manually tag a release. See [Releases](#releases). |

## Project layout

```text
src/
  cli.ts          CLI entry point and TUI launcher
  cli/            non-interactive subcommands, loaded on demand
    args.ts       command-line argument parsing
    spec.ts       declarative command specs, dispatch table, and generated help
    services.ts   one-shot config and host assembly
    taskServer.ts picks the shared daemon or starts a private task server
    daemonRun.ts  terminal rendering and approval prompts for daemon runs
    commands/     hosts, models, audit, config, sessions, runs, runbook (list/show/validate/run),
                  exec, attach, daemon, upgrade, uninstall
  util/           XDG paths, errors, tones, file-format versions, terminal-safe text, small shared helpers
  schema/         canonical Zod schemas and inferred types for sessions, messages, approvals, targets
  llm/            provider interface, metadata registry, model config, catalog, transport helpers
  config/         config/hosts validation, SSH import, rules
  core/           target resolution, groups, local workspace, shared task and approval types,
                  and the observer-only hook registry (core/hooks.ts)
  safety/         risk classifier, capability policy, path rules, approvals, redaction, hash-chained audit, sudo
  ssh/            ssh2 connection manager, jump hosts, proxy commands, known hosts, operator PTY
  tools/          tool facade, target enforcement
    executor/     run_command, file backend/operations, ask/plan/summarize handlers, shared result/audit/diff helpers
    runs/         run supervisor (ids, lifecycle, stop) and durable run journal
  agent/          agent facade, task loop, direct commands, runbooks, system prompt, context, session store
    context.ts    facade for turn projection, conversation context, and budget helpers
    turnProjection.ts  task/tool results → durable ContextTurn projection
    conversation.ts    cross-task ConversationContext and prompt-context assembly
    contextBudget.ts   shared clipping and summary budget helpers
    session.ts    JSONL session store; session schemas live in schema/session.ts
    services.ts   config/SSH/tool assembly shared by the TUI and headless runs
    headless.ts   flag-based HeadlessApprover for non-interactive runs
    runbooks.ts   runbook schema, loader, variables, target containment, preview
    rollout.ts    batches, rollout report, and resume of rolling runbooks
    runbookRunner.ts  sequential runbook execution through the normal executor
  protocol/       HTTP/SSE wire types, validation schemas, route table, registration, and health
  server/         task server: HTTP API, client registry, runs, interactions, services
  client/         task-server client, run streams, discovery
  update/         release checking, download, verification, and installation shared by CLI and TUI
  ui/             OpenTUI components and controller facade
    theme.ts      facade for the v2 theme engine
    theme/        schema, resolver, registry, system palettes, JSON assets
    design.ts     shared border, spacing, overlay, glyph, and key-hint constants
    components/   OverlayFrame, DialogActions, SearchableList, Menu, FormBody, transcript, chrome, sidebar, modal, toast
    transcript/   items, block grouping, virtual rows, event stream
    menu/         menu models, definitions, controller, palette
    models/       model and provider choices, stored keys
    hosts/        host and group actions, forms, sidebar model
    interaction/  approvals, secrets, confirmations, and form queue
    session/      session load/save/new/resume, tab labels, per-tab view state,
                  pure view building, and session picker shortcuts
    modelSession.ts  provider, active model, effort, context window, /btw, titles
    dialogViewController.ts  floating dialog scroll/copy state
    stories.ts    fixture states for pure and native TUI story tests
    input/        keys, slash commands, prompt text, mouse, clipboard
test/
  support/        shared fixtures, mock LLM provider, recorded-LLM replay, and TUI story harness
  fixtures/       fake MCP server and recorded provider SSE exchanges
  unit/           mirrors src/
  integration/    real OpenSSH fixtures and Docker fixture
scripts/          release, packaging, and version helpers
.github/          CI and release workflows
docs/             user and developer documentation
```

The engine must not import from `src/ui`, and its folders are layered: `util` → `schema` → `llm` → `config` → `core` → `safety`, `ssh` → `tools` → `agent` → `protocol` → `server`, `client` → `update` → `cli`. Each folder may import only lower layers. The UI may import `client`, `protocol`, `update`, and lower engine folders, but never `server` or `cli`. Tests exercise the engine without a terminal.

In `src/ui`, keep the dependency direction one-way: `state.ts` and each feature's `types.ts` → pure rendering and controllers → `AppController.ts` → `App.tsx`. Render modules must import types from `state.ts` or a feature's `types.ts`, not from the controller. When a controller file grows a new reason to change, split that reason into its own module and expose it from `AppController` rather than adding another block or a pass-through method there.

`test/unit/architecture.test.ts` enforces these boundaries: engine folders import only lower layers, render modules and pure logic must not import stateful modules, `state.ts` and feature `types.ts` files stay at the bottom, only `App.tsx` and `keys.ts` import `AppController`, and only `App.tsx`, `keys.ts`, `clipboard.ts`, and `components/` may import React or OpenTUI. It also fails when a module it names has moved.

## Tests

Unit tests cover:

- target expressions and glob matching;
- risk classification, capability policy, and approval behavior;
- sensitive/critical path classification;
- local workspace containment, traversal/symlink refusal, and local read/write tools;
- secret redaction and credential-key matching;
- audit hash chaining and verification;
- reconnect backoff;
- known-hosts and SSH config parsing;
- model registry, provider presets, OpenAI-compatible/Responses/Gemini providers, retry and usage accounting, native Markdown rendering, prompt and modal editor state, and transcript grouping;
- the agent loop with a scripted provider, including target escapes, plan gating, denials, skipped hosts, and secret leakage;
- durable sessions: append-only turn logs, v1 migration, turn identity/parent chains, native turn messages, crash checkpoints, branch selection, labels, fork, the session-tree picker, and the prompt turn context menu;
- runbook parsing, variables, target containment, previews, and stop-on-failure behavior;
- internal observer hooks for approvals, tools, tasks, and audit;
- recorded provider SSE exchanges for OpenAI-compatible, OpenAI Responses, Gemini, and malformed streams;
- fixture-driven TUI stories, layout/view-model checks at `80x24` and wide sizes, and native OpenTUI
  component rendering when the runtime supports Node FFI (Node 26.4+ or Bun).

Integration tests start real `sshd` processes with generated keys. They verify key auth, concurrent channels, multiple hosts, jump hosts, host-key refusal, auth failure, SFTP read/write, and remote timeout kills.

### Disposable hosts

`npm run test:hosts` starts containers with podman or docker and runs the SSH suites against them, with a real `sudo` and the tools of each distribution. It uses its own keys and temporary directories, and removes the containers at the end; the images (`localhost/opsh-disposable`) stay as a cache.

```bash
npm run test:hosts                    # debian, alpine, rocky, and slow
npm run test:hosts -- alpine rocky    # only these
```

`slow` is Debian behind a link that adds 50 ms each way. Run this after changing SSH, sudo, file tool, or transfer code; CI runs only `alpine` and `rocky`, which differ most from its Ubuntu runner. Run `slow` yourself after changing transfer or connection code; if it fails, `debian` tells whether the delay is the cause. To add a distribution, add it to `TARGETS` in `scripts/test-hosts.mjs`. macOS, Windows, and vendor targets are not covered.

### Docker fixture

Run the Docker fixture when containers are preferred:

```bash
cd test/integration/docker
ssh-keygen -q -t ed25519 -N '' -f /tmp/opsh-test-key
export OPSH_TEST_PUBKEY="$(cat /tmp/opsh-test-key.pub)"
docker compose up -d --build
```

See [the Docker fixture README](../test/integration/docker/README.md) for the full sequence and the optional Docker-backed Vitest command.

## TUI notes

- The TUI uses OpenTUI's alternate screen. The terminal's scrollback is not used while the app runs.
- The prompt has a max-height input window. The transcript viewport is a fixed-height box; wheel and PageUp/PageDown update `scrollBack`.
- OpenTUI owns selection, Markdown rendering, scrolling, text editing, diffs, and list widgets. Keep application code to transcript grouping, controller state, slash completion, and submit routing. Do not reintroduce coordinate-based selection, a custom Markdown parser, or manual text wrapping.
- When changing layout code, keep the prompt and header `flexShrink={0}` and leave shrinking to the transcript viewport.
- Test rendering changes in a real terminal; unit tests cannot validate ANSI layout. Start with the smoke script below, then check by hand what it cannot see.

### Smoke-testing the TUI

`scripts/tui-smoke.mjs` runs the built TUI in tmux against a fake local model and prints the screen as text. It needs tmux and Node 26.4+, but no API key. Each run uses a temporary `HOME` and its own tmux server, and removes both afterwards, so your configuration, sessions, and hosts are not touched.

```bash
npm run build
node scripts/tui-smoke.mjs     # prompt, approval, and finished turn at 80x24 and 160x50
```

`--scenario hidden-text` checks instead that an approval and an answer show invisible characters as escapes.

Pass steps to check something else. They run in order at each size, and the script exits `1` with the current screen when a `wait:` or `gone:` step times out. After the steps it closes the terminal and fails if opsh is still running 10 seconds later:

```bash
node scripts/tui-smoke.mjs --size 80x24 'wait:Ask anything' key:C-p sleep:300 shot:palette
```

Run it with `--help` for every step. If your default Node is older, install a copy outside the repository and pass it:

```bash
npm install --prefix /tmp/node26 node@26
node scripts/tui-smoke.mjs --node /tmp/node26/node_modules/node/bin/node
```

A text capture does not show colors, dimming, or themes, and the script does not use the mouse or connect to hosts. Check those by hand.

## Performance

- **Transcript rows are virtualized.** `transcriptRows.ts` flattens turns into rows, `virtualRows.ts` picks the rows within one viewport of the visible area, and `Transcript.tsx` mounts only those. Everything else is blank space of the same height. Native layout and paint cost follows the number of mounted nodes, so never mount the whole transcript.
- **Identity drives re-rendering.** `TranscriptTurnCache` and `buildTranscriptRows` return the same objects for unchanged turns and rows, and `RowFrame` is memoized. Do not create new row or block objects for unchanged data, and pass stable callbacks (`useStableCallback`) to memoized panels.
- **Rows can unmount at any time.** Keep row-local state in `useExpanded`, not `useState`.
- **Hot paths run per stream chunk.** Host output is scanned on every chunk, so prefer native string methods over per-character loops.
- **Startup.** `cli.ts` loads only what the command needs, the Anthropic SDK and `ssh2` load on first use, `startup.ts` binds native symbols on first call, and compiled code is cached in `~/.cache/opsh/code`. React's production build is used unless `NODE_ENV` is set; run with `NODE_ENV=development` for React warnings, and never measure performance that way.

## Adding a provider

Implement the `LLMProvider` interface in `src/llm/`, register the provider kind
in `src/llm/config.ts` and `src/llm/registry.ts`, and add validation plus tests.
Add a preset in `src/llm/presets.ts` for fixed base URLs or key names, and map
catalog providers in `src/llm/catalogSource.ts`. Provider construction must not
write secrets. Local providers should support cancellation and streaming tool
calls if they are intended to drive the agent.

## Contributing and review workflow

Contributions follow [CONTRIBUTING.md](../CONTRIBUTING.md). External
contributors work from a fork; maintainers use short-lived branches in the main
repository. Every change lands through a pull request.

Recommended `main` protection:

- require a pull request before merging;
- require the CI verify job (`Typecheck, test, build`);
- require the branch to be up to date and conversations to be resolved;
- require linear history and prefer squash merges;
- block force pushes and branch deletion;
- require no approvals while the project has one maintainer, and one approval
  after a second regular maintainer joins.

Dependabot opens grouped minor and patch updates for npm and GitHub Actions;
major updates are reviewed individually and every dependency pull request goes
through CI. Create the `dependencies` and `github-actions` labels in repository
settings so Dependabot can apply them.

### Protected `main`

Do not push feature, fix, or version-bump commits directly to `main`. Releases
also land through a pull request; see [Releases](#releases).

## Packaging

`npm run build` writes the executable to `dist/cli.js`. The package includes
`dist`, `README.md`, `SECURITY.md`, and `docs`, and is published as
`@opsh-dev/opsh`.

The primary distribution is a standalone binary built with Bun, because the npm
package requires Node.js 26.4+ for `node:ffi`:

```bash
npm run build:binary
./dist/opsh --version
```

## Releases

Releases are tag-driven and use a release pull request so `main` stays
protected.

### Create the release pull request

From an up-to-date `main`:

```bash
git switch main
git pull --ff-only
npm run release -- minor
```

The script checks for a clean `main` that matches `origin/main`, runs typecheck,
strict tsc, tests, and build, creates `release/vX.Y.Z`, updates `package.json`,
`package-lock.json`, and `OPSH_VERSION`, commits the bump, pushes the branch, and
opens a pull request with `gh` when available. Use `--dry-run` to preview the
steps, `--no-push` to stop after the local branch and commit, `--no-pr` to print
the compare URL instead of creating the pull request, `--skip-checks` only when
CI already passed, and `--yes` for non-interactive use.

Review and merge the pull request after CI passes.

### Tag and publish

After the release pull request is merged, CI runs on `main`. When it succeeds,
`.github/workflows/auto-tag.yml` creates the annotated `vX.Y.Z` tag and
dispatches the release workflow. No manual tag step is needed in the normal
path. The workflow only acts when the merge commit changes the `package.json`
version; ordinary `main` commits are ignored. It uses the repository
`GITHUB_TOKEN`; no release PAT is required. If tag protection blocks it, use the
manual fallback.

If the tag is not created automatically, wait for `main` CI to pass and use the
manual fallback:

```bash
git switch main
git pull --ff-only
npm run release -- tag
```

Tag mode checks that `main` is clean and current, that `OPSH_VERSION` matches
`package.json`, and, when `gh` is available, that CI passed for `HEAD`; it then
creates the annotated `vX.Y.Z` tag and pushes it. Use `--dry-run` or
`--no-push` for a preview or a local-only tag.

Pushing a `v*` tag or dispatching `.github/workflows/release.yml` runs it, and
it:

1. checks that the tag matches the package version and that CI passed for the
   tag commit on `main`, reusing that result instead of repeating the full
   suite;
2. builds and smoke-tests `opsh-<os>-<arch>[-musl].gz` for Linux (glibc and
   musl), macOS, and Windows; musl binaries are tested inside an Alpine
   container;
3. publishes `@opsh-dev/opsh` to npm with provenance (trusted publishing, no
   `NPM_TOKEN`);
4. creates the GitHub release with the binaries and `SHA256SUMS`.

### One-time release setup

Make the repository public, configure the npm trusted publisher for
`@opsh-dev/opsh` (repository `opsh-dev/opsh`, workflow `release.yml`), and set
GitHub Pages to deploy from Actions for the `site/` directory and the
`opsh.dev` domain.

## Upgrade and uninstall

`opsh upgrade` downloads the asset for the running platform from the latest
release, verifies it against `SHA256SUMS`, replaces the binary atomically, and
runs `opsh --version` as a smoke test before deleting the previous copy.
Installations managed by npm upgrade through
`npm install -g @opsh-dev/opsh@latest`; Homebrew and Scoop installs are
refused. The TUI `/upgrade` command reuses the same `checkForUpdate()` and
`upgrade()` functions; it runs one launch-time check for the header badge
(`ui.checkForUpdates`) and otherwise only checks when the operator invokes the
command. `upgrade()` reports stages and download bytes through `onProgress`;
the CLI renders them in place when stdout is a terminal, and the TUI dialog
throttles them into a small bar.

After an install, `src/cli/daemonUpgrade.ts` offers to restart a shared daemon
that still runs the old release. It runs `opsh daemon restart --wait` in the
newly installed opsh, because the old process may not speak the new daemon's
protocol. The new opsh reaches the old daemon through `client/lifecycle.ts`,
which uses only `daemon.info` and `daemon.stop`: keep those two routes
compatible when you bump `PROTOCOL_VERSION`.

`opsh uninstall` removes the installed binary and the installer's PATH block.
With `--purge` it also deletes `~/.config/opsh`, `~/.local/share/opsh`, and
`~/.cache/opsh`; `--dry-run` prints the plan, and `--purge` requires `--yes`
when stdin is not a terminal.

To test the installer or updater against an unreleased build, publish a
prerelease (drafts are not publicly downloadable) and set `OPSH_VERSION` to its
tag.
