# Contributing to opsh

Thanks for helping improve opsh. The project uses a pull-request workflow:
external contributors work from a fork, and maintainers use short-lived
branches in `opsh-dev/opsh`. Nothing lands on `main` outside a pull request.

## Before you start

- Open an issue before a large feature, an architectural change, or a change to
  the safety model. Small fixes, tests, and documentation can go straight to a
  pull request.
- Report security issues privately as described in [SECURITY.md](SECURITY.md).
  Do not open a public issue for a vulnerability.
- Keep each pull request focused on one concern. Separate refactors from
  behavior changes.

## Setup

Node.js 26.4 or newer, npm, and optionally Bun 1.4+ for standalone binaries are
required.

```bash
npm install
npm run dev        # tsx src/cli.ts
npm test
npm run build
```

The TUI needs a real interactive terminal. Non-interactive commands are
available through the CLI subcommands listed in
[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Workflow

1. Fork the repository if you do not have write access. Maintainers create a
   branch in the main repository instead of a fork.
2. Create a branch from an up-to-date `main`:

   ```text
   feat/<topic>
   fix/<topic>
   docs/<topic>
   refactor/<topic>
   test/<topic>
   chore/<topic>
   ```

   Add an issue number when one exists, for example
   `fix/123-upload-approval`.
3. Make the change, update tests and documentation, and run the local checks.
4. Open a pull request against `main` and fill in the template.
5. Address review comments. Maintainers squash-merge the pull request.

Do not push directly to `main`. Do not include version bumps in feature pull
requests; releases are cut separately.

## Local verification

Run the same checks as CI before opening or updating a pull request:

```bash
npm run typecheck
npx tsc -p tsconfig.json --noEmit --noUnusedLocals --noUnusedParameters
npm test
npm run build
npm pack --dry-run
```

When TypeScript, imports, or packaging changed, run the strict `tsc` command and
`npm run build`. When only tests or documentation changed, the relevant test
command is sufficient, but CI still runs the full set.

For TUI changes, also verify in a real terminal:

- focus movement between the prompt, sidebar, menus, and forms;
- keyboard and mouse behavior, including hover, click, wheel, and text
  selection;
- overlay sizing, scrolling, empty/loading states, and breadcrumbs;
- theme switching across mounted views, menus, borders, native controls, and
  Markdown;
- transcript visibility and background dimming;
- approval dialogs and `/hosts` embedded forms;
- `80x24` and a wide terminal, with no clipped borders or overlapping text.

## Pull request expectations

- Use a Conventional Commit title: `feat:`, `fix:`, `docs:`, `refactor:`,
  `test:`, or `chore:`.
- Explain the user-facing behavior and why the change is needed.
- State whether target containment, capability policy, approvals, sudo
  prompting, redaction, audit, or host-key verification changed.
- Include the commands you ran and any manual terminal checks.
- Update `docs/` and `SECURITY.md` when a command, key, configuration option, or
  security behavior changes.
- Do not include secrets, credentials, generated keys, or private host data.

## Safety changes

The safety layer is a primary feature, not an implementation detail. Do not
weaken target containment, approvals, redaction, audit, sudo prompting, or
host-key verification to simplify another part of the code. If a change affects
those controls, call it out explicitly in the pull request and include tests
that prove the new behavior.

## Dependency updates

Dependabot opens grouped minor and patch updates for npm and GitHub Actions.
Major updates are reviewed individually. Every dependency pull request must pass
the full CI workflow before it is merged.

## Releases

Maintainers create a release pull request; see the release section in
[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

1. From an up-to-date `main`, `npm run release -- minor` creates a
   `release/vX.Y.Z` branch, updates the version, pushes it, and opens a pull
   request.
2. After that pull request is merged, CI runs on `main`. When it succeeds, the
   auto-tag workflow creates and pushes `vX.Y.Z` and starts the release
   workflow.
3. If the tag is not created automatically, run
   `npm run release -- tag` from an up-to-date `main` as a manual fallback.

Release tags are created only from reviewed `main` commits with successful CI.
