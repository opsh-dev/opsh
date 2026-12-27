import { describe, expect, it } from 'vitest';
import { hostsByName, parseBatches, planBatches, resumeVariables, runbookDigest, type SavedRollout } from '../../../src/agent/rollout.js';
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
