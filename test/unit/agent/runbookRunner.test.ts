import { describe, expect, it, vi } from 'vitest';
import { runRunbook } from '../../../src/agent/runbookRunner.js';
import type { RunbookDocument } from '../../../src/agent/runbooks.js';
import type { AgentRuntime } from '../../../src/agent/runtime.js';
import type { AgentEvent } from '../../../src/agent/types.js';
import type { HostConfig, RiskLevel } from '../../../src/config/types.js';
import type { ApprovalRequest, TaskRecord } from '../../../src/core/types.js';
import type { ToolResult } from '../../../src/tools/executor.js';
import { host } from '../../support/fixtures.js';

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

function result(ok = true): ToolResult {
  return {
    tool: 'run_command',
    ok,
    summary: ok ? '1 host(s): 1 ok, 0 failed, 0 skipped' : '1 host(s): 0 ok, 1 failed, 0 skipped',
    results: [
      {
        host: 'web-01',
        status: ok ? 'ok' : 'failed',
        exitCode: ok ? 0 : 1,
        durationMs: 5,
        stdout: '',
        stderr: '',
      },
    ],
  };
}

function harness(options: {
  responses?: ToolResult[];
  mode?: 'plan' | 'build';
  approveRunbook?: boolean;
  risk?: RiskLevel;
  hosts?: HostConfig[];
  detectTargets?: (
    hosts: readonly string[],
    context: { taskId: string; prompt: string },
    signal: AbortSignal,
  ) => Promise<{ unresolved: Array<{ host: string; reason: string }> }>;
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
    runCommand: vi.fn(async (input: Record<string, unknown>, context: unknown) => {
      calls.push({ input, context });
      return responses.shift() ?? result();
    }),
  };
  const approvals = {
    getMode: () => options.mode ?? 'build',
    planRequiresApproval: () => (options.mode ?? 'build') === 'build',
    resetTask: vi.fn(),
    confirmTargetSet: vi.fn(async () => ({ approved: true, source: 'auto' as const })),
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
      redactor: { redact: (text: string) => text, redactObject: (value: unknown) => value },
      hosts:
        options.hosts ??
        ['web-01', 'web-02'].map((name) => ({
          name,
          address: name,
          port: 22,
          user: 'deploy',
          auth: { type: 'agent' as const },
          tags: ['web'],
        })),
      confirmMultiHost: true,
      confirmThreshold: 1,
      confirmRunbook: false,
      prepareHosts: vi.fn(async () => undefined),
      ...(options.detectTargets ? { detectTargets: options.detectTargets } : {}),
      getStatus: () => 'connected',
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
    const h = harness();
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
    expect(h.approvals.confirmTargetSet).not.toHaveBeenCalled();
    expect(task.status).toBe('completed');
    expect(task.summary).toContain('completed 2 steps');
    expect(task.toolCalls).toHaveLength(2);
  });

  it('refuses to run when auto platform detection fails', async () => {
    const h = harness({
      hosts: [host('auto-01', { platform: 'auto' })],
      detectTargets: async () => ({
        unresolved: [{ host: 'auto-01', reason: 'probe failed' }],
      }),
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

  it('continues after a failure when the step asks for it', async () => {
    const h = harness({ responses: [result(false), result()] });
    const task = await runRunbook(h.runtime, {
      runbook: runbook({
        steps: [
          { name: 'check', command: 'nginx -t', continueOnError: true },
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

  it('refuses a change runbook in plan mode before any step runs', async () => {
    const h = harness({ mode: 'plan', risk: 'modifying' });
    const task = await runRunbook(h.runtime, {
      runbook: runbook({ steps: [{ name: 'restart', command: 'systemctl restart nginx' }] }),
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
