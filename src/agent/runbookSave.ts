import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import type { ContextAction, ContextTurn } from '../schema/session.js';
import { DEFAULT_SESSION_TITLE, titleFromPrompt } from '../schema/session.js';
import { projectRunbooksDir, runbooksDir } from '../util/paths.js';
import { UserError } from '../util/errors.js';
import {
  RUNBOOK_FORMAT,
  isRunbookId,
  oneLine,
  parseRunbook,
  type RunbookDocument,
  type RunbookStep,
} from './runbooks.js';

export type RunbookSaveLocation = 'user' | 'project';

export interface SkippedRunbookAction {
  tool: string;
  reason: string;
}

export interface RunbookDraft {
  name: string;
  description?: string;
  steps: RunbookStep[];
  skipped: SkippedRunbookAction[];
  warnings: string[];
}

export interface RunbookSaveTarget {
  location: RunbookSaveLocation;
  id: string;
  path: string;
  overwrite: boolean;
  /** The same id in the other layer, which affects precedence. */
  otherPath?: string;
}

export function runbookFilePath(
  location: RunbookSaveLocation,
  id: string,
  cwd = process.cwd(),
): string {
  if (!isRunbookId(id)) {
    throw new UserError(
      `runbook id "${id}" is invalid; use only letters, numbers, dot, underscore, or dash`,
    );
  }
  const dir = location === 'project' ? projectRunbooksDir(cwd) : runbooksDir();
  return path.join(dir, `${id}.yaml`);
}

export async function runbookPathExists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

function hostTerm(name: string): string {
  if (
    /^[A-Za-z0-9_.*-]+$/.test(name) &&
    !/^(?:all|and|or|not)$/i.test(name) &&
    !/^(?:tag|group|name|host):/i.test(name)
  ) {
    return name;
  }
  return `"${name.replace(/"/g, '')}"`;
}

function hostExpression(hosts: readonly string[]): string {
  return hosts.map(hostTerm).join(' OR ');
}

function successfulHosts(action: ContextAction): string[] | undefined {
  const results = action.results ?? [];
  if (results.length > 0) {
    if (action.ok === false || results.some((entry) => entry.status !== 'ok')) return undefined;
    return [...new Set(results.map((entry) => entry.host))];
  }
  if (action.ok !== true) return undefined;
  return [...new Set(action.hosts ?? [])];
}

/**
 * Local commands are stored under the host name `local`. Runbook steps always
 * run on the target hosts, so saving one would run it on the wrong machines. An
 * inventory host with that name is indistinguishable here and is skipped too.
 */
function ranLocally(action: ContextAction): boolean {
  return (
    action.hosts?.includes('local') === true ||
    action.results?.some((entry) => entry.host === 'local') === true
  );
}

function draftStepName(action: ContextAction, index: number): string {
  const label = oneLine(action.label ?? '').replace(/^(?:read-only|modifying|destructive):\s*/i, '');
  const command = oneLine(action.command ?? '');
  const candidate = label && label !== command ? label : command;
  const bounded = candidate.length > 72 ? `${candidate.slice(0, 71)}…` : candidate;
  return bounded || `Step ${index + 1}`;
}

function draftName(turn: ContextTurn): string {
  const label = oneLine(turn.label ?? '');
  if (label) return label;
  const fromPrompt = titleFromPrompt(turn.prompt, 60);
  return fromPrompt === DEFAULT_SESSION_TITLE ? 'Saved procedure' : fromPrompt;
}

/** Suggest a file id based on the selected turn's label or prompt. */
export function suggestRunbookId(turn: ContextTurn): string {
  const source = oneLine(turn.label || turn.prompt).toLowerCase();
  const id = source
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 60)
    .replace(/[._-]+$/g, '');
  return id || 'saved-runbook';
}

/**
 * Build a reviewable runbook draft from one stored session turn. Only
 * successful remote run_command actions become steps; local, unsupported, or
 * failed actions are reported as skipped, never guessed at.
 */
export function buildRunbookDraftFromTurn(turn: ContextTurn): RunbookDraft {
  const steps: RunbookStep[] = [];
  const skipped: SkippedRunbookAction[] = [];
  const warnings: string[] = [];
  const turnHosts = turn.targetHosts ?? [];
  for (const action of turn.actions) {
    if (action.tool !== 'run_command') {
      skipped.push({ tool: action.tool, reason: 'only run_command steps are saved' });
      continue;
    }
    if (ranLocally(action)) {
      skipped.push({ tool: action.tool, reason: "local commands can't be saved" });
      continue;
    }
    const command = action.command?.trim() ?? '';
    if (!command) {
      skipped.push({ tool: action.tool, reason: 'no command was recorded' });
      continue;
    }
    const hosts = successfulHosts(action);
    if (!hosts) {
      skipped.push({ tool: action.tool, reason: 'the command did not succeed on every host' });
      continue;
    }
    const step: RunbookStep = {
      name: draftStepName(action, steps.length),
      command,
    };
    if (hosts.length > 0 && turnHosts.length > 0 && hosts.length < turnHosts.length) {
      const allowed = new Set(turnHosts);
      if (hosts.every((host) => allowed.has(host))) {
        step.hosts = hostExpression(hosts);
      }
    }
    if (action.sudo === true) step.sudo = true;
    if (
      typeof action.timeout === 'number' &&
      Number.isInteger(action.timeout) &&
      action.timeout > 0
    ) {
      step.timeout = action.timeout;
    }
    if (/\[REDACTED\]|\{\{\s*[A-Za-z_][A-Za-z0-9_]*\s*\}\}/.test(command)) {
      warnings.push(
        `step ${steps.length + 1} "${step.name}" contains a redacted or placeholder value; review it before saving`,
      );
    }
    steps.push(step);
  }
  return {
    name: draftName(turn),
    steps,
    skipped,
    warnings,
  };
}

/** Whether a turn has at least one action that can become a runbook step. */
export function canSaveTurnAsRunbook(turn: ContextTurn): boolean {
  return buildRunbookDraftFromTurn(turn).steps.length > 0;
}

/** Serialize a draft as a versioned runbook YAML document. */
export function formatRunbookDraftYaml(draft: RunbookDraft): string {
  const doc: Record<string, unknown> = {
    version: RUNBOOK_FORMAT.current,
    name: draft.name,
    ...(draft.description ? { description: draft.description } : {}),
    steps: draft.steps,
  };
  const body = YAML.stringify(doc).trimEnd();
  if (draft.warnings.length === 0) return `${body}\n`;
  const comments = draft.warnings.map((warning) => `# WARNING: ${oneLine(warning)}`).join('\n');
  return `${comments}\n${body}\n`;
}

export function formatRunbookDraftReview(
  draft: RunbookDraft,
  target: RunbookSaveTarget,
  yaml: string,
  note?: string,
): string {
  const lines = [
    `Runbook: ${oneLine(draft.name)}`,
    `Save to: ${target.path}`,
    ...(target.overwrite ? ['This will overwrite the existing runbook file.'] : []),
    ...(target.otherPath
      ? [
          `Note: another runbook with this id exists at ${target.otherPath}; project runbooks take precedence.`,
        ]
      : []),
    ...(note ? ['', `Note: ${oneLine(note)}`] : []),
    ...(draft.warnings.length > 0
      ? ['', 'Review warnings:', ...draft.warnings.map((warning) => `  - ${oneLine(warning)}`)]
      : []),
    ...(draft.skipped.length > 0
      ? [
          '',
          'Skipped actions:',
          ...draft.skipped.map((entry) => `  - ${oneLine(entry.tool)}: ${oneLine(entry.reason)}`),
        ]
      : []),
    '',
    'YAML:',
    yaml.trimEnd(),
    '',
    'Press e to edit the YAML, or approve to save it.',
  ];
  return lines.join('\n');
}

/** Validate YAML against the runbook loader and write it atomically. */
export async function saveRunbookYaml(options: {
  location: RunbookSaveLocation;
  id: string;
  yaml: string;
  cwd?: string;
  overwrite?: boolean;
}): Promise<{ path: string; runbook: RunbookDocument }> {
  const cwd = options.cwd ?? process.cwd();
  const file = runbookFilePath(options.location, options.id, cwd);
  if (await runbookPathExists(file)) {
    if (!options.overwrite) {
      throw new UserError(`runbook "${options.id}" already exists at ${file}`);
    }
  }
  let raw: unknown;
  try {
    raw = YAML.parse(options.yaml);
  } catch (error) {
    throw new UserError(`invalid runbook YAML: ${(error as Error).message}`);
  }
  const runbook = parseRunbook(raw, {
    id: options.id,
    path: file,
    source: options.location,
  });
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(
    path.dirname(file),
    `.${options.id}.${process.pid}.${Date.now()}.tmp`,
  );
  const content = options.yaml.endsWith('\n') ? options.yaml : `${options.yaml}\n`;
  try {
    await fs.writeFile(tmp, content, { mode: 0o600 });
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.unlink(tmp).catch(() => undefined);
    throw error;
  }
  return { path: file, runbook };
}
