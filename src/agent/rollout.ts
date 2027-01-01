import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { HostConfig } from '../config/types.js';
import type { RolloutRecord } from '../core/types.js';
import { UserError } from '../util/errors.js';
import { isSameProcessAlive } from '../util/process.js';
import type { RunbookDocument } from './runbooks.js';

const PERCENT = /^(?:100|[1-9]\d?)%$/;
const BATCH_HELP = 'use a host count such as 1, or a percentage from 1% to 100%';
const MAX_PAUSE_SECONDS = 86_400;

export const rolloutSchema = z
  .object({
    batches: z
      .array(
        z.union(
          [
            z.number().int(BATCH_HELP).positive(BATCH_HELP),
            z.string().regex(PERCENT, BATCH_HELP) as unknown as z.ZodType<`${number}%`>,
          ],
          { error: BATCH_HELP },
        ),
      )
      .min(1)
      .max(100),
    max_failures: z.number().int().nonnegative().optional(),
    pause: z.number().int().nonnegative().max(MAX_PAUSE_SECONDS).optional(),
  })
  .strict();

/** How a runbook moves across its target: batch sizes, failure limit, and pause in seconds. */
export type RunbookRollout = z.infer<typeof rolloutSchema>;

/** Parse the `--batch` value, for example `1,25%`. */
export function parseBatches(text: string): RunbookRollout['batches'] {
  const sizes = text.split(',').map((part) => {
    const value = part.trim();
    return /^\d+$/.test(value) ? Number(value) : value;
  });
  const parsed = rolloutSchema.shape.batches.safeParse(sizes);
  if (!parsed.success) {
    throw new UserError(
      `invalid batch sizes "${text}"; use host counts or percentages from 1% to 100%, for example 1,25%`,
    );
  }
  return parsed.data;
}

/**
 * Split `hosts` into batches. A percentage is of `total`, rounded up, and the
 * last size repeats until every host has a batch.
 */
export function planBatches(
  hosts: readonly string[],
  sizes: RunbookRollout['batches'],
  total = hosts.length,
): string[][] {
  const batches: string[][] = [];
  for (let start = 0; start < hosts.length; ) {
    const size = sizes[Math.min(batches.length, sizes.length - 1)]!;
    const count = typeof size === 'number' ? size : Math.ceil((total * Number.parseInt(size, 10)) / 100);
    batches.push(hosts.slice(start, start + count));
    start += count;
  }
  return batches;
}

/** Lines that describe a rollout in the preview and `--dry-run`. */
export function describeRollout(rollout: RunbookRollout, batches: readonly string[][]): string[] {
  const limit = rollout.max_failures ?? 0;
  const parts = [
    `${batches.length} ${batches.length === 1 ? 'batch' : 'batches'}`,
    limit === 0 ? 'stops at the first failed host' : `stops when more than ${limit} ${limit === 1 ? 'host fails' : 'hosts fail'}`,
    ...(rollout.pause ? [`${rollout.pause}s between batches`] : []),
  ];
  return [
    `Rollout: ${parts.join(', ')}`,
    ...batches.map((batch, index) => `  Batch ${index + 1}: ${batch.join(', ')}`),
  ];
}

/** Identifies what a runbook does. Its rollout settings are left out, so they may change on resume. */
export function runbookDigest(runbook: Pick<RunbookDocument, 'variables' | 'steps'>): string {
  const variables = Object.entries(runbook.variables)
    .map(([name, { default: value, required, secret, source, env, command }]) => [
      name, value, required, secret, source, env, command,
    ])
    .sort((left, right) => String(left[0]).localeCompare(String(right[0])));
  const steps = runbook.steps.map((step) => [
    step.name, step.command, step.hosts, step.sudo ?? false, step.timeout,
    step.when ?? 'always', step.on_failure ?? 'stop',
  ]);
  // Task files are redacted, and the default patterns mask a full 64-character hash.
  return createHash('sha256').update(JSON.stringify([variables, steps])).digest('hex').slice(0, 32);
}

const hostList = (hosts: readonly string[]): string => `(${hosts.length}): ${hosts.join(', ')}`;
const failureList = (failures: RolloutRecord['failed']): string =>
  `(${failures.length}): ${failures.map(({ host, step }) => `${host} at "${step}"`).join(', ')}`;

/** Final report of a rolling run. `outcome` completes the sentence `Runbook "id" …`. */
export function formatRolloutSummary(taskId: string, record: RolloutRecord, outcome: string): string {
  const { done, failed, allowed, partial, notStarted } = record;
  const total = done.length + failed.length + partial.length + notStarted.length;
  const lines = [`Runbook "${record.runbookId}" ${outcome}. ${done.length} of ${total} hosts done.`];
  if (done.length < total || allowed.length > 0) {
    if (done.length > 0) lines.push(`- Done ${hostList(done)}`);
    if (failed.length > 0) lines.push(`- Failed ${failureList(failed)}`);
    if (allowed.length > 0) lines.push(`- Failures allowed by on_failure ${failureList(allowed)}`);
    if (partial.length > 0) lines.push(`- Stopped partway ${hostList(partial)}`);
    if (notStarted.length > 0) lines.push(`- Not started ${hostList(notStarted)}`);
  }
  if (done.length < total) {
    lines.push('', `Run the remaining hosts: opsh runbook run ${record.runbookId} --resume ${taskId}`);
  }
  return lines.join('\n');
}

const hostNames = z.array(z.string().min(1));
const failures = z.array(z.object({ host: z.string().min(1), step: z.string() }));
const savedTaskSchema = z.object({
  id: z.string(),
  status: z.string(),
  owner: z.object({ pid: z.number(), start: z.string().optional() }).optional(),
  targetExpression: z.string(),
  targetHosts: hostNames.min(1),
  rollout: z.object({
    runbookId: z.string(),
    digest: z.string(),
    variables: z.record(z.string(), z.string()),
    settings: rolloutSchema,
    done: hostNames,
    failed: failures,
    allowed: failures,
    partial: hostNames,
    notStarted: hostNames,
  }),
});

export type SavedRollout = z.infer<typeof savedTaskSchema>;

/** Read the rollout a task left behind, for `opsh runbook run <id> --resume <task-id>`. */
export async function loadRollout(taskId: string, dir: string): Promise<SavedRollout> {
  if (!/^task_[A-Za-z0-9_]+$/.test(taskId)) throw new UserError(`invalid task id "${taskId}"`);
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(path.join(dir, `${taskId}.json`), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new UserError(`task "${taskId}" was not found; a run is saved when its first batch starts`);
    }
    throw new UserError(`task "${taskId}" could not be read: ${(error as Error).message}`);
  }
  if (!(raw as { rollout?: unknown } | null)?.rollout) {
    throw new UserError(`task "${taskId}" is not a rolling runbook run that started a batch`);
  }
  const parsed = savedTaskSchema.safeParse(raw);
  if (!parsed.success) throw new UserError(`task "${taskId}" has an unreadable rollout record`);
  const { status, owner } = parsed.data;
  if (status === 'running' && owner && isSameProcessAlive(owner)) {
    throw new UserError(
      `task "${taskId}" is still running in process ${owner.pid}; wait for it or cancel it first. ` +
        'If that process is not opsh, run the remaining hosts with --target instead of --resume',
    );
  }
  return parsed.data;
}

/** The newest rolling run of a runbook, for `--resume latest`. */
export async function latestRollout(runbookId: string, dir: string): Promise<string> {
  const files = await fs.readdir(dir).catch((): string[] => []);
  // Task ids start with their time.
  for (const file of files.filter((name) => /^task_\w+\.json$/.test(name)).sort().reverse()) {
    try {
      const task = JSON.parse(await fs.readFile(path.join(dir, file), 'utf8')) as Partial<SavedRollout> | null;
      if (task?.rollout?.runbookId === runbookId) return file.slice(0, -'.json'.length);
    } catch {
      // An unreadable file is not a run that could be resumed.
    }
  }
  throw new UserError(`no rolling run of runbook "${runbookId}" was found`);
}

/** Whether the process died during the rollout, so that its last batch may be half done. */
export const wasInterrupted = (saved: SavedRollout): boolean => saved.status === 'running';

/** The hosts a saved rollout targeted. All must still exist, or the rest of the rollout would change meaning. */
export function hostsByName(names: readonly string[], hosts: readonly HostConfig[]): HostConfig[] {
  const byName = new Map(hosts.map((host) => [host.name, host]));
  const missing = names.filter((name) => !byName.has(name));
  if (missing.length > 0) {
    throw new UserError(`opsh: hosts of this rollout are no longer in the inventory: ${missing.join(', ')}`);
  }
  return names.map((name) => byName.get(name)!);
}

/** Check that `saved` can continue with `runbook`, and return its variables. */
export function resumeVariables(
  saved: SavedRollout,
  runbook: Pick<RunbookDocument, 'id' | 'variables' | 'steps'>,
  overrides: Readonly<Record<string, string>>,
): Record<string, string> {
  const { rollout } = saved;
  if (rollout.runbookId !== runbook.id) {
    throw new UserError(`that task ran runbook "${rollout.runbookId}", not "${runbook.id}"`);
  }
  if (rollout.digest !== runbookDigest(runbook)) {
    throw new UserError(
      `runbook "${runbook.id}" has changed since that task; run it again with --target instead of --resume`,
    );
  }
  if (rollout.failed.length + rollout.partial.length + rollout.notStarted.length === 0) {
    throw new UserError('that rollout already finished on every host');
  }
  const variables = { ...rollout.variables, ...overrides };
  const hidden = Object.keys(variables).filter((name) => variables[name]!.includes('[REDACTED]'));
  if (hidden.length > 0) {
    throw new UserError(
      `the saved value of ${hidden.map((name) => `"${name}"`).join(', ')} was redacted; pass it again with --set`,
    );
  }
  return variables;
}
