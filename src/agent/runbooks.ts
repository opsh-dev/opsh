import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import type { HostConfig, RiskLevel } from '../config/types.js';
import { resolveTarget } from '../core/target.js';
import { loadInstalledPackages } from '../config/packages.js';
import { projectRunbooksDir, runbooksDir } from '../util/paths.js';
import { UserError } from '../util/errors.js';
import { describeRollout, rolloutSchema, type RunbookRollout } from './rollout.js';
import { migrateVersioned, type VersionedFormat } from '../util/formatVersion.js';

export type RunbookStepCondition = 'always' | 'success' | 'failure';
export type RunbookStepFailure = 'stop' | 'continue';

/** v1 used continueOnError; v2 uses when/on_failure. */
function migrateRunbookV1ToV2(doc: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(doc.steps)) return doc;
  return {
    ...doc,
    steps: doc.steps.map((candidate) => {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return candidate;
      const step = candidate as Record<string, unknown>;
      if (!Object.hasOwn(step, 'continueOnError')) return step;
      const { continueOnError, ...rest } = step;
      if (continueOnError === false || continueOnError === undefined) return rest;
      if (continueOnError === true) {
        return { ...rest, on_failure: rest.on_failure ?? 'continue' };
      }
      // Keep an invalid legacy value in the new field so strict validation rejects it.
      return { ...rest, on_failure: rest.on_failure ?? continueOnError };
    }),
  };
}

/** Runbook YAML documents. */
export const RUNBOOK_FORMAT: VersionedFormat = {
  name: 'runbook',
  current: 2,
  migrations: [{ from: 1, migrate: migrateRunbookV1ToV2 }],
};

export type RunbookSource = 'user' | 'project';
export type RunbookSecretSource = 'env' | 'prompt' | 'command';

export interface RunbookVariable {
  /** Value used when the operator does not pass `--set name=value`. */
  default?: string;
  description?: string;
  /** Defaults to true when there is no default value. */
  required?: boolean;
  /** Resolve this variable from a secret source instead of a literal value. */
  secret?: boolean;
  /** Where a secret variable comes from. Required when secret is true. */
  source?: RunbookSecretSource;
  /** Environment variable name for source: env. */
  env?: string;
  /** Local argv command (no shell) for source: command. */
  command?: string[];
}

export interface RunbookStep {
  name: string;
  command: string;
  /** Optional target expression; it may only narrow the current target set. */
  hosts?: string;
  sudo?: boolean;
  /** Step timeout in seconds. */
  timeout?: number;
  /** Run this step based on the previous step's result on the same host. Defaults to always. */
  when?: RunbookStepCondition;
  /** What to do when this step fails. Defaults to stop. */
  on_failure?: RunbookStepFailure;
}

export interface RunbookDocument {
  /** File basename without the extension. */
  id: string;
  name: string;
  description?: string;
  variables: Record<string, RunbookVariable>;
  /** Run in batches; without it every step runs on all hosts at once. */
  rollout?: RunbookRollout;
  steps: RunbookStep[];
  path: string;
  source: RunbookSource;
  /** Package that provided this runbook, when it came from an opsh package. */
  packageName?: string;
}

/** One file that could not be parsed; used by `opsh runbook validate`. */
export interface RunbookIssue {
  /** Runbook id derived from the filename, when it was available. */
  id?: string;
  /** File that failed validation. Missing when the id itself was not found. */
  path?: string;
  /** Error text without the `opsh:` prefix or the leading file path. */
  message: string;
}

export interface LoadedRunbooks {
  runbooks: RunbookDocument[];
  warnings: string[];
  issues: RunbookIssue[];
}

export interface RunbookValidation {
  ok: boolean;
  runbooks: RunbookDocument[];
  issues: RunbookIssue[];
}

export interface RunbookTarget {
  expression: string;
  hosts: HostConfig[];
}

export interface RenderedRunbookStep {
  name: string;
  command: string;
  hosts: string[];
  risk: RiskLevel;
  sudo: boolean;
  when: RunbookStepCondition;
  on_failure: RunbookStepFailure;
}

export interface RunbookChoice {
  id: string;
  name: string;
  variables: Array<{
    name: string;
    default?: string;
    required: boolean;
    secret?: boolean;
    source?: RunbookSecretSource;
    env?: string;
    description?: string;
  }>;
}

const RUNBOOK_ID = /^[A-Za-z0-9._-]+$/;
const PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
export const SHELL_UNSAFE = /[\u0000\r\n]/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const variableDetailsSchema = z
  .object({
    default: z.string().optional(),
    description: z.string().min(1).optional(),
    required: z.boolean().optional(),
    secret: z.boolean().optional(),
    source: z.enum(['env', 'prompt', 'command']).optional(),
    env: z.string().min(1).max(256).optional(),
    command: z.array(z.string().min(1).max(4_096)).min(1).max(100).optional(),
  })
  .strict();

/**
 * A scalar is a default value. `null` (for example `version:` with no value)
 * means a required variable with no default.
 */
const variableSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  variableDetailsSchema,
]);

const stepSchema = z
  .object({
    name: z.string().min(1),
    command: z.string().min(1),
    hosts: z.string().min(1).optional(),
    sudo: z.boolean().optional(),
    timeout: z.number().int().positive().optional(),
    when: z.enum(['always', 'success', 'failure']).default('always'),
    on_failure: z.enum(['stop', 'continue']).default('stop'),
  })
  .strict();

const documentSchema = z
  .object({
    name: z.string().min(1).optional(),
    description: z.string().min(1).optional(),
    variables: z.record(z.string(), variableSchema).optional(),
    rollout: rolloutSchema.optional(),
    steps: z.array(stepSchema).min(1),
  })
  .strict();

/** One-line text safe for menus, reports, and task summaries. */
export function oneLine(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function isRunbookId(id: string): boolean {
  return RUNBOOK_ID.test(id);
}

export function parseRunbook(
  raw: unknown,
  meta: { id: string; path: string; source: RunbookSource; packageName?: string },
): RunbookDocument {
  if (!isRunbookId(meta.id)) {
    throw new UserError(
      `runbook id "${meta.id}" is invalid; use only letters, numbers, dot, underscore, or dash`,
    );
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'target' in raw) {
    throw new UserError(
      `${meta.path}: "target" is not supported in runbooks; select the target in the session or pass --target <expr> to "opsh runbook run"`,
    );
  }
  const parsed = documentSchema.safeParse(migrateVersioned(raw, RUNBOOK_FORMAT, meta.path));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const at = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
    throw new UserError(
      `${meta.path}: invalid runbook${at}: ${issue?.message ?? 'invalid document'}`,
    );
  }
  const data = parsed.data;
  const variables: Record<string, RunbookVariable> = {};
  for (const [name, rawVariable] of Object.entries(data.variables ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new UserError(
        `${meta.path}: invalid variable name "${name}"; use letters, numbers, and underscore, starting with a letter or underscore`,
      );
    }
    const variable: RunbookVariable =
      rawVariable === null
        ? {}
        : typeof rawVariable === 'object'
          ? rawVariable
          : { default: String(rawVariable) };
    if (variable.secret === true) {
      if (variable.default !== undefined) {
        throw new UserError(`${meta.path}: secret variable "${name}" cannot have a default`);
      }
      if (variable.required === false) {
        throw new UserError(`${meta.path}: secret variable "${name}" is always required`);
      }
      if (!variable.source) {
        throw new UserError(`${meta.path}: secret variable "${name}" needs source env, prompt, or command`);
      }
      if (variable.source === 'env') {
        if (!variable.env || !ENV_NAME.test(variable.env)) {
          throw new UserError(`${meta.path}: secret variable "${name}" needs a valid environment variable name`);
        }
        if (variable.command !== undefined) {
          throw new UserError(`${meta.path}: secret variable "${name}" cannot combine env and command`);
        }
      } else if (variable.source === 'prompt') {
        if (variable.env !== undefined || variable.command !== undefined) {
          throw new UserError(`${meta.path}: secret variable "${name}" with source prompt cannot set env or command`);
        }
      } else {
        if (!variable.command || variable.command.length === 0) {
          throw new UserError(`${meta.path}: secret variable "${name}" with source command needs command`);
        }
        if (variable.env !== undefined) {
          throw new UserError(`${meta.path}: secret variable "${name}" cannot combine env and command`);
        }
      }
    } else if (variable.source !== undefined || variable.env !== undefined || variable.command !== undefined) {
      throw new UserError(`${meta.path}: variable "${name}" has secret source fields but is not marked secret: true`);
    }
    if (variable.default !== undefined && SHELL_UNSAFE.test(variable.default)) {
      throw new UserError(`${meta.path}: variable "${name}" default contains a newline or NUL`);
    }
    variables[name] = variable;
  }
  return {
    id: meta.id,
    name: data.name ?? meta.id,
    ...(data.description ? { description: data.description } : {}),
    variables,
    ...(data.rollout ? { rollout: data.rollout } : {}),
    steps: data.steps,
    path: meta.path,
    source: meta.source,
    ...(meta.packageName ? { packageName: meta.packageName } : {}),
  };
}

function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | undefined)?.code === 'ENOENT';
}

/** Strip the `opsh:` prefix and a leading file path from a loader error. */
function issueText(error: unknown, file: string): string {
  const message = (error as Error).message.replace(/^opsh:\s*/, '');
  return message.startsWith(`${file}: `) ? message.slice(file.length + 2) : message;
}

async function readDirectory(
  dir: string,
  source: RunbookSource,
  found: Map<string, RunbookDocument>,
  warnings: string[],
  issues: RunbookIssue[],
  packageName?: string,
): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error) || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return;
    throw error;
  }
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (!entry.isFile() || !/\.ya?ml$/i.test(entry.name)) continue;
    const id = entry.name.replace(/\.ya?ml$/i, '');
    const file = path.join(dir, entry.name);
    try {
      const raw = YAML.parse(await fs.readFile(file, 'utf8'));
      found.set(id, parseRunbook(raw, { id, path: file, source, ...(packageName ? { packageName } : {}) }));
    } catch (error) {
      const message = issueText(error, file);
      warnings.push(`opsh: skipped runbook ${file}: ${message}`);
      issues.push({ id, path: file, message });
    }
  }
}

interface RunbookRoot {
  dir: string;
  source: RunbookSource;
  editable: boolean;
  packageName?: string;
}

async function runbookRoots(cwd: string): Promise<{ roots: RunbookRoot[]; warnings: string[] }> {
  const packages = await loadInstalledPackages({ cwd });
  const roots: RunbookRoot[] = [
    ...packages.packages
      .filter((entry) => entry.scope === 'user')
      .flatMap((entry) =>
        entry.resources.runbooks.map((dir) => ({
          dir,
          source: 'user' as const,
          editable: false,
          packageName: entry.name,
        })),
      ),
    { dir: runbooksDir(), source: 'user', editable: true },
    ...packages.packages
      .filter((entry) => entry.scope === 'project')
      .flatMap((entry) =>
        entry.resources.runbooks.map((dir) => ({
          dir,
          source: 'project' as const,
          editable: false,
          packageName: entry.name,
        })),
      ),
    { dir: projectRunbooksDir(cwd), source: 'project', editable: true },
  ];
  return { roots, warnings: [...packages.warnings] };
}

/** Load user runbooks, then project runbooks; a project file overrides the same id. */
export async function loadRunbooks(cwd = process.cwd()): Promise<LoadedRunbooks> {
  const found = new Map<string, RunbookDocument>();
  const { roots, warnings } = await runbookRoots(cwd);
  const issues: RunbookIssue[] = [];
  for (const root of roots) {
    await readDirectory(root.dir, root.source, found, warnings, issues, root.packageName);
  }
  return {
    runbooks: [...found.values()].sort(
      (left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
    ),
    warnings,
    issues,
  };
}

async function findRunbookFile(
  id: string,
  cwd: string,
): Promise<{ path: string; source: RunbookSource; editable: boolean; packageName?: string }> {
  if (!isRunbookId(id)) {
    throw new UserError(
      `runbook id "${id}" is invalid; use only letters, numbers, dot, underscore, or dash`,
    );
  }
  const { roots } = await runbookRoots(cwd);
  for (const root of [...roots].reverse()) {
    for (const extension of ['yaml', 'yml']) {
      const file = path.join(root.dir, `${id}.${extension}`);
      try {
        await fs.access(file);
        return {
          path: file,
          source: root.source,
          editable: root.editable,
          ...(root.packageName ? { packageName: root.packageName } : {}),
        };
      } catch {
        // Try the next candidate.
      }
    }
  }
  throw new UserError(`opsh: runbook "${id}" was not found. Run "opsh runbook list".`);
}

/** Load one runbook by id, preferring the project copy. */
export async function loadRunbook(id: string, cwd = process.cwd()): Promise<RunbookDocument> {
  const file = await findRunbookFile(id, cwd);
  const raw = YAML.parse(await fs.readFile(file.path, 'utf8'));
  return parseRunbook(raw, {
    id,
    path: file.path,
    source: file.source,
    ...(file.packageName ? { packageName: file.packageName } : {}),
  });
}

/** Delete the effective runbook file for one id (project copy first, else user). */
export async function deleteRunbook(
  id: string,
  cwd = process.cwd(),
): Promise<{ path: string; source: RunbookSource }> {
  const file = await findRunbookFile(id, cwd);
  if (!file.editable) {
    throw new UserError(
      `runbook "${id}" is provided by package "${file.packageName ?? 'unknown'}"; update or remove that package instead`,
    );
  }
  try {
    await fs.unlink(file.path);
  } catch (error) {
    throw new UserError(`could not delete ${file.path}: ${(error as Error).message}`);
  }
  return file;
}

/** Validate every runbook file, reporting invalid files instead of skipping them silently. */
export async function validateRunbooks(cwd = process.cwd()): Promise<RunbookValidation> {
  const loaded = await loadRunbooks(cwd);
  return {
    ok: loaded.issues.length === 0,
    runbooks: loaded.runbooks,
    issues: loaded.issues,
  };
}

/**
 * Validate the effective file for one id. Project files take precedence, matching
 * `opsh runbook run`; a missing or invalid id is returned as an issue.
 */
export async function validateRunbook(
  id: string,
  cwd = process.cwd(),
): Promise<RunbookValidation> {
  let file: { path: string; source: RunbookSource; editable: boolean; packageName?: string };
  try {
    file = await findRunbookFile(id, cwd);
  } catch (error) {
    return {
      ok: false,
      runbooks: [],
      issues: [{ id, message: issueText(error, id) }],
    };
  }
  try {
    const raw = YAML.parse(await fs.readFile(file.path, 'utf8'));
    return {
      ok: true,
      runbooks: [
        parseRunbook(raw, {
          id,
          path: file.path,
          source: file.source,
          ...(file.packageName ? { packageName: file.packageName } : {}),
        }),
      ],
      issues: [],
    };
  } catch (error) {
    return {
      ok: false,
      runbooks: [],
      issues: [{ id, path: file.path, message: issueText(error, file.path) }],
    };
  }
}

export function runbookChoice(runbook: RunbookDocument): RunbookChoice {
  return {
    id: runbook.id,
    name: oneLine(runbook.name),
    variables: Object.entries(runbook.variables).map(([name, variable]) => ({
      name,
      ...(variable.default !== undefined ? { default: variable.default } : {}),
      required: variable.secret === true || (variable.required ?? variable.default === undefined),
      ...(variable.secret === true ? { secret: true } : {}),
      ...(variable.source !== undefined ? { source: variable.source } : {}),
      ...(variable.env !== undefined ? { env: variable.env } : {}),
      ...(variable.description !== undefined ? { description: variable.description } : {}),
    })),
  };
}

/** Human-readable local secret command; argv is never passed through a shell. */
export function formatSecretCommand(command: readonly string[]): string {
  return command
    .map((arg) => (/^[A-Za-z0-9_./:@%+=,-]+$/.test(arg) ? arg : JSON.stringify(arg)))
    .join(' ');
}

export function describeSecretSource(variable: RunbookVariable): string {
  switch (variable.source) {
    case 'env':
      return `env ${variable.env ?? ''}`;
    case 'prompt':
      return 'hidden prompt';
    case 'command':
      return `command: ${formatSecretCommand(variable.command ?? [])}`;
    default:
      return 'unset';
  }
}

/** Shell-quote one literal value. Variables are values, never command fragments. */
export function shellQuote(value: string): string {
  if (SHELL_UNSAFE.test(value)) {
    throw new UserError('runbook variable values cannot contain newlines or NUL');
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Quote a literal for the target shell. Vendor values must not contain quotes. */
export function shellQuoteFor(
  value: string,
  shell: 'sh' | 'powershell' | 'vendor' = 'sh',
): string {
  if (SHELL_UNSAFE.test(value)) {
    throw new UserError('runbook variable values cannot contain newlines or NUL');
  }
  if (shell === 'powershell') return `'${value.replace(/'/g, "''")}'`;
  if (shell === 'vendor') {
    if (/["\\]/.test(value)) {
      throw new UserError('vendor runbook variable values cannot contain quotes or backslashes');
    }
    return `"${value}"`;
  }
  return shellQuote(value);
}

/** Replace only declared `{{name}}` placeholders; other template syntax is left intact. */
export function renderCommand(
  command: string,
  variables: Readonly<Record<string, string>>,
  shell: 'sh' | 'powershell' | 'vendor' = 'sh',
): string {
  return command.replace(PLACEHOLDER, (_match, name: string) =>
    name in variables ? shellQuoteFor(variables[name]!, shell) : `{{${name}}}`,
  );
}

/** Resolve defaults and overrides, rejecting unknown and missing required variables. */
export function resolveVariables(
  runbook: Pick<RunbookDocument, 'id' | 'variables'>,
  overrides: Readonly<Record<string, string>> = {},
): Record<string, string> {
  for (const name of Object.keys(overrides)) {
    if (!(name in runbook.variables)) {
      throw new UserError(
        `runbook "${runbook.id}" has no variable "${name}". Declared: ${
          Object.keys(runbook.variables).join(', ') || '(none)'
        }`,
      );
    }
    if (runbook.variables[name]?.secret === true) {
      throw new UserError(
        `runbook "${runbook.id}" variable "${name}" is secret; it comes from its declared source, not --set`,
      );
    }
  }
  const values: Record<string, string> = {};
  for (const [name, variable] of Object.entries(runbook.variables)) {
    if (variable.secret === true) continue;
    const value = overrides[name] ?? variable.default;
    const required = variable.required ?? variable.default === undefined;
    if (value === undefined) {
      if (required) {
        throw new UserError(
          `runbook "${runbook.id}" requires variable "${name}"; pass --set ${name}=value`,
        );
      }
      values[name] = '';
      continue;
    }
    if (SHELL_UNSAFE.test(value)) {
      throw new UserError(`runbook variable "${name}" contains a newline or NUL`);
    }
    values[name] = value;
  }
  return values;
}

function splitAssignments(input: string): string[] {
  const tokens: string[] = [];
  let token = '';
  let quote: '"' | "'" | undefined;
  let escaped = false;
  let started = false;
  for (const char of input) {
    if (escaped) {
      token += char;
      escaped = false;
      started = true;
      continue;
    }
    if (char === '\\' && quote !== "'") {
      escaped = true;
      started = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = undefined;
      else token += char;
      started = true;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (started) {
        tokens.push(token);
        token = '';
        started = false;
      }
      continue;
    }
    token += char;
    started = true;
  }
  if (quote) throw new UserError('unterminated quote in runbook variables');
  if (escaped) token += '\\';
  if (started) tokens.push(token);
  return tokens;
}

function assignmentFromToken(token: string): [name: string, value: string] {
  const equals = token.indexOf('=');
  if (equals <= 0) {
    throw new UserError(`runbook variable "${token}" must use name=value`);
  }
  const name = token.slice(0, equals);
  const value = token.slice(equals + 1);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new UserError(`invalid runbook variable name "${name}"`);
  }
  if (SHELL_UNSAFE.test(value)) {
    throw new UserError(`runbook variable "${name}" contains a newline or NUL`);
  }
  return [name, value];
}

/** Parse one `--set name=value` argument. The value may contain spaces. */
export function parseVariableAssignment(input: string): { name: string; value: string } {
  const [name, value] = assignmentFromToken(input);
  return { name, value };
}

/**
 * Parse `name=value name2="two words"` for the TUI.
 * Values are literals; quotes group whitespace and backslash escapes the next char.
 */
export function parseVariableAssignments(input: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const token of splitAssignments(input)) {
    const [name, value] = assignmentFromToken(token);
    if (Object.hasOwn(values, name)) {
      throw new UserError(`runbook variable "${name}" was set more than once`);
    }
    values[name] = value;
  }
  return values;
}

/**
 * Resolve the operator's target. Runbooks do not store a target; this is the
 * only scope a runbook can execute on. Step `hosts` expressions may narrow it.
 */
export function resolveInvocationTarget(
  hosts: HostConfig[],
  invocation: { expression: string; hosts?: string[] },
): RunbookTarget {
  if (invocation.expression === 'manual') {
    if (!invocation.hosts || invocation.hosts.length === 0) {
      throw new UserError('the current target set is empty');
    }
    const selected = new Set(invocation.hosts);
    return {
      expression: invocation.expression,
      hosts: hosts.filter((host) => selected.has(host.name)),
    };
  }
  const resolved = resolveTarget(invocation.expression, hosts);
  if (resolved.missingTerms.length > 0) {
    throw new UserError(
      `target "${invocation.expression}" did not match: ${resolved.missingTerms.join(', ')}`,
    );
  }
  if (resolved.hosts.length === 0) {
    throw new UserError(`target "${invocation.expression}" resolved to zero hosts`);
  }
  return { expression: resolved.expression, hosts: resolved.hosts };
}

/** Resolve a step's optional host narrow expression against the current target set. */
export function resolveStepHosts(
  step: Pick<RunbookStep, 'name' | 'hosts'>,
  hosts: HostConfig[],
  runbookHosts: readonly string[],
): string[] {
  if (!step.hosts) return [...runbookHosts];
  const resolved = resolveTarget(step.hosts, hosts);
  if (resolved.missingTerms.length > 0) {
    throw new UserError(
      `step "${step.name}" target "${step.hosts}" did not match: ${resolved.missingTerms.join(', ')}`,
    );
  }
  if (resolved.hosts.length === 0) {
    throw new UserError(`step "${step.name}" target resolved to zero hosts`);
  }
  const allowed = new Set(runbookHosts);
  const outside = resolved.hosts.filter((host) => !allowed.has(host.name));
  if (outside.length > 0) {
    throw new UserError(
      `step "${step.name}" target includes hosts outside the current target: ${outside
        .map((host) => host.name)
        .join(', ')}`,
    );
  }
  return resolved.hosts.map((host) => host.name);
}

/** Text shown in the runbook confirmation and in `--dry-run` output. */
export function formatRunbookPreview(
  runbook: Pick<RunbookDocument, 'id' | 'name' | 'description'> & {
    variables?: RunbookDocument['variables'];
  },
  targetExpression: string,
  targetHosts: readonly string[],
  steps: readonly RenderedRunbookStep[],
  rolling?: { rollout: RunbookRollout; batches: readonly string[][]; completedHosts?: readonly string[] },
): string {
  const lines = [
    `Runbook: ${oneLine(runbook.name)}${runbook.name === runbook.id ? '' : ` (${runbook.id})`}`,
    ...(runbook.description ? [`Description: ${oneLine(runbook.description)}`] : []),
    `Target: ${targetExpression} -> ${targetHosts.join(', ') || '(none)'}`,
    ...(rolling?.completedHosts?.length ? [`Already done: ${rolling.completedHosts.join(', ')}`] : []),
    ...(rolling ? describeRollout(rolling.rollout, rolling.batches) : []),
  ];
  const secrets = Object.entries(runbook.variables ?? {}).filter(([, variable]) => variable.secret === true);
  if (secrets.length > 0) {
    lines.push('Secret variables:');
    for (const [name, variable] of secrets) {
      const description = variable.description ? ` — ${oneLine(variable.description)}` : '';
      lines.push(`  ${name}: ${describeSecretSource(variable)}${description}`);
    }
  }
  lines.push('');
  steps.forEach((step, index) => {
    const flags = [`${index + 1}. ${oneLine(step.name)}`, step.risk];
    if (step.sudo) flags.push('sudo');
    if (step.when !== 'always') flags.push(`when: ${step.when}`);
    if (step.on_failure === 'continue') flags.push('on_failure: continue');
    lines.push(`${flags.join('  ')}  [${step.hosts.join(', ')}]`);
    lines.push(`   $ ${step.command}`);
  });
  return lines.join('\n');
}
