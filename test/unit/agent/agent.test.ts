import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AgentEngine, type AgentEngineOptions, type AgentEvent } from '../../../src/agent/engine.js';
import { Workspace } from '../../../src/core/workspace.js';
import { LLMError } from '../../../src/llm/errors.js';
import { MockLLMProvider, textResponse, toolResponse } from '../../support/mockProvider.js';
import type { MockResponder } from '../../support/mockProvider.js';
import type { LLMProvider, LLMRequest, LLMResponse } from '../../../src/llm/types.js';
import { DEFAULT_RISK_RULES } from '../../../src/config/defaults.js';
import { RiskClassifier } from '../../../src/safety/risk.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { ApprovalManager } from '../../../src/safety/approval.js';
import { AuditLog } from '../../../src/safety/audit.js';
import { ToolExecutor } from '../../../src/tools/executor.js';
import { MAX_DIFF_INPUT_CHARS } from '../../../src/tools/executor/fileOps.js';
import { InMemorySudo } from '../../../src/safety/sudo.js';
import { estimateMessagesChars, isCheckpointMessage } from '../../../src/agent/compaction.js';
import type { ApprovalDecision, ApprovalRequest, Approver, ConnectionStatus, ExecOptions, ExecResult } from '../../../src/core/types.js';
import type { ApprovalMode, HostConfig, TargetPlatform } from '../../../src/config/types.js';
import { host } from '../../support/fixtures.js';
import { targetRuntime } from '../../support/targets.js';

class FakeSessions {
  calls: Array<{ host: string; command: string }> = [];
  statuses = new Map<string, ConnectionStatus>();
  outputs = new Map<string, string>();
  exitCodes = new Map<string, number>();
  constructor(hosts: string[], connected = true) {
    for (const name of hosts) this.statuses.set(name, connected ? 'connected' : 'disconnected');
  }
  status(host: string): ConnectionStatus {
    return this.statuses.get(host) ?? 'disconnected';
  }
  async exec(host: string, command: string, options: ExecOptions): Promise<ExecResult> {
    this.calls.push({ host, command });
    const stdout = this.outputs.get(host) ?? this.outputs.get('*') ?? `ran ${command}`;
    options.onStdout?.(stdout);
    return {
      exitCode: this.exitCodes.get(host) ?? 0,
      stdout,
      stderr: '',
      timedOut: false,
      remoteKilled: false,
      durationMs: 5,
    };
  }
  async readFile(): Promise<{ content: string; truncated: boolean; size: number }> {
    return { content: '', truncated: false, size: 0 };
  }
  async writeFile(): Promise<void> {}
  async writeFileAtomic(): Promise<{ backupPath?: string }> {
    return {};
  }
}

class RecordingApprover implements Approver {
  requests: ApprovalRequest[] = [];
  constructor(private readonly approve: (request: ApprovalRequest) => ApprovalDecision = () => ({ approved: true, source: 'user' })) {}
  async requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    this.requests.push(request);
    return this.approve(request);
  }
}

interface SetupOptions {
  hosts: HostConfig[];
  target: string[];
  targetExpression?: string;
  responses: Array<ReturnType<typeof textResponse>>;
  approver?: Approver;
  sessions?: FakeSessions;
  withProvider?: boolean;
  /** Replaces the scripted mock provider. */
  provider?: LLMProvider;
  /** Engine options that override the defaults below. */
  engine?: Partial<AgentEngineOptions>;
  approvalProfile?: ApprovalMode;
  maxContextChars?: number;
  maxToolResultChars?: number;
  maxToolIterations?: number;
  contextWindow?: number;
  responder?: MockResponder;
  probe?: (host: string, timeoutMs?: number) => Promise<TargetPlatform | undefined>;
}

async function setup(options: SetupOptions) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-agent-'));
  const redactor = new Redactor();
  const classifier = new RiskClassifier(DEFAULT_RISK_RULES);
  const approvals = new ApprovalManager({
    config: {
      profile: options.approvalProfile ?? 'build',
    },
    redactor,
    approver: options.approver ?? new RecordingApprover(),
  });
  const audit = new AuditLog({ enabled: true, path: path.join(dir, 'audit.jsonl') }, redactor);
  const sessions = options.sessions ?? new FakeSessions(options.hosts.map((entry) => entry.name));
  const targets = targetRuntime(options.hosts, {
    status: (name) => sessions.status(name),
    ...(options.probe ? { probe: options.probe } : {}),
  });
  const sudo = new InMemorySudo(async () => 'sudo-password');
  const executor = new ToolExecutor({
    sessions,
    classifier,
    approvals,
    audit,
    redactor,
    sudo,
    config: { concurrency: 4, maxOutputBytes: 4096, commandTimeoutMs: 5000, failFast: false },
    targets,
  });
  const index = { value: 0 };
  const provider = new MockLLMProvider(
    options.responder ??
      ((_request, callIndex) => {
        const response = options.responses[callIndex];
        if (response) return response;
        return textResponse('No more scripted responses.');
      }),
  );
  const agent = new AgentEngine({
    ...(options.withProvider === false ? {} : { provider: options.provider ?? provider }),
    executor,
    approvals,
    redactor,
    targets,
    maxToolIterations: options.maxToolIterations ?? 10,
    ...(options.maxContextChars !== undefined ? { maxContextChars: options.maxContextChars } : {}),
    ...(options.contextWindow !== undefined ? { contextWindow: options.contextWindow } : {}),
    ...(options.maxToolResultChars !== undefined
      ? { maxToolResultChars: options.maxToolResultChars }
      : {}),
    maxTokens: 4096,
    temperature: 0,
    maxCostUsd: 10,
    inputCostPerMTok: 0,
    outputCostPerMTok: 0,
    cacheReadCostPerMTok: 0,
    cacheWriteCostPerMTok: 0,
    tasksDir: path.join(dir, 'tasks'),
    ...options.engine,
  });
  return { dir, redactor, approvals, audit, sessions, executor, provider, agent, classifier, index };
}

const web = host('web-01', { tags: ['web', 'prod'], group: 'eu' });
const db = host('db-01', { tags: ['db', 'prod'], group: 'eu' });

describe('agent loop', () => {
  it('blocks a task when auto platform detection fails', async () => {
    const auto = host('auto-01', { platform: 'auto' });
    const setupResult = await setup({
      hosts: [auto],
      target: ['auto-01'],
      targetExpression: 'auto-01',
      responses: [textResponse('should not run')],
      probe: async () => undefined,
    });

    const task = await setupResult.agent.runTask({
      prompt: 'check disk',
      targetExpression: 'auto-01',
      targetHosts: ['auto-01'],
    });

    expect(task.status).toBe('failed');
    expect(task.summary).toContain('Could not detect the platform of auto-01');
    expect(setupResult.provider.requests).toHaveLength(0);
  });

  it('passes reasoning effort to model requests', async () => {
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [textResponse('done')],
      engine: { reasoningEffort: 'high' },
    });
    const task = await setupResult.agent.runTask({
      prompt: 'check disk',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });
    expect(task.status).toBe('completed');
    expect(setupResult.provider.requests[0]?.reasoningEffort).toBe('high');
  });

  it('retries a rate-limited model call before output and emits retry state', async () => {
    let calls = 0;
    const provider: LLMProvider = {
      name: 'scripted',
      model: 'model',
      async stream() {
        calls++;
        if (calls === 1) {
          throw new LLMError('rate limited', {
            provider: 'scripted',
            model: 'model',
            kind: 'rate_limit',
            status: 429,
            retryable: true,
          });
        }
        return textResponse('done');
      },
    };
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [],
      provider,
      engine: {
        llmRetry: {
          maxRetries: 2,
          baseDelayMs: 0,
          maxDelayMs: 1,
          maxElapsedMs: 10_000,
        },
      },
    });
    const events: AgentEvent[] = [];
    const task = await setupResult.agent.runTask({
      prompt: 'check disk',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      onEvent: (event) => events.push(event),
    });

    expect(task.status).toBe('completed');
    expect(calls).toBe(2);
    expect(task.retries).toHaveLength(1);
    const retry = events.find((event) => event.type === 'llm-retry');
    expect(retry).toMatchObject({
      type: 'llm-retry',
      attempt: 2,
      maxAttempts: 3,
      kind: 'rate_limit',
      status: 429,
    });
  });

  it('ends a task with a failed summary when a rate limit persists', async () => {
    const provider: LLMProvider = {
      name: 'scripted',
      model: 'model',
      async stream() {
        throw new LLMError('rate limited', {
          provider: 'scripted',
          model: 'model',
          kind: 'rate_limit',
          status: 429,
          retryable: true,
        });
      },
    };
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [],
      provider,
      engine: {
        llmRetry: {
          maxRetries: 1,
          baseDelayMs: 0,
          maxDelayMs: 1,
          maxElapsedMs: 10_000,
        },
      },
    });
    const events: AgentEvent[] = [];
    const task = await setupResult.agent.runTask({
      prompt: 'check disk',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      onEvent: (event) => events.push(event),
    });

    expect(task.status).toBe('failed');
    expect(task.summary).toContain('rate limited');
    expect(events.some((event) => event.type === 'task-end')).toBe(true);
    expect(events.some((event) => event.type === 'error')).toBe(true);
  });

  it('forwards reasoning and preserves thinking blocks across tool turns', async () => {
    const first: LLMResponse = {
      content: [
        {
          type: 'thinking',
          thinking: 'Check disk usage on web-01. token=abc123',
          signature: 'sig-1',
        },
        {
          type: 'tool_use',
          id: 'tool-1',
          name: 'run_command',
          input: { hosts: ['web-01'], command: 'df -h' },
        },
      ],
      stopReason: 'tool_use',
      usage: { inputTokens: 10, outputTokens: 5 },
    };
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [first, textResponse('Disk checked.')],
    });

    const events: AgentEvent[] = [];
    await setupResult.agent.runTask({
      prompt: 'check disk',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      onEvent: (event) => events.push(event),
    });

    const thinking = events
      .filter((event): event is Extract<AgentEvent, { type: 'thinking-text' }> => event.type === 'thinking-text')
      .map((event) => event.text)
      .join('');
    expect(thinking).toContain('Check disk usage');
    expect(thinking).not.toContain('abc123');

    const followup = setupResult.provider.requests[1]?.messages.find((message) => message.role === 'assistant');
    expect(followup?.content).toContainEqual({
      type: 'thinking',
      thinking: 'Check disk usage on web-01. token=abc123',
      signature: 'sig-1',
    });
  });

  it('reuses prompt and summary context for the next task', async () => {
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [textResponse('First summary.'), textResponse('Second summary.')],
    });

    await setupResult.agent.runTask({
      prompt: 'first prompt',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });
    await setupResult.agent.runTask({
      prompt: 'second prompt',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });

    const secondRequest = setupResult.provider.requests[1];
    expect(secondRequest?.messages[0]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: 'first prompt' }],
    });
    expect(secondRequest?.messages[1]).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: 'First summary.' }],
    });
    expect(secondRequest?.messages[2]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: 'second prompt' }],
    });

    const context = setupResult.agent.contextMessages();
    expect(context.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    setupResult.agent.clearContext();
    expect(setupResult.agent.contextMessages()).toEqual([]);
  });

  it('restores a conversation snapshot for a new task', async () => {
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [textResponse('Disk is 80% full.'), textResponse('Still 80%.')],
    });

    await setupResult.agent.runTask({
      prompt: 'check disk',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });
    const snapshot = setupResult.agent.contextSnapshot();
    setupResult.agent.clearContext();
    expect(setupResult.agent.contextMessages()).toEqual([]);

    setupResult.agent.restoreContext(snapshot);
    await setupResult.agent.runTask({
      prompt: 'what did you find?',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });

    const second = JSON.stringify(setupResult.provider.requests[1]?.messages);
    expect(second).toContain('check disk');
    expect(second).toContain('Disk is 80% full.');
    expect(second).toContain('what did you find?');
  });

  it('compacts older tool output in the live request without touching the task record', async () => {
    const sessions = new FakeSessions(['web-01']);
    const output = 'log line\n'.repeat(500);
    sessions.outputs.set('*', output);
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      sessions,
      maxContextChars: 5_000,
      maxToolResultChars: 2_000,
      responses: [
        toolResponse('run_command', { hosts: ['web-01'], command: 'uptime' }, 'call-1'),
        toolResponse('run_command', { hosts: ['web-01'], command: 'uptime' }, 'call-2'),
        toolResponse('run_command', { hosts: ['web-01'], command: 'uptime' }, 'call-3'),
        textResponse('done'),
      ],
    });

    const task = await setupResult.agent.runTask({
      prompt: 'check uptime',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });

    expect(task.status).toBe('completed');
    const last = JSON.stringify(setupResult.provider.requests[3]?.messages);
    expect(last).toContain('tool output omitted');
    expect(last).not.toContain(output);
    const record = task.toolCalls[0]?.result as
      | { results: Array<{ stdout: string }> }
      | undefined;
    expect(record?.results[0]?.stdout).toContain('log line');
    expect(record?.results[0]?.stdout.length).toBeGreaterThan(1_000);
  });

  it('summarizes older turns and keeps the newest exchange when the window is tight', async () => {
    const sessions = new FakeSessions(['web-01']);
    sessions.outputs.set(
      '*',
      Array.from({ length: 500 }, (_, i) => `line ${i}: request ${i} completed in ${i % 500}ms`).join('\n'),
    );
    const events: AgentEvent[] = [];
    let summaryCalls = 0;
    let mainCalls = 0;
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      sessions,
      contextWindow: 8_000,
      maxToolResultChars: 30_000,
      responses: [],
      responder: (request) => {
        if (request.system.includes('compact context')) {
          summaryCalls++;
          return textResponse(
            '## Goal and current state\nCheck uptime.\n## Commands and outcomes\n`uptime` succeeded.',
          );
        }
        mainCalls++;
        if (mainCalls <= 3) {
          return toolResponse(
            'run_command',
            { hosts: ['web-01'], command: 'uptime' },
            `call-${mainCalls}`,
          );
        }
        return textResponse('done');
      },
    });

    const task = await setupResult.agent.runTask({
      prompt: 'check uptime',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      onEvent: (event) => events.push(event),
    });

    expect(task.status).toBe('completed');
    expect(summaryCalls).toBeGreaterThan(0);
    const summaryRequests = setupResult.provider.requests.filter((request) =>
      request.system.includes('compact context'),
    );
    expect(summaryRequests[0]?.tools).toEqual([]);
    expect(JSON.stringify(summaryRequests[0]?.messages)).not.toContain('"tool_use"');
    expect(JSON.stringify(summaryRequests[0]?.messages)).not.toContain('"tool_result"');
    const mainRequests = setupResult.provider.requests.filter(
      (request) => !request.system.includes('compact context'),
    );
    const compacted = mainRequests.find((request) => isCheckpointMessage(request.messages[0]!));
    expect(compacted).toBeDefined();
    expect(compacted!.messages).toHaveLength(3);
    expect(JSON.stringify(compacted!.messages)).toContain('Check uptime');
    expect(JSON.stringify(compacted!.messages)).not.toContain('call-1');
    expect(
      events.some(
        (event) => event.type === 'assistant-text' && event.text.includes('Check uptime'),
      ),
    ).toBe(false);
    expect(events.some((event) => event.type === 'notice' && /Context compacted/i.test(event.message))).toBe(true);
  });

  it('compacts and retries after a provider context overflow', async () => {
    const events: AgentEvent[] = [];
    let mainCalls = 0;
    const prompt = 'check the application log line\n'.repeat(2_000);
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      contextWindow: 8_000,
      responses: [],
      responder: () => {
        mainCalls++;
        if (mainCalls === 1) {
          throw new LLMError('prompt is too long', {
            provider: 'mock',
            model: 'mock-model',
            kind: 'context_overflow',
            retryable: false,
          });
        }
        return textResponse('done');
      },
    });

    const task = await setupResult.agent.runTask({
      prompt,
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      onEvent: (event) => events.push(event),
    });

    expect(task.status, task.summary).toBe('completed');
    expect(mainCalls).toBe(2);
    expect(events.some((event) => event.type === 'notice' && /overflow/i.test(event.message))).toBe(true);
    const requests = setupResult.provider.requests;
    expect(requests).toHaveLength(2);
    expect(estimateMessagesChars(requests[1]!.messages)).toBeLessThan(
      estimateMessagesChars(requests[0]!.messages),
    );
  });

  it('falls back to clipping when the summary model fails', async () => {
    const sessions = new FakeSessions(['web-01']);
    sessions.outputs.set(
      '*',
      Array.from({ length: 500 }, (_, i) => `line ${i}: request ${i} completed in ${i % 500}ms`).join('\n'),
    );
    let summaryCalls = 0;
    let mainCalls = 0;
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      sessions,
      contextWindow: 8_000,
      maxToolResultChars: 30_000,
      responses: [],
      responder: (request) => {
        if (request.system.includes('compact context')) {
          summaryCalls++;
          throw new LLMError('summary unavailable', {
            provider: 'mock',
            model: 'mock-model',
            kind: 'auth',
            retryable: false,
          });
        }
        mainCalls++;
        if (mainCalls <= 3) {
          return toolResponse(
            'run_command',
            { hosts: ['web-01'], command: 'uptime' },
            `call-${mainCalls}`,
          );
        }
        return textResponse('done');
      },
    });

    const task = await setupResult.agent.runTask({
      prompt: 'check uptime',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });

    expect(task.status).toBe('completed');
    expect(summaryCalls).toBeGreaterThan(0);
    const mainRequests = setupResult.provider.requests.filter(
      (request) => !request.system.includes('compact context'),
    );
    expect(mainRequests.some((request) => isCheckpointMessage(request.messages[0]!))).toBe(false);
    expect(JSON.stringify(mainRequests.at(-1)?.messages)).toContain('omitted');
  });

  it('blocks a command on a host outside the target set', async () => {
    const setupResult = await setup({
      hosts: [web, db],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [
        toolResponse('run_command', { hosts: ['db-01'], command: 'df -h' }),
        textResponse('Blocked as expected.'),
      ],
    });
    const task = await setupResult.agent.runTask({
      prompt: 'check db',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });
    expect(setupResult.sessions.calls).toHaveLength(0);
    expect(JSON.stringify(setupResult.provider.requests[1])).toContain('outside the current target set');
    expect(task.status).toBe('completed');
    const audit = await fs.readFile(path.join(setupResult.dir, 'audit.jsonl'), 'utf8');
    expect(audit).toContain('"rule":"target.containment"');
    expect(audit).toContain('"decision":"deny"');
  });

  it('holds a destructive command for approval before execution', async () => {
    const approver = new RecordingApprover();
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      approver,
      responses: [
        toolResponse('run_command', { hosts: ['web-01'], command: 'rm -rf /tmp/cache' }),
        textResponse('Cleanup done.'),
      ],
    });
    const task = await setupResult.agent.runTask({
      prompt: 'clean cache',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });
    expect(approver.requests).toHaveLength(1);
    expect(approver.requests[0]?.risk).toBe('destructive');
    expect(setupResult.sessions.calls[0]?.command).toBe('rm -rf /tmp/cache');
    expect(task.commandResults).toHaveLength(1);
    const audit = await fs.readFile(path.join(setupResult.dir, 'audit.jsonl'), 'utf8');
    expect(audit).toContain('rm -rf /tmp/cache');
    expect(audit).toContain('"risk":"destructive"');
  });

  it('records the model-facing exchange with the completed turn', async () => {
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [
        toolResponse('run_command', { hosts: ['web-01'], command: 'df -h' }, 'call-1'),
        textResponse('Disk is fine.'),
      ],
    });
    await setupResult.agent.runTask({
      prompt: 'check disk',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });

    const turn = setupResult.agent.contextSnapshot().turns[0]!;
    expect(turn.id).toBeDefined();
    expect(turn.parentId).toBeNull();
    expect(turn.messages?.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(JSON.stringify(turn.messages)).toContain('df -h');
    expect(JSON.stringify(turn.messages)).toContain('ran df -h');
  });

  it('does not run a command the user denied and remembers the denial', async () => {
    const approver = new RecordingApprover((request) =>
      request.kind === 'command' ? { approved: false, source: 'user' } : { approved: true, source: 'user' },
    );
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      approver,
      responses: [
        toolResponse('run_command', { hosts: ['web-01'], command: 'rm -rf /tmp/cache' }),
        textResponse('I will not run it.'),
        toolResponse('run_command', { hosts: ['web-01'], command: 'rm -rf /tmp/cache' }),
        textResponse('Still denied.'),
      ],
    });
    await setupResult.agent.runTask({ prompt: 'clean', targetExpression: 'web-01', targetHosts: ['web-01'] });
    expect(setupResult.sessions.calls).toHaveLength(0);
    await setupResult.agent.runTask({ prompt: 'try again', targetExpression: 'web-01', targetHosts: ['web-01'] });
    expect(setupResult.sessions.calls).toHaveLength(0);
    expect(approver.requests.filter((request) => request.kind === 'command')).toHaveLength(1);
    expect(JSON.stringify(setupResult.provider.requests.at(-1))).toContain('denied earlier');
    const audit = await fs.readFile(path.join(setupResult.dir, 'audit.jsonl'), 'utf8');
    expect(audit).toContain('"decision":"deny"');
    expect(audit).toContain('"policyRule":"exec.destroy.ask"');
    expect(audit).toContain('"policyRule":"deny.remembered"');
  });

  it('runs multi-host commands without a plan or a target dialog, asking for each change', async () => {
    const approver = new RecordingApprover();
    const setupResult = await setup({
      hosts: [web, db],
      target: ['web-01', 'db-01'],
      targetExpression: 'tag:prod',
      approver,
      responses: [
        toolResponse('run_command', { hosts: ['web-01', 'db-01'], command: 'hostname -I' }),
        toolResponse('run_command', { hosts: ['web-01', 'db-01'], command: 'touch /tmp/a' }),
        toolResponse('run_command', { hosts: ['web-01', 'db-01'], command: 'touch /tmp/b' }),
        textResponse('Done.'),
      ],
    });
    const task = await setupResult.agent.runTask({
      prompt: 'check and touch',
      targetExpression: 'tag:prod',
      targetHosts: ['web-01', 'db-01'],
    });
    expect(task.status).toBe('completed');
    expect(approver.requests.map((request) => request.kind)).toEqual(['command', 'command']);
    expect(JSON.stringify(setupResult.provider.requests)).not.toContain('BLOCKED');
    expect(setupResult.sessions.calls).toHaveLength(6);
  });

  it('runs read-only work on several hosts without any dialog', async () => {
    const approver = new RecordingApprover();
    const { agent, sessions } = await setup({
      hosts: [web, db],
      target: ['web-01', 'db-01'],
      approver,
      responses: [
        toolResponse('run_command', { hosts: ['web-01', 'db-01'], command: 'df -h' }),
        textResponse('Done.'),
      ],
    });
    const run = { targetExpression: 'tag:prod', targetHosts: ['web-01', 'db-01'] };
    expect((await agent.runTask({ prompt: 'check disks', ...run })).status).toBe('completed');
    expect((await agent.runDirectCommand({ command: 'uptime', ...run })).status).toBe('completed');
    expect(approver.requests).toEqual([]);
    expect(sessions.calls).toHaveLength(4);
  });

  it('still records an optional plan in the audit trail', async () => {
    const approver = new RecordingApprover();
    const setupResult = await setup({
      hosts: [web, db],
      target: ['web-01', 'db-01'],
      targetExpression: 'tag:prod',
      approver,
      responses: [
        toolResponse('propose_plan', { plan: '1. Check disk usage on both hosts.' }),
        toolResponse('run_command', { hosts: ['web-01', 'db-01'], command: 'df -h' }),
        textResponse('Both hosts checked.'),
      ],
    });
    await setupResult.agent.runTask({
      prompt: 'check disks',
      targetExpression: 'tag:prod',
      targetHosts: ['web-01', 'db-01'],
    });
    expect(approver.requests.map((request) => request.kind)).toEqual(['plan']);
    expect(setupResult.sessions.calls).toHaveLength(2);
    const audit = await fs.readFile(path.join(setupResult.dir, 'audit.jsonl'), 'utf8');
    expect(audit).toContain('"planHash":"');
  });

  it('does not duplicate the cancellation message when the provider aborts', async () => {
    let started!: () => void;
    const providerStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const provider: LLMProvider = {
      name: 'hanging',
      model: 'hanging',
      stream: (_request, _onEvent, signal) =>
        new Promise<LLMResponse>((_resolve, reject) => {
          started();
          signal?.addEventListener('abort', () => reject(new Error('cancelled')), {
            once: true,
          });
        }),
    };
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [],
      provider,
    });
    const events: AgentEvent[] = [];
    const controller = new AbortController();
    const running = setupResult.agent.runTask({
      prompt: 'wait',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      signal: controller.signal,
      onEvent: (event) => events.push(event),
    });
    await providerStarted;
    controller.abort();
    const task = await running;

    expect(task.status).toBe('cancelled');
    expect(task.summary).toBe('Task cancelled by the operator.');
    expect(events.filter((event) => event.type === 'error')).toHaveLength(0);
    const ended = events.find((event) => event.type === 'task-end');
    expect(ended?.type === 'task-end' ? ended.task.summary : undefined).toBe(
      'Task cancelled by the operator.',
    );
  });

  it('keeps partial streamed output in task activity when canceled mid-answer', async () => {
    let streamed!: () => void;
    const started = new Promise<void>((resolve) => {
      streamed = resolve;
    });
    const provider: LLMProvider = {
      name: 'partial',
      model: 'partial',
      stream: (_request, onEvent, signal) =>
        new Promise<LLMResponse>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('cancelled')), {
            once: true,
          });
          onEvent({ type: 'text-delta', text: 'Partial answer' });
          streamed();
        }),
    };
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [],
      provider,
    });
    const controller = new AbortController();
    const running = setupResult.agent.runTask({
      prompt: 'wait',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      signal: controller.signal,
    });
    await started;
    controller.abort();
    const task = await running;

    expect(task.status).toBe('cancelled');
    expect(task.summary).toBe('Task cancelled by the operator.');
    expect(task.activity).toContainEqual({ kind: 'assistant', text: 'Partial answer' });
  });

  it('holds a destructive multi-host command until each approval resolves', async () => {
    const sessions = new FakeSessions(['web-01', 'db-01'], true);
    const approver = new RecordingApprover((request) => {
      if (request.kind === 'command') {
        expect(request.risk).toBe('destructive');
        expect(sessions.calls).toHaveLength(0);
      }
      return { approved: true, source: 'user' };
    });
    const setupResult = await setup({
      hosts: [web, db],
      target: ['web-01', 'db-01'],
      targetExpression: 'tag:prod',
      sessions,
      approver,
      responses: [
        toolResponse('propose_plan', { plan: '1. Remove caches on both hosts.' }),
        toolResponse('run_command', { hosts: ['web-01', 'db-01'], command: 'rm -rf /tmp/cache' }),
        textResponse('done'),
      ],
    });
    const task = await setupResult.agent.runTask({
      prompt: 'clean caches',
      targetExpression: 'tag:prod',
      targetHosts: ['web-01', 'db-01'],
    });
    expect(approver.requests.some((request) => request.kind === 'plan')).toBe(true);
    expect(approver.requests.some((request) => request.kind === 'command' && request.risk === 'destructive')).toBe(true);
    expect(sessions.calls).toHaveLength(2);
    expect(task.commandResults.every((result) => result.risk === 'destructive')).toBe(true);
  });

  it('reports disconnected hosts as skipped instead of dropping them', async () => {
    const sessions = new FakeSessions(['web-01', 'db-01'], true);
    sessions.statuses.set('db-01', 'disconnected');
    const setupResult = await setup({
      hosts: [web, db],
      target: ['web-01', 'db-01'],
      targetExpression: 'tag:prod',
      sessions,
      responses: [
        toolResponse('propose_plan', { plan: '1. Check both.' }),
        toolResponse('run_command', { hosts: ['web-01', 'db-01'], command: 'uptime' }),
        textResponse('done'),
      ],
    });
    const task = await setupResult.agent.runTask({
      prompt: 'uptime',
      targetExpression: 'tag:prod',
      targetHosts: ['web-01', 'db-01'],
    });
    expect(sessions.calls.map((call) => call.host)).toEqual(['web-01']);
    const result = task.toolCalls.find((call) => call.name === 'run_command')?.result as {
      results: Array<{ host: string; status: string }>;
    };
    expect(result.results.find((entry) => entry.host === 'db-01')?.status).toBe('skipped');
  });

  it('continues running on other hosts when one host fails (no fail-fast)', async () => {
    const sessions = new FakeSessions(['web-01', 'db-01'], true);
    sessions.exitCodes.set('db-01', 2);
    const setupResult = await setup({
      hosts: [web, db],
      target: ['web-01', 'db-01'],
      targetExpression: 'tag:prod',
      sessions,
      responses: [
        toolResponse('propose_plan', { plan: '1. Check both.' }),
        toolResponse('run_command', { hosts: ['web-01', 'db-01'], command: 'uptime' }),
        textResponse('done'),
      ],
    });
    const task = await setupResult.agent.runTask({
      prompt: 'uptime',
      targetExpression: 'tag:prod',
      targetHosts: ['web-01', 'db-01'],
    });
    expect(sessions.calls.map((call) => call.host)).toEqual(['web-01', 'db-01']);
    const result = task.toolCalls.find((call) => call.name === 'run_command')?.result as {
      results: Array<{ host: string; status: string; exitCode: number | null }>;
    };
    expect(result.results.find((entry) => entry.host === 'web-01')?.status).toBe('ok');
    expect(result.results.find((entry) => entry.host === 'db-01')?.status).toBe('failed');
    expect(result.results.find((entry) => entry.host === 'db-01')?.exitCode).toBe(2);
  });

  it('runs a direct command on the target without calling the LLM', async () => {
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [],
      withProvider: false,
    });
    const task = await setupResult.agent.runDirectCommand({
      command: 'uptime',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });
    expect(setupResult.provider.requests).toHaveLength(0);
    expect(setupResult.sessions.calls).toEqual([{ host: 'web-01', command: 'uptime' }]);
    expect(task.status).toBe('completed');
    expect(task.iterations).toBe(1);
    expect(task.usage).toEqual({ inputTokens: 0, outputTokens: 0, costUsd: 0 });
    const audit = await fs.readFile(path.join(setupResult.dir, 'audit.jsonl'), 'utf8');
    expect(audit).toContain('"command":"uptime"');
  });

  it('prices cached input separately from uncached input', async () => {
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [
        {
          ...textResponse('done'),
          usage: {
            inputTokens: 1000,
            outputTokens: 100,
            cacheReadTokens: 400,
            cacheWriteTokens: 100,
          },
        },
      ],
      engine: {
        inputCostPerMTok: 3,
        outputCostPerMTok: 15,
        cacheReadCostPerMTok: 0.3,
        cacheWriteCostPerMTok: 3.75,
      },
    });
    const task = await setupResult.agent.runTask({
      prompt: 'check',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });
    // 500 uncached * 3 + 400 cached * 0.3 + 100 cache-write * 3.75 + 100 out * 15
    expect(task.usage.costUsd).toBeCloseTo(0.003495, 9);
    expect(task.usage.cacheReadTokens).toBe(400);
    expect(task.usage.cacheWriteTokens).toBe(100);
  });

  it('reports the latest request input as prompt-context tokens', async () => {
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [
        {
          ...textResponse('done'),
          usage: { inputTokens: 321, outputTokens: 10 },
        },
      ],
    });
    const events: AgentEvent[] = [];
    await setupResult.agent.runTask({
      prompt: 'check',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      onEvent: (event) => events.push(event),
    });

    const usage = events
      .filter((event): event is Extract<AgentEvent, { type: 'usage' }> => event.type === 'usage')
      .at(-1);
    expect(usage?.contextTokens).toBe(321);
  });

  it('uses provider-reported cost when present', async () => {
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [
        {
          ...textResponse('done'),
          usage: { inputTokens: 1000, outputTokens: 100, costUsd: 0.0123 },
        },
      ],
      engine: {
        inputCostPerMTok: 3,
        outputCostPerMTok: 15,
        cacheReadCostPerMTok: 0.3,
        cacheWriteCostPerMTok: 3.75,
      },
    });
    const task = await setupResult.agent.runTask({
      prompt: 'check',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });
    expect(task.usage.costUsd).toBeCloseTo(0.0123, 9);
  });

  it('wraps up on the final tool round instead of failing', async () => {
    let finalTools: unknown;
    let finalPrompt = '';
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [],
      maxToolIterations: 1,
      responder: (request) => {
        finalTools = request.tools;
        finalPrompt = JSON.stringify(request.messages.at(-1));
        return textResponse('Wrapped up.');
      },
    });
    const task = await setupResult.agent.runTask({
      prompt: 'review the source',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });
    expect(task.status).toBe('completed');
    expect(task.summary).toBe('Wrapped up.');
    expect(task.iterations).toBe(1);
    expect(finalTools).toEqual([]);
    expect(finalPrompt).toContain('last model step');
  });

  it('runs batched read tools with call ids and keeps result order', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-parallel-'));
    await fs.writeFile(path.join(root, 'a.txt'), 'alpha');
    await fs.writeFile(path.join(root, 'b.txt'), 'beta');
    const workspace = new Workspace(root);
    try {
      const setupResult = await setup({
        hosts: [web],
        target: ['web-01'],
        targetExpression: 'web-01',
        responses: [],
        responder: (_request, callIndex) => {
          if (callIndex === 0) {
            return {
              content: [
                { type: 'tool_use', id: 'read-a', name: 'read_file', input: { scope: 'local', path: 'a.txt' } },
                { type: 'tool_use', id: 'read-b', name: 'read_file', input: { scope: 'local', path: 'b.txt' } },
              ],
              stopReason: 'tool_use',
              usage: { inputTokens: 100, outputTokens: 50 },
            };
          }
          return textResponse('done');
        },
      });
      const events: AgentEvent[] = [];
      const task = await setupResult.agent.runTask({
        prompt: 'read both files',
        targetExpression: 'web-01',
        targetHosts: ['web-01'],
        workspace,
        onEvent: (event) => events.push(event),
      });
      expect(task.status).toBe('completed');
      expect(task.toolCalls.map((call) => call.id)).toEqual(['read-a', 'read-b']);
      const toolEvents = events
        .filter(
          (event): event is Extract<AgentEvent, { type: 'tool-event' }> =>
            event.type === 'tool-event',
        )
        .map((event) => event.event);
      const starts = toolEvents
        .filter((event) => event.type === 'tool-start')
        .map((event) => event.callId);
      const results = toolEvents
        .filter((event) => event.type === 'tool-result')
        .map((event) => event.callId);
      expect(new Set(starts)).toEqual(new Set(['read-a', 'read-b']));
      expect(new Set(results)).toEqual(new Set(['read-a', 'read-b']));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('continues a response cut off by the output limit', async () => {
    const requests: LLMRequest[] = [];
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [],
      responder: (request, callIndex) => {
        requests.push(request);
        if (callIndex === 0) return { ...textResponse('First half'), stopReason: 'length' };
        return textResponse('second half');
      },
    });
    const task = await setupResult.agent.runTask({
      prompt: 'write a long answer',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });
    expect(task.status).toBe('completed');
    expect(task.summary).toBe('First half second half');
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1]?.messages)).toContain('output token limit');
  });

  it('does not cap cumulative task tokens', async () => {
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [
        {
          ...textResponse('done'),
          usage: { inputTokens: 5_000_000, outputTokens: 10_000 },
        },
      ],
    });
    const task = await setupResult.agent.runTask({
      prompt: 'review the source',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });
    expect(task.status).toBe('completed');
    expect(task.summary).toBe('done');
  });

  it('still applies risk approval to a direct destructive command', async () => {
    const approver = new RecordingApprover();
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [],
      approver,
      withProvider: false,
    });
    const task = await setupResult.agent.runDirectCommand({
      command: 'rm -rf /tmp/cache',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });
    expect(approver.requests).toHaveLength(1);
    expect(approver.requests[0]?.kind).toBe('command');
    expect(approver.requests[0]?.risk).toBe('destructive');
    expect(setupResult.sessions.calls).toHaveLength(1);
    expect(task.commandResults[0]?.risk).toBe('destructive');
  });

  it('blocks a direct modifying command in plan mode', async () => {
    const approver = new RecordingApprover();
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [],
      approver,
      approvalProfile: 'plan',
      withProvider: false,
    });
    const task = await setupResult.agent.runDirectCommand({
      command: 'systemctl restart nginx',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });
    expect(approver.requests).toHaveLength(0);
    expect(setupResult.sessions.calls).toHaveLength(0);
    expect(task.commandResults).toHaveLength(0);
    expect(task.status).toBe('cancelled');
  });

  it('never sends secrets to the LLM, audit log, or task history', async () => {
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      responses: [
        toolResponse('run_command', { hosts: ['web-01'], command: 'echo token=abc123' }),
        textResponse('The token was handled.'),
      ],
    });
    setupResult.sessions.outputs.set('*', 'password=supersecret\ntoken=abc123\n');
    const transcriptEvents: unknown[] = [];
    const task = await setupResult.agent.runTask({
      prompt: 'check password=hunter2',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      onEvent: (event) => transcriptEvents.push(event),
    });
    const llm = JSON.stringify(setupResult.provider.requests);
    expect(llm).not.toContain('hunter2');
    expect(llm).not.toContain('abc123');
    expect(llm).not.toContain('supersecret');
    const audit = await fs.readFile(path.join(setupResult.dir, 'audit.jsonl'), 'utf8');
    expect(audit).not.toContain('abc123');
    expect(audit).not.toContain('hunter2');
    expect(JSON.stringify(task)).not.toContain('supersecret');
    expect(JSON.stringify(transcriptEvents)).not.toContain('hunter2');
    expect(JSON.stringify(transcriptEvents)).not.toContain('abc123');
    expect(JSON.stringify(transcriptEvents)).not.toContain('supersecret');
    const history = await fs.readFile(path.join(setupResult.dir, 'tasks', `${task.id}.json`), 'utf8');
    expect(history).not.toContain('hunter2');
    expect(history).not.toContain('supersecret');
    expect(task.prompt).not.toContain('hunter2');
  });

  it('uses a bounded preview instead of a full diff for a very large write', async () => {
    const approver = new RecordingApprover();
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      approver,
      responses: [
        toolResponse(
          'write_file',
          {
            hosts: ['web-01'],
            path: '/tmp/large.conf',
            content: `${'x'.repeat(MAX_DIFF_INPUT_CHARS + 100)}\n`,
          },
          'call-large-write',
        ),
        textResponse('Write reviewed.'),
      ],
    });

    await setupResult.agent.runTask({
      prompt: 'write the large config',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });

    const write = approver.requests.find((request) => request.kind === 'write-file');
    expect(write?.detail).toContain('Large change on /tmp/large.conf');
    expect(write?.detail).toContain('The inline diff was not generated');
    expect(write?.detail).toContain('--- new content (preview) ---');
  });

  it('plan mode hides write_file and propose_plan and marks the system prompt', async () => {
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      approvalProfile: 'plan',
      responses: [textResponse('done')],
    });

    await setupResult.agent.runTask({
      prompt: 'investigate disk usage',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });

    const request = setupResult.provider.requests[0]!;
    expect(request.system).toContain('MODE: PLAN');
    expect(request.system).toContain('your reply is the plan');
    expect(request.tools.map((tool) => tool.name)).not.toContain('write_file');
    expect(request.tools.map((tool) => tool.name)).not.toContain('edit_file');
    expect(request.tools.map((tool) => tool.name)).not.toContain('propose_plan');
    expect(request.tools.map((tool) => tool.name)).toContain('run_command');
    expect(request.tools.map((tool) => tool.name)).toContain('read_file');
  });

  it('plan mode blocks write_file and keeps the plan in context without approval', async () => {
    const approver = new RecordingApprover();
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      targetExpression: 'web-01',
      approvalProfile: 'plan',
      approver,
      responses: [
        toolResponse('write_file', { hosts: ['web-01'], path: '/tmp/x', content: 'x' }, 'call-write'),
        textResponse('1. Update /tmp/x on web-01.'),
      ],
    });

    const task = await setupResult.agent.runTask({
      prompt: 'update /tmp/x',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
    });

    const write = task.toolCalls.find((call) => call.name === 'write_file')?.result as {
      ok: boolean;
      summary: string;
    };
    expect(write.ok).toBe(false);
    expect(write.summary).toContain('plan mode');
    // The plan is the assistant's answer, not an approval flow.
    expect(task.plan).toBeUndefined();
    expect(task.summary).toContain('1. Update /tmp/x on web-01.');
    expect(approver.requests).toHaveLength(0);
    expect(JSON.stringify(setupResult.agent.contextMessages())).toContain('1. Update /tmp/x on web-01.');
  });

  it('runs a local-only task when no target is selected', async () => {
    const setupResult = await setup({
      hosts: [web],
      target: [],
      responses: [
        toolResponse(
          'write_file',
          {
            scope: 'local',
            path: 'main.c',
            content: '#include <stdio.h>\nint main(void) { return 0; }\n',
          },
          'call-local-write',
        ),
        textResponse('Created main.c.'),
      ],
    });
    const workspace = new Workspace(setupResult.dir);

    const task = await setupResult.agent.runTask({
      prompt: 'create main.c with a hello world app',
      targetExpression: 'manual',
      targetHosts: [],
      workspace,
    });

    expect(task.status).toBe('completed');
    expect(await fs.readFile(path.join(setupResult.dir, 'main.c'), 'utf8')).toContain('stdio.h');
    const names = setupResult.provider.requests[0]!.tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'list_files',
        'read_file',
        'write_file',
        'edit_file',
        'delete_file',
        'move_file',
        'mkdir',
        'run_command',
      ]),
    );
    expect(names).not.toContain('local_write_file');
    expect(names).not.toContain('local_list');
    expect(names).not.toContain('upload_file');
    expect(names).not.toContain('download_file');
  });

  it('blocks a remote tool call in a local-only task', async () => {
    const setupResult = await setup({
      hosts: [web],
      target: [],
      responses: [
        toolResponse(
          'run_command',
          { hosts: ['web-01'], command: 'id', timeout: 5 },
          'call-remote',
        ),
        textResponse('done'),
      ],
    });

    const task = await setupResult.agent.runTask({
      prompt: 'check the local file',
      targetExpression: 'manual',
      targetHosts: [],
      workspace: new Workspace(setupResult.dir),
    });

    const result = task.toolCalls[0]?.result as { ok: boolean; summary: string };
    expect(result.ok).toBe(false);
    expect(result.summary).toMatch(/outside the (current target set|task)/i);
  });

  it('does not require a plan for local mutations on a multi-host task', async () => {
    const setupResult = await setup({
      hosts: [web, db],
      target: ['web-01', 'db-01'],
      responses: [
        toolResponse(
          'write_file',
          { scope: 'local', path: 'local.txt', content: 'local only' },
          'call-local-write',
        ),
        textResponse('done'),
      ],
    });

    const task = await setupResult.agent.runTask({
      prompt: 'write a local file',
      targetExpression: 'all',
      targetHosts: ['web-01', 'db-01'],
      workspace: new Workspace(setupResult.dir),
    });

    expect(task.status).toBe('completed');
    expect(await fs.readFile(path.join(setupResult.dir, 'local.txt'), 'utf8')).toBe('local only');
  });

  it('still requires a target when no local workspace is available', async () => {
    const setupResult = await setup({
      hosts: [web],
      target: [],
      responses: [textResponse('must not run')],
    });

    const task = await setupResult.agent.runTask({
      prompt: 'restart nginx',
      targetExpression: 'manual',
      targetHosts: [],
    });

    expect(task.status).toBe('failed');
    expect(task.summary).toMatch(/target set is empty/i);
    expect(setupResult.provider.requests).toHaveLength(0);
  });

  it('loads workspace AGENTS.md into the system prompt for a task', async () => {
    const userConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-user-config-'));
    const setupResult = await setup({
      hosts: [web],
      target: ['web-01'],
      responses: [textResponse('done')],
      engine: { userConfigDir },
    });
    await fs.writeFile(
      path.join(setupResult.dir, 'AGENTS.md'),
      'Project guidance: check the maintenance window first.\n',
    );
    await fs.writeFile(
      path.join(userConfigDir, 'AGENTS.md'),
      'User guidance: keep answers short.\n',
    );

    const task = await setupResult.agent.runTask({
      prompt: 'check disk',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      workspace: new Workspace(setupResult.dir),
    });

    expect(task.status).toBe('completed');
    const system = setupResult.provider.requests[0]?.system ?? '';
    expect(system).toContain('keep answers short');
    expect(system).toContain('check the maintenance window first');
  });

  it('advertises a project skill and loads it on demand with use_skill', async () => {
    const userConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-user-config-'));
    const setupResult = await setup({
      hosts: [web],
      target: [],
      responses: [
        toolResponse('use_skill', { id: 'nginx-check' }, 'call-skill'),
        textResponse('done'),
      ],
      engine: { userConfigDir },
    });
    const skillDir = path.join(setupResult.dir, '.opsh', 'skills', 'nginx-check');
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(
      path.join(skillDir, 'SKILL.md'),
      '---\nname: Nginx Check\ndescription: Validate nginx before reloading.\n---\n\nAlways run nginx -t before restarting.\n',
    );

    const task = await setupResult.agent.runTask({
      prompt: 'prepare an nginx reload',
      targetExpression: 'manual',
      targetHosts: [],
      workspace: new Workspace(setupResult.dir),
    });

    expect(task.status).toBe('completed');
    const first = setupResult.provider.requests[0]!;
    expect(first.system).toContain('- nginx-check: Validate nginx before reloading.');
    expect(first.tools.map((tool) => tool.name)).toContain('use_skill');
    const result = task.toolCalls[0]?.result as {
      ok: boolean;
      summary: string;
      results: Array<{ stdout: string }>;
    };
    expect(result.ok).toBe(true);
    expect(result.summary).toContain('Loaded skill "Nginx Check"');
    expect(result.results[0]?.stdout).toContain('Always run nginx -t before restarting.');
  });
});
