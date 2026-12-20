# opsh packages

Packages distribute reusable skills, custom slash commands, runbooks, and themes as one versioned unit. They are declarative: the first packages version does **not** execute JavaScript/TypeScript extensions, hooks, or custom tools. Everything a package provides is loaded through the existing resource loaders and remains advisory or validated exactly as if it were placed in your own config directories.

## Configuration files

| Purpose | Location |
| --- | --- |
| User declarations | `~/.config/opsh/packages.yaml` |
| Project declarations | `<workspace>/.opsh/packages.yaml` (requires `opsh trust`) |
| Lock and installed copies | `~/.local/share/opsh/packages/` |
| Hash-based project trust | `~/.local/share/opsh/trusted-projects.json` |

`$XDG_CONFIG_HOME` and `$XDG_DATA_HOME` replace those defaults. Project declarations are ignored until the project is trusted; trust covers both `.opsh/mcp.yaml` and `.opsh/packages.yaml`, and editing either file invalidates the trust entry until you review it and run `opsh trust` again.

```yaml
version: 1
packages:
  - source: ./my-opsh-package
  - source: npm:@example/opsh-nginx@1.0.0
  - source: git:github.com/example/opsh-nginx@v1
    enabled: false
```

`enabled: false` keeps a declaration and its lock entry/install untouched while skipping it during resource discovery. A plain string entry is also accepted and treated as enabled.

## Sources

- **Local path:** `./pkg`, `../shared/pkg`, or an absolute path. The path is resolved at install time and stored as a canonical path in the lock; local packages are referenced where they are, not copied. Their contents are hashed, so local edits are detected on load and skipped with a warning until you run `opsh packages update`.
- **npm:** `npm:<specifier>`, for example `npm:@example/opsh-nginx@1.0.0`. The installer runs npm with `--ignore-scripts`, `--no-package-lock`, `--no-audit`, `--no-fund`, and `--omit=dev`; lifecycle scripts never run. The installed package directory is copied into content-addressed storage under `~/.local/share/opsh/packages/installed/<hash>/`.
- **git:** `git:<repository>[@ref]`, for example `git:github.com/example/opsh-nginx@v1`. A local repository path is also supported. Clones use `git` with terminal prompting disabled (`GIT_TERMINAL_PROMPT=0` and SSH `BatchMode=yes` unless you set `GIT_SSH_COMMAND`), then `.git` is excluded from the stored package copy. Pin a tag or commit with `@ref` when reproducibility matters.

Installed npm/git package copies are keyed by a SHA-256 tree hash (path names, regular-file contents, and symlink targets; `.git` and `node_modules` are excluded). The lock records that hash, and loading verifies it again before exposing resources. Changed contents are skipped with a warning until `opsh packages update`.

## Package manifest

Every package is a directory with a `package.json`:

```json
{
  "name": "@example/opsh-nginx",
  "version": "1.0.0",
  "description": "Nginx review helpers",
  "opsh": {
    "skills": ["skills"],
    "commands": ["commands"],
    "runbooks": ["runbooks"],
    "themes": ["themes"]
  }
}
```

The `opsh` object is optional. Without it, opsh discovers conventional directories `skills/`, `commands/`, `runbooks/`, and `themes/` when they exist. With it, each listed path is relative to the package root; absolute paths, `..` traversal, symlinks, and non-directory resources are rejected or skipped with a warning. `name` defaults to the directory name and `version` to `0.0.0`.

Resource formats are unchanged:

- `skills/<id>/SKILL.md` — frontmatter with `name`/`description`, same limits and redaction as user/project skills.
- `commands/<name>.md` — optional frontmatter with `description` and `argument-hint`, expanded as a normal prompt; built-in command names remain reserved.
- `runbooks/*.yaml` — runbook v2 documents, validated with the normal schema and executed only through the safe command path.
- `themes/*.json` — v2 theme documents validated by the theme engine.

Package-provided resources are reported with their package name in `/context`. Package runbooks cannot be deleted from the TUI or `runbook` CLI; edit or remove the package instead. `opsh trust`/`untrust` paths and the MCP config are unaffected.

## Precedence

Resources are layered from lowest to highest precedence within each scope, with project overriding user:

1. User package resources
2. User local files (`~/.config/opsh/...`)
3. Project package resources
4. Project local files (`<workspace>/.opsh/...`)

Later roots win for the same skill id, command name, runbook id, or theme id. Package resources therefore never hide your local overrides, while trusted project packages can override user configuration.

## CLI

```bash
opsh packages add ./my-opsh-package
opsh packages add npm:@example/opsh-nginx@1.0.0
opsh packages add git:github.com/example/opsh-nginx@v1
opsh packages add ./shared --project

opsh packages list
opsh packages list --json
opsh packages update          # reinstall/re-hash all declared packages
opsh packages update ./pkg    # update selected declarations
opsh packages remove ops-pack
opsh packages remove ./shared --project
```

- `add` installs first, then writes the declaration and lock atomically. Existing declarations require `--force` to replace.
- `list` shows each declaration's scope, installation state (`installed`, `missing`, `changed`, `disabled`, `error`), name/version, source, and resource counts. `--json` is machine-readable and never includes credentials.
- `update` re-resolves enabled declarations, refreshes lock entries/hashes, prunes removed or disabled entries for the selected scope, and reports per-package errors without aborting other packages. It never installs from an untrusted project `packages.yaml`; trust the project first.
- `remove` accepts a source or an installed package name, deletes the declaration and lock entry, and removes unreferenced content-addressed copies.

`opsh packages add --project` and `opsh packages remove --project` remind you to run `opsh trust` because they change `.opsh/packages.yaml`.

## TUI

- `/packages` lists loaded packages with version, scope, and source, and warns when declarations are missing or changed.
- `/context` includes each package, source, resource counts, package warnings, and resource provenance (`package <name>` on skills/commands).
- `/status` shows loaded package names and versions.
- `/reload` re-reads package declarations and locks, refreshes commands, context sources, themes, and MCP connections, and reconnects MCP servers. Run `opsh packages update` first when a package's contents changed.

## Safety model

- Packages contain no executable extension runtime in this release. They cannot register tools, intercept approvals, change the tool catalog, or alter policy; they can only contribute the same declarative resources already supported by opsh.
- `npm` lifecycle scripts and git hooks never run; `.git` is not stored in installed copies.
- Project package declarations require `opsh trust`, and the trust record invalidates when `.opsh/packages.yaml` changes.
- Installed package content is hash-checked before use; changed local, npm, or git content is skipped until an explicit `opsh packages update`.
- Limits still apply: skill/command/runbook/theme sizes, redaction, context limits, runbook approvals, and skills-as-guidance rules are unchanged.
- MCP server presets in packages are not included in this first packages version; configure MCP servers through `mcp.yaml`/`opsh mcp`. See [MCP](MCP.md).
