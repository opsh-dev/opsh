import os from 'node:os';
import path from 'node:path';

function homeDir(): string {
  return process.env.HOME || os.homedir();
}

function xdgConfigHome(): string {
  return process.env.XDG_CONFIG_HOME || path.join(homeDir(), '.config');
}

function xdgDataHome(): string {
  return process.env.XDG_DATA_HOME || path.join(homeDir(), '.local', 'share');
}

export function configDir(): string {
  return path.join(xdgConfigHome(), 'opsh');
}

export function dataDir(): string {
  return path.join(xdgDataHome(), 'opsh');
}

export function cacheDir(): string {
  const base = process.env.XDG_CACHE_HOME || path.join(homeDir(), '.cache');
  return path.join(base, 'opsh');
}

export function expandHome(input: string): string {
  if (input === '~') return homeDir();
  // Accept both separators because Windows SSH configs commonly use `~\`.
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    const rest = input.slice(2).split(/[\\/]+/).filter(Boolean);
    return path.join(homeDir(), ...rest);
  }
  return input;
}

/**
 * Render a path under the user's home directory as `~/...` for display.
 * Accepts both separators so Windows paths shorten correctly. Falls back to
 * the input when it is outside home or when home is a filesystem/drive root.
 */
export function shortenHomePath(target: string, home = os.homedir()): string {
  if (!target || !home) return target;
  const strip = (value: string) => value.replace(/[\\/]+$/, '');
  const base = strip(home);
  if (!base || /^[A-Za-z]:$/.test(base)) return target;
  const normalize = (value: string) =>
    process.platform === 'win32'
      ? strip(value).replace(/\//g, '\\').toLowerCase()
      : strip(value);
  const normalizedBase = normalize(home);
  const normalizedTarget = normalize(target);
  if (!normalizedBase) return target;
  if (normalizedTarget === normalizedBase) return '~';
  if (!normalizedTarget.startsWith(normalizedBase)) return target;
  const next = normalizedTarget.charAt(normalizedBase.length);
  if (next !== '/' && next !== '\\') return target;
  return `~${target.slice(normalizedBase.length)}`;
}

export function configPath(): string {
  return path.join(configDir(), 'config.yaml');
}

/** User-level AGENTS.md guidance; loaded for every task. */
export function userAgentsPath(): string {
  return path.join(configDir(), 'AGENTS.md');
}

/** Project-level AGENTS.md at the launch workspace root. */
export function projectAgentsPath(cwd = process.cwd()): string {
  return path.join(cwd, 'AGENTS.md');
}

/** User skill directories containing `SKILL.md`. */
export function userSkillsDir(): string {
  return path.join(configDir(), 'skills');
}

/** Project-local skill directories; same ids override user skills. */
export function projectSkillsDir(cwd = process.cwd()): string {
  return path.join(cwd, '.opsh', 'skills');
}

/** User custom slash-command templates. */
export function userCommandsDir(): string {
  return path.join(configDir(), 'commands');
}

/** Project custom slash-command templates; same names override user commands. */
export function projectCommandsDir(cwd = process.cwd()): string {
  return path.join(cwd, '.opsh', 'commands');
}

export function hostsPath(): string {
  return path.join(configDir(), 'hosts.yaml');
}

export function rulesDir(): string {
  return path.join(configDir(), 'rules');
}

/** User runbooks, one YAML document per procedure. */
export function runbooksDir(): string {
  return path.join(configDir(), 'runbooks');
}

/** Project-local runbooks; same ids override the user directory. */
export function projectRunbooksDir(cwd = process.cwd()): string {
  return path.join(cwd, '.opsh', 'runbooks');
}

/** User-level MCP server configuration. */
export function mcpPath(): string {
  return path.join(configDir(), 'mcp.yaml');
}

/** Project-local MCP server configuration; requires project trust. */
export function projectMcpPath(cwd = process.cwd()): string {
  return path.join(cwd, '.opsh', 'mcp.yaml');
}

/** User-level package declarations. */
export function packagesPath(): string {
  return path.join(configDir(), 'packages.yaml');
}

/** Project-local package declarations; requires project trust. */
export function projectPackagesPath(cwd = process.cwd()): string {
  return path.join(cwd, '.opsh', 'packages.yaml');
}

/** Materialized packages and lock metadata. */
export function packagesDataDir(): string {
  return path.join(dataDir(), 'packages');
}

export function packagesLockPath(): string {
  return path.join(packagesDataDir(), 'lock.json');
}

/** Stored project trust entries, keyed by canonical project path. */
export function trustedProjectsPath(): string {
  return path.join(dataDir(), 'trusted-projects.json');
}

export function auditPath(): string {
  return path.join(dataDir(), 'audit.jsonl');
}

export function tasksDir(): string {
  return path.join(dataDir(), 'tasks');
}

/** Durable conversation sessions; one JSON file per session. */
export function sessionsDir(): string {
  return path.join(dataDir(), 'sessions');
}

/** Durable run records; one JSON file per run, reconciled on startup. */
export function runsDir(): string {
  return path.join(dataDir(), 'runs');
}

/** Redacted command output kept for `read_output` when a result is too large for the model. */
export function outputsDir(): string {
  return path.join(dataDir(), 'outputs');
}

/** Daemon registration, log, and (usually) socket. Mode 0700. */
export function daemonDir(): string {
  return path.join(dataDir(), 'daemon');
}

export function statePath(): string {
  return path.join(dataDir(), 'state.json');
}

/** Shared prompt recall history; one JSON string per line. */
export function promptHistoryPath(): string {
  return path.join(dataDir(), 'prompt-history.jsonl');
}

/** Stored model API keys. Kept separate from state.json so it is easy to audit. */
export function authPath(): string {
  return path.join(dataDir(), 'auth.json');
}

/** Cached models.dev catalog. Refreshed in the background. */
export function modelCatalogPath(): string {
  return path.join(dataDir(), 'models.json');
}

export function projectConfigPath(cwd = process.cwd()): string {
  return path.join(cwd, 'opsh.yaml');
}

export function sshConfigPath(): string {
  return path.join(homeDir(), '.ssh', 'config');
}

export function defaultKnownHostsPath(): string {
  return path.join(homeDir(), '.ssh', 'known_hosts');
}
