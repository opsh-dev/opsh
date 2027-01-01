import { describe, expect, it, vi } from 'vitest';
import { runRunbook } from '../../../src/agent/runbookRunner.js';
import type { RunbookDocument } from '../../../src/agent/runbooks.js';
import type { AgentRuntime } from '../../../src/agent/runtime.js';
import type { AgentEvent } from '../../../src/agent/types.js';
import type { HostConfig, RiskLevel, TargetPlatform } from '../../../src/config/types.js';
import type { ApprovalRequest, TaskRecord } from '../../../src/core/types.js';
import type { ToolResult } from '../../../src/tools/executor.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { host } from '../../support/fixtures.js';
import { targetRuntime } from '../../support/targets.js';

function runbook(patch: Partial<RunbookDocument> = {}): RunbookDocument {
  return {
    id: 'restart',
    name: 'Restart nginx',
    variables: { service: { default: 'nginx' } },
    steps: [
      { name: 'check', command: 'nginx -t' },
      { name: 'restart', command: 'systemctl restart {{service}}', sudo: true },
    ],
    path: '/tmp/restart.yaml',
    source: 'user',
    ...patch,
  };
}

function resultFor(entries: Array<[string, boolean]>): ToolResult {
  const okCount = entries.filter(([, ok]) => ok).length;
  const failedCount = entries.length - okCount;
  return {
    tool: 'run_command',
    ok: failedCount === 0,
    summary: `${entries.length} host(s): ${okCount} ok, ${failedCount} failed, 0 skipped`,
    results: entries.map(([host, ok]) => ({
      host,
      status: ok ? 'ok' : 'failed',
      exitCode: ok ? 0 : 1,
      durationMs: 5,
      stdout: '',
      stderr: '',
    })),
  };
}

function result(ok = true, hosts = ['web-01']): ToolResult {
  return resultFor(hosts.map((host) => [host, ok] as [string, boolean]));
}

function harness(options: {
  responses?: ToolResult[];
  mode?: 'plan' | 'build';
  approveRunbook?: boolean;
  approveContinue?: boolean;
  risk?: RiskLevel;
  hosts?: HostConfig[];
  probe?: (host: string, timeoutMs?: number) => Promise<TargetPlatform | undefined>;
} = {}) {
  const responses = [...(options.responses ?? [])];
  const calls: Array<{ input: Record<string, unknown>; context: unknown }> = [];
  const requests: ApprovalRequest[] = [];
  const events: AgentEvent[] = [];
  const executor = {
    options: {
      classifier: {
        classify: () => ({
          level: options.risk ?? 'read-only',
          known: true,
          description: 'test',
          reason: 'test',
        }),
      },
    },
    emit: vi.fn(),
    planCommand: (command: string, hosts: string[], sudo: boolean) => ({ command, hosts, sudo }),
    runCommand: vi.fn(async (input: Record<string, unknown>, context: unknown) => {
      calls.push({ input, context });
      return responses.shift() ?? result();
    }),
  };
  const approvals = {
    getMode: () => options.mode ?? 'build',
    planRequiresApproval: () => (options.mode ?? 'build') === 'build',
    resetTask: vi.fn(),
    approveRunbook: vi.fn(async (preview: string, hosts: string[]) => {
      requests.push({
        id: 'approval-1',
        kind: 'runbook',
        title: 'Run runbook?',
        detail: preview,
        hosts,
      });
      return {
        approved: options.approveRunbook ?? true,
        source: 'user' as const,
      };
    }),
  };
  const approveRolloutContinue = vi.fn(async (_report: string, _hosts: string[]) => ({
    approved: options.approveContinue ?? true,
    source: 'user' as const,
  }));
  Object.assign(approvals, { approveRolloutContinue });
  let finished: TaskRecord | undefined;
  const runtime = {
    options: {
      executor,
      approvals,
      redactor: new Redactor(),
      targets: targetRuntime(
        options.hosts ??
          ['web-01', 'web-02'].map((name) => ({
            name,
            address: name,
            port: 22,
            user: 'deploy',
            auth: { type: 'agent' as const },
            tags: ['web'],
          })),
        { ...(options.probe ? { probe: options.probe } : {}) },
      ),
      confirmRunbook: false,
    },
    currentTask: undefined as TaskRecord | undefined,
    currentOnEvent: undefined as ((event: AgentEvent) => void) | undefined,
    emit: (event: AgentEvent) => events.push(event),
    checkpoint: vi.fn(async (_task: TaskRecord) => undefined),
    finish: async (task: TaskRecord) => {
      finished = task;
      return task;
    },
  } as unknown as AgentRuntime;
  return { runtime, executor, approvals, approveRolloutContinue, calls, requests, events, finished: () => finished };
}

describe('runbook runner', () => {
  it('executes steps in order through the executor', async () => {
    const h = harness({
      responses: [
        result(true, ['web-01', 'web-02']),
        result(true, ['web-01', 'web-02']),
      ],
    });
    const task = await runRunbook(h.runtime, {
      runbook: runbook(),
      variables: { service: 'nginx' },
      targetExpression: 'tag:web',
      targetHosts: ['web-01', 'web-02'],
      confirmRunbook: true,
    });
    expect(h.calls).toHaveLength(2);
    expect(h.calls[0]!.input.command).toBe('nginx -t');
    expect(h.calls[1]!.input).toMatchObject({
      command: "systemctl restart 'nginx'",
      sudo: true,
    });
    expect(h.requests).toHaveLength(1);
    expect(task.status).toBe('completed');
    expect(task.summary).toContain('completed 2 steps');
    expect(task.toolCalls).toHaveLength(2);
  });

  it('renders secret variables but masks them in previews, events, and task records', async () => {
    const h = harness({ responses: [result()] });
    const secret = "s3cr3t-'quoted'";
    const task = await runRunbook(h.runtime, {
      runbook: runbook({
        variables: { password: { secret: true, source: 'prompt' } },
        steps: [
          {
            name: 'login',
            command: 'curl -u admin:{{password}} https://example.test',
          },
        ],
      }),
      variables: {},
      secretVariables: { password: secret },
      targetExpression: 'tag:web',
      targetHosts: ['web-01'],
      confirmRunbook: true,
    });
    expect(h.calls).toHaveLength(1);
    expect(String(h.calls[0]!.input.command)).toContain('s3cr3t');
    expect(h.requests[0]!.detail).not.toContain('s3cr3t');
    expect(JSON.stringify(h.events)).not.toContain('s3cr3t');
    expect(JSON.stringify(task)).not.toContain('s3cr3t');
    expect(task.status).toBe('completed');
  });

  it('refuses to run when auto platform detection fails', async () => {
    const h = harness({
      hosts: [host('auto-01', { platform: 'auto' })],
      probe: async () => undefined,
    });
    const task = await runRunbook(h.runtime, {
      runbook: runbook({ steps: [{ name: 'check', command: 'uname -a' }] }),
      variables: {},
      targetExpression: 'auto-01',
      targetHosts: ['auto-01'],
      confirmRunbook: false,
    });
    expect(h.calls).toHaveLength(0);
    expect(task.status).toBe('failed');
    expect(task.summary).toContain('Could not detect the platform of auto-01');
  });

  it('stops at the first failed step by default', async () => {
    const h = harness({ responses: [result(false), result()] });
    const task = await runRunbook(h.runtime, {
      runbook: runbook(),
      variables: {},
      targetExpression: 'tag:web',
      targetHosts: ['web-01'],
      confirmRunbook: false,
    });
    expect(h.calls).toHaveLength(1);
    expect(task.status).toBe('failed');
    expect(task.summary).toContain('failed at step "check"');
  });

  it('continues after a failure when on_failure is continue', async () => {
    const h = harness({ responses: [result(false), result()] });
    const task = await runRunbook(h.runtime, {
      runbook: runbook({
        steps: [
          { name: 'check', command: 'nginx -t', on_failure: 'continue' },
          { name: 'restart', command: 'systemctl restart nginx' },
        ],
      }),
      variables: {},
      targetExpression: 'tag:web',
      targetHosts: ['web-01'],
      confirmRunbook: false,
    });
    expect(h.calls).toHaveLength(2);
    expect(task.status).toBe('failed');
  });

  it('evaluates when success per host against the previous step outcome', async () => {
    const h = harness({
      responses: [
        resultFor([
          ['web-01', false],
          ['web-02', true],
        ]),
        resultFor([['web-02', true]]),
      ],
    });
    const task = await runRunbook(h.runtime, {
      runbook: runbook({
        steps: [
          { name: 'check', command: 'nginx -t', on_failure: 'continue' },
          { name: 'reload', command: 'systemctl reload nginx', when: 'success' },
        ],
      }),
      variables: {},
      targetExpression: 'tag:web',
      targetHosts: ['web-01', 'web-02'],
      confirmRunbook: false,
    });
    expect(h.calls.map((call) => call.input.hosts)).toEqual([
      ['web-01', 'web-02'],
      ['web-02'],
    ]);
    expect(task.status).toBe('failed');
    expect(task.summary).toContain('failed at step "check"');
  });

  it('evaluates when failure per host against the previous step outcome', async () => {
    const h = harness({
      responses: [
        resultFor([
          ['web-01', false],
          ['web-02', true],
        ]),
        resultFor([['web-01', true]]),
      ],
    });
    const task = await runRunbook(h.runtime, {
      runbook: runbook({
        steps: [
          { name: 'check', command: 'nginx -t', on_failure: 'continue' },
          { name: 'rollback', command: 'systemctl restart nginx', when: 'failure' },
        ],
      }),
      variables: {},
      targetExpression: 'tag:web',
      targetHosts: ['web-01', 'web-02'],
      confirmRunbook: false,
    });
    expect(h.calls.map((call) => call.input.hosts)).toEqual([
      ['web-01', 'web-02'],
      ['web-01'],
    ]);
    expect(task.status).toBe('failed');
  });

  it('skips a step with no matching hosts and reports it in the summary', async () => {
    const h = harness();
    const task = await runRunbook(h.runtime, {
      runbook: runbook({
        steps: [{ name: 'rollback', command: 'systemctl restart nginx', when: 'failure' }],
      }),
      variables: {},
      targetExpression: 'tag:web',
      targetHosts: ['web-01'],
      confirmRunbook: false,
    });
    expect(h.calls).toHaveLength(0);
    expect(task.status).toBe('completed');
    expect(task.summary).toContain('completed 0 of 1 steps');
    expect(task.summary).toContain('rollback: skipped (when failure)');
  });

  it('does not apply success or failure conditions to hosts outside the previous step', async () => {
    const h = harness({
      responses: [
        resultFor([['web-01', true]]),
        resultFor([['web-01', true]]),
      ],
    });
    const task = await runRunbook(h.runtime, {
      runbook: runbook({
        steps: [
          { name: 'check', command: 'uptime', hosts: 'web-01' },
          { name: 'reload', command: 'systemctl reload nginx', when: 'success' },
        ],
      }),
      variables: {},
      targetExpression: 'tag:web',
      targetHosts: ['web-01', 'web-02'],
      confirmRunbook: false,
    });
    expect(h.calls.map((call) => call.input.hosts)).toEqual([['web-01'], ['web-01']]);
    expect(task.status).toBe('completed');
  });

  it('refuses a change runbook in plan mode before any step runs', async () => {
    const h = harness({ mode: 'plan', risk: 'modifying' });
    const task = await runRunbook(h.runtime, {
      runbook: runbook({
        steps: [
          { name: 'restart', command: 'systemctl restart nginx', when: 'failure', on_failure: 'continue' },
        ],
      }),
      variables: {},
      targetExpression: 'tag:web',
      targetHosts: ['web-01'],
      confirmRunbook: true,
    });
    expect(h.calls).toHaveLength(0);
    expect(task.status).toBe('failed');
    expect(task.summary).toContain('Plan mode blocks runbook');
  });

  it('cancels when the runbook preview is denied', async () => {
    const h = harness({ approveRunbook: false });
    const task = await runRunbook(h.runtime, {
      runbook: runbook(),
      variables: {},
      targetExpression: 'tag:web',
      targetHosts: ['web-01'],
      confirmRunbook: true,
    });
    expect(h.calls).toHaveLength(0);
    expect(task.status).toBe('cancelled');
    expect(task.summary).toContain('was not approved');
  });
});

describe('cancelling an ordinary runbook', () => {
  /** Cancels while the given step runs; the step then ends with `ok`. */
  async function cancelDuring(step: number, ok: boolean) {
    const abort = new AbortController();
    const h = harness();
    h.executor.runCommand.mockImplementation(async (input: Record<string, unknown>, context: unknown) => {
      h.calls.push({ input, context });
      if (h.calls.length !== step) return result();
      abort.abort();
      return result(ok);
    });
    const task = await runRunbook(h.runtime, {
      runbook: runbook(),
      variables: {},
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      signal: abort.signal,
    });
    return { task, calls: h.calls.length };
  }

  it('is recorded as cancelled when a command was cut short', async () => {
    for (const step of [1, 2]) {
      const { task, calls } = await cancelDuring(step, false);
      expect(calls).toBe(step);
      expect(task.status).toBe('cancelled');
      expect(task.summary).toBe('Runbook cancelled by the operator.');
    }
  });

  it('is recorded as completed when the last step had already finished', async () => {
    expect((await cancelDuring(2, true)).task.status).toBe('completed');
    expect((await cancelDuring(1, true)).task.status).toBe('cancelled');
  });
});

describe('rolling runbook', () => {
  const names = ['web-01', 'web-02', 'web-03', 'web-04'];
  const hosts = names.map((name) => host(name, { tags: name === 'web-04' ? ['web', 'last'] : ['web'] }));
  const twoSteps: RunbookDocument['steps'] = [
    { name: 'deploy', command: 'deploy' },
    { name: 'verify', command: 'verify' },
  ];
  /** Fails `verify` on the given hosts and records which hosts ran each step. */
  function rolling(options: {
    fail?: string[];
    failStep?: string;
    rollout?: RunbookDocument['rollout'];
    steps?: RunbookDocument['steps'];
    completedHosts?: string[];
    confirm?: boolean;
    approveContinue?: boolean;
    signal?: AbortSignal;
    respond?: (command: string, hosts: string[]) => ToolResult | undefined;
  }) {
    const h = harness({ hosts, ...(options.approveContinue === false ? { approveContinue: false } : {}) });
    h.executor.runCommand.mockImplementation(async (input: Record<string, unknown>, context: unknown) => {
      h.calls.push({ input, context });
      const active = input.hosts as string[];
      const command = input.command as string;
      return (
        options.respond?.(command, active) ??
        resultFor(
          active.map((name) => [name, !(command === (options.failStep ?? 'verify') && options.fail?.includes(name))]),
        )
      );
    });
    const run = runRunbook(h.runtime, {
      runbook: runbook({
        variables: {},
        steps: options.steps ?? twoSteps,
        rollout: options.rollout ?? { batches: [1, 2] },
      }),
      variables: {},
      targetExpression: 'tag:web',
      targetHosts: names,
      ...(options.completedHosts ? { completedHosts: options.completedHosts } : {}),
      ...(options.confirm ? { confirmRunbook: true } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const ran = () => h.calls.map(({ input }) => `${input.command as string}: ${(input.hosts as string[]).join(',')}`);
    return { h, run, ran };
  }

  it('finishes every step on a batch before the next batch starts', async () => {
    const { run, ran } = rolling({});
    const task = await run;
    expect(ran()).toEqual([
      'deploy: web-01',
      'verify: web-01',
      'deploy: web-02,web-03',
      'verify: web-02,web-03',
      'deploy: web-04',
      'verify: web-04',
    ]);
    expect(task.status).toBe('completed');
    expect(task.summary).toBe('Runbook "restart" completed. 4 of 4 hosts done.');
    expect(task.rollout).toMatchObject({ done: names, failed: [], partial: [], notStarted: [] });
  });

  it('saves its progress before and after every batch', async () => {
    const { h, run } = rolling({});
    const saved: string[] = [];
    vi.mocked(h.runtime.checkpoint).mockImplementation(async ({ rollout }) => {
      saved.push(`${h.calls.length}: ${[rollout!.done, rollout!.partial, rollout!.notStarted].map((list) => list.length).join('/')}`);
    });
    const task = await run;
    // Nothing runs on a host before the file says that its batch started.
    const total = names.length;
    expect(saved[0]).toBe(`0: 0/1/${total - 1}`);
    expect(saved[1]).toBe(`2: 1/0/${total - 1}`);
    expect(saved[2]).toBe(`2: 1/2/${total - 3}`);
    expect(saved.at(-1)).toBe(`${h.calls.length}: ${total}/0/0`);
    expect(h.events).toContainEqual(expect.objectContaining({ type: 'notice', message: expect.stringContaining(`--resume ${task.id}`) }));
  });

  it('keeps going and warns once when progress cannot be saved', async () => {
    const { h, run } = rolling({});
    vi.mocked(h.runtime.checkpoint).mockRejectedValue(new Error('disk full'));
    expect((await run).status).toBe('completed');
    const notices = h.events.flatMap((event) => (event.type === 'notice' ? [event.message] : []));
    expect(notices.filter((text) => text.includes('disk full'))).toHaveLength(1);
    expect(notices.join()).not.toContain('--resume');
  });

  it('stops at the first failed host by default and reports every host', async () => {
    const { run, ran } = rolling({ fail: ['web-02'] });
    const task = await run;
    expect(ran()).toHaveLength(4);
    expect(task.status).toBe('failed');
    expect(task.rollout).toMatchObject({
      done: ['web-01'],
      failed: [{ host: 'web-02', step: 'verify' }],
      partial: ['web-03'],
      notStarted: ['web-04'],
    });
    expect(task.summary).toContain('stopped: 1 host failed (limit 0). 1 of 4 hosts done.');
    expect(task.summary).toContain(`opsh runbook run restart --resume ${task.id}`);
  });

  it('drops a failed host and keeps going within the limit', async () => {
    const { run, ran } = rolling({
      fail: ['web-02'],
      failStep: 'deploy',
      rollout: { batches: [1, 2], max_failures: 1 },
    });
    const task = await run;
    expect(ran()).toContain('verify: web-03');
    expect(ran().at(-1)).toBe('verify: web-04');
    expect(task.status).toBe('failed');
    expect(task.rollout).toMatchObject({ done: ['web-01', 'web-03', 'web-04'], partial: [], notStarted: [] });
    expect(task.summary).toContain('finished, but 1 host failed (limit 1)');
  });

  it('counts a host that could not be reached as failed', async () => {
    const { run } = rolling({
      respond: (_command, active) =>
        active.includes('web-02')
          ? { ...resultFor(active.map((name) => [name, true])), results: active.map((name) => ({ host: name, status: name === 'web-02' ? 'skipped' : 'ok', exitCode: null, durationMs: 0, stdout: '', stderr: '' })) }
          : undefined,
    });
    expect((await run).rollout?.failed).toEqual([{ host: 'web-02', step: 'deploy' }]);
  });

  it('does not count failures a step allows, but still marks the run failed', async () => {
    const { run } = rolling({
      fail: names,
      failStep: 'deploy',
      steps: [{ name: 'deploy', command: 'deploy', on_failure: 'continue' }, twoSteps[1]!],
    });
    const task = await run;
    expect(task.status).toBe('failed');
    expect(task.rollout).toMatchObject({ done: names, failed: [] });
    expect(task.rollout?.allowed).toHaveLength(4);
    expect(task.summary).not.toContain('--resume');
  });

  it('stops every batch when a command is refused, whatever the limit', async () => {
    const { run, ran } = rolling({
      rollout: { batches: [1], max_failures: 10 },
      respond: (_command, active) => ({ ...resultFor(active.map((name) => [name, false])), denied: true }),
    });
    const task = await run;
    expect(ran()).toEqual(['deploy: web-01']);
    expect(task.rollout).toMatchObject({ failed: [], partial: ['web-01'], notStarted: ['web-02', 'web-03', 'web-04'] });
    expect(task.summary).toContain('step "deploy" was not allowed to run');
  });

  it('asks once after the first batch, and stops there on no', async () => {
    const yes = rolling({ confirm: true, rollout: { batches: [1] } });
    expect((await yes.run).status).toBe('completed');
    expect(yes.h.approveRolloutContinue).toHaveBeenCalledTimes(1);
    expect(yes.h.approveRolloutContinue.mock.calls[0]![1]).toEqual(['web-02', 'web-03', 'web-04']);

    const no = rolling({ confirm: true, approveContinue: false });
    const task = await no.run;
    expect(no.ran()).toHaveLength(2);
    expect(task.status).toBe('cancelled');
    expect(task.rollout).toMatchObject({ done: ['web-01'], notStarted: ['web-02', 'web-03', 'web-04'] });
  });

  it('never asks between batches without a whole-runbook confirmation', async () => {
    const { h, run } = rolling({});
    await run;
    expect(h.approveRolloutContinue).not.toHaveBeenCalled();
  });

  it('offers the exact steps for approval and shows the batches', async () => {
    const { h, run } = rolling({ confirm: true });
    const task = await run;
    const [preview, , , planned] = h.approvals.approveRunbook.mock.calls[0]! as unknown as [string, string[], AbortSignal, unknown];
    expect(preview).toContain('Rollout: 3 batches, stops at the first failed host');
    expect(preview).toContain('  Batch 2: web-02, web-03');
    expect(planned).toEqual({
      taskId: task.id,
      commands: twoSteps.map(({ command }) => ({ command, hosts: names, sudo: false })),
    });
  });

  it('resumes only on unfinished hosts, with step hosts still checked against the full target', async () => {
    const { run, ran } = rolling({
      completedHosts: ['web-01', 'web-04'],
      steps: [twoSteps[0]!, { name: 'last', command: 'last', hosts: 'tag:last' }],
      rollout: { batches: ['25%'] },
    });
    const task = await run;
    expect(ran()).toEqual(['deploy: web-02', 'deploy: web-03']);
    expect(task.status).toBe('completed');
    expect(task.rollout?.done).toEqual(['web-01', 'web-04', 'web-02', 'web-03']);
  });

  it('can be cancelled during the pause, keeping the finished hosts', async () => {
    const abort = new AbortController();
    const { h, run } = rolling({ rollout: { batches: [1], pause: 600 }, signal: abort.signal });
    await vi.waitFor(() =>
      expect(h.events).toContainEqual({ type: 'notice', message: 'Waiting 600s before the next batch.' }),
    );
    abort.abort();
    const task = await run;
    expect(task.status).toBe('cancelled');
    expect(task.rollout).toMatchObject({ done: ['web-01'], notStarted: ['web-02', 'web-03', 'web-04'] });
    expect(task.summary).toContain('--resume');
  });

  it('does not report hosts of a cancelled step as failed', async () => {
    const abort = new AbortController();
    const { run } = rolling({
      signal: abort.signal,
      respond: (_command, active) => {
        abort.abort();
        return resultFor(active.map((name) => [name, false]));
      },
    });
    const task = await run;
    expect(task.status).toBe('cancelled');
    expect(task.rollout).toMatchObject({ failed: [], partial: ['web-01'] });
  });
});
