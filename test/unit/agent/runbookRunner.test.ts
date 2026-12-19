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
    finish: async (task: TaskRecord) => {
      finished = task;
      return task;
    },
  } as unknown as AgentRuntime;
  return { runtime, executor, approvals, calls, requests, events, finished: () => finished };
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
