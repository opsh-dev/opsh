import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  hostsByName,
  latestRollout,
  loadRollout,
  parseBatches,
  planBatches,
  resumeVariables,
  runbookDigest,
  wasInterrupted,
  type SavedRollout,
} from '../../../src/agent/rollout.js';
import { processIdentity } from '../../../src/util/process.js';
import { parseRunbook } from '../../../src/agent/runbooks.js';
import { rolloutFromFlags } from '../../../src/cli/commands/runbook.js';
import { runRequestSchema } from '../../../src/protocol/schema.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { host } from '../../support/fixtures.js';

const meta = { id: 'deploy', path: '/tmp/deploy.yaml', source: 'user' as const };
const document = (patch: Record<string, unknown> = {}) =>
  parseRunbook({ version: 2, variables: { version: '1' }, steps: [{ name: 'a', command: 'a' }], ...patch }, meta);

describe('batches', () => {
  const hosts = Array.from({ length: 10 }, (_, index) => `h${index}`);

  it('uses each size in turn, repeats the last, and rounds percentages up', () => {
    expect(planBatches(hosts, [1, '25%']).map((batch) => batch.length)).toEqual([1, 3, 3, 3]);
    expect(planBatches(hosts, [4]).map((batch) => batch.length)).toEqual([4, 4, 2]);
    expect(planBatches(hosts, ['100%'])).toEqual([hosts]);
    expect(planBatches(hosts, [1, '25%']).flat()).toEqual(hosts);
  });

  it('takes percentages from the whole target when some hosts are done', () => {
    expect(planBatches(hosts.slice(6), ['20%'], 10).map((batch) => batch.length)).toEqual([2, 2]);
  });

  it('parses sizes and rejects anything else', () => {
    expect(parseBatches('1, 25%')).toEqual([1, '25%']);
    for (const bad of ['', '0', '0%', '101%', '1,', '-1', '1.5', 'half']) {
      expect(() => parseBatches(bad)).toThrow('invalid batch sizes');
    }
  });
});

describe('rollout settings', () => {
  it('reads them from the file and rejects bad values', () => {
    expect(document({ rollout: { batches: [1, '25%'], max_failures: 2, pause: 30 } }).rollout).toEqual({
      batches: [1, '25%'],
      max_failures: 2,
      pause: 30,
    });
    expect(document().rollout).toBeUndefined();
    expect(() => document({ rollout: { batches: ['0%'] } })).toThrow('invalid runbook at rollout.batches.0: use a host count');
    expect(() => document({ rollout: { batches: [1], retries: 1 } })).toThrow('rollout');
  });

  it('lets flags override the file', () => {
    const base = { batches: [1], max_failures: 1, pause: 5 };
    expect(rolloutFromFlags(new Map([['batch', '50%'], ['max-failures', '0']]), base)).toEqual({
      batches: ['50%'],
      max_failures: 0,
      pause: 5,
    });
    expect(rolloutFromFlags(new Map(), undefined)).toBeUndefined();
    expect(() => rolloutFromFlags(new Map([['pause', '5']]), undefined)).toThrow('need --batch');
    expect(() => rolloutFromFlags(new Map([['batch', true as const]]), undefined)).toThrow('--batch requires a value');
    expect(() => rolloutFromFlags(new Map([['max-failures', '-1']]), base)).toThrow('whole number');
  });
});

describe('resume', () => {
  const saved = (patch: Partial<SavedRollout['rollout']> = {}): SavedRollout => ({
    id: 'task_1',
    status: 'failed',
    targetExpression: 'tag:web',
    targetHosts: ['a', 'b'],
    rollout: {
      runbookId: 'deploy',
      digest: runbookDigest(document()),
      variables: { version: '7' },
      settings: { batches: [1] },
      done: ['a'],
      failed: [{ host: 'b', step: 'a' }],
      allowed: [],
      partial: [],
      notStarted: [],
      ...patch,
    },
  });

  describe('from a task file', () => {
    let dir: string;
    beforeEach(async () => {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-rollout-'));
    });
    afterEach(() => fs.rm(dir, { recursive: true, force: true }));
    const write = (id: string, patch: object = {}): Promise<void> =>
      fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify({ ...saved(), id, ...patch }));

    it('refuses a run that is still going, but not one whose process died', async () => {
      await write('task_1', { status: 'running', owner: processIdentity() });
      await expect(loadRollout('task_1', dir)).rejects.toThrow(`still running in process ${process.pid}`);
      await write('task_1', { status: 'running', owner: { pid: 2 ** 30 } });
      expect(wasInterrupted(await loadRollout('task_1', dir))).toBe(true);
      await write('task_1', { owner: undefined });
      expect(wasInterrupted(await loadRollout('task_1', dir))).toBe(false);
    });

    it.skipIf(process.platform !== 'linux')('is not fooled by a process that reused the pid', async () => {
      await write('task_1', { status: 'running', owner: { pid: process.pid, start: '1-00000000' } });
      expect(wasInterrupted(await loadRollout('task_1', dir))).toBe(true);
    });

    it('finds the newest rolling run of a runbook', async () => {
      await write('task_20260101000000_a');
      await write('task_20260102000000_a');
      await write('task_20260103000000_a', { rollout: saved({ runbookId: 'other' }).rollout });
      await write('task_20260104000000_a', { rollout: undefined });
      await fs.writeFile(path.join(dir, 'task_20260105000000_a.json'), '{"ro');
      expect(await latestRollout('deploy', dir)).toBe('task_20260102000000_a');
      await expect(latestRollout('missing', dir)).rejects.toThrow('no rolling run');
    });
  });

  it('keeps the variables of the first run and accepts overrides', () => {
    expect(resumeVariables(saved(), document(), {})).toEqual({ version: '7' });
    expect(resumeVariables(saved(), document(), { version: '8' })).toEqual({ version: '8' });
  });

  it('refuses a changed or different runbook, and a finished rollout', () => {
    expect(() => resumeVariables(saved(), document({ steps: [{ name: 'a', command: 'b' }] }), {})).toThrow('has changed');
    expect(() => resumeVariables(saved({ runbookId: 'other' }), document(), {})).toThrow('"other"');
    expect(() => resumeVariables(saved({ failed: [] }), document(), {})).toThrow('already finished');
  });

  it('saves a hash the default redaction leaves readable', () => {
    const digest = runbookDigest(document());
    expect(new Redactor().redactObject({ digest })).toEqual({ digest });
  });

  it('allows different batches on resume', () => {
    expect(() => resumeVariables(saved(), document({ rollout: { batches: [5] } }), {})).not.toThrow();
  });

  it('asks again for a redacted value', () => {
    expect(() => resumeVariables(saved({ variables: { version: '[REDACTED]' } }), document(), {})).toThrow('--set');
  });

  it('refuses when a host is gone', () => {
    expect(() => hostsByName(['a', 'b'], [host('a')])).toThrow('no longer in the inventory: b');
  });
});

describe('runbook requests', () => {
  const request = (runbook: object) =>
    runRequestSchema.safeParse({
      kind: 'runbook',
      cwd: '/tmp',
      targetExpression: 'a',
      targetHosts: ['a'],
      mode: 'build',
      approvals: { kind: 'interactive' },
      variables: {},
      runbook,
    }).success;

  it('accepts a rollout', () => {
    expect(request(document({ rollout: { batches: [1, '25%'] } }))).toBe(true);
  });
});
