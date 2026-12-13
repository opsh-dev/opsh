import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG } from '../../../src/config/defaults.js';
import type { AgentEngine } from '../../../src/agent/engine.js';
import type { LlmModelConfig } from '../../../src/llm/config.js';
import type { LLMProvider, LLMRequest } from '../../../src/llm/types.js';
import type { TaskRecord } from '../../../src/core/types.js';
import { ApprovalManager } from '../../../src/safety/approval.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { AgentRuntime, type AgentRuntimeDeps } from '../../../src/ui/agentRuntime.js';
import { UIStore } from '../../../src/ui/store.js';
import { TranscriptStream } from '../../../src/ui/transcript/transcriptStream.js';
import { targetRuntime } from '../../support/targets.js';

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function taskRecord(): TaskRecord {
  return {
    id: `task-${Math.random().toString(36).slice(2)}`,
    prompt: '',
    targetExpression: 'web-01',
    targetHosts: ['web-01'],
    startedAt: new Date().toISOString(),
    commandResults: [],
    toolCalls: [],
    iterations: 1,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    status: 'completed',
    summary: 'done',
  };
}

function setup() {
  const store = new UIStore();
  const redactor = new Redactor();
  const approvals = new ApprovalManager({ config: { profile: 'build' }, redactor });
  const stream = new TranscriptStream({
    getState: () => store.getSnapshot(),
    update: (patch) => store.update(patch),
    addTranscript: (item) => store.addTranscript(item),
    nextTranscriptId: () => store.nextTranscriptId(),
    notice: (text, tone) => store.notice(text, tone),
    error: (text) => store.error(text),
  });

  const pending: Array<() => void> = [];
  const calls: Array<{ kind: 'prompt' | 'direct'; run: unknown }> = [];
  const agent = {
    hasProvider: () => true,
    setApprovalPolicy: vi.fn(),
    runTask: async (run: unknown): Promise<TaskRecord> => {
      calls.push({ kind: 'prompt', run });
      await new Promise<void>((resolve) => pending.push(resolve));
      return taskRecord();
    },
    runDirectCommand: async (run: unknown): Promise<TaskRecord> => {
      calls.push({ kind: 'direct', run });
      await new Promise<void>((resolve) => pending.push(resolve));
      return taskRecord();
    },
  } as unknown as AgentEngine;

  const deps = {
    getState: () => store.getSnapshot(),
    update: (patch: Parameters<AgentRuntimeDeps['update']>[0]) => store.update(patch),
    addTranscript: (item: Parameters<AgentRuntimeDeps['addTranscript']>[0]) => store.addTranscript(item),
    nextTranscriptId: () => store.nextTranscriptId(),
    notice: (text: string, tone?: Parameters<AgentRuntimeDeps['notice']>[1]) =>
      store.notice(text, tone),
    error: (text: string) => store.error(text),
    config: () => DEFAULT_CONFIG,
    targets: () => targetRuntime([]),
    executor: () => ({}),
    approvals: () => approvals,
    redactor: () => redactor,
    stream: () => stream,
    enqueueInteraction: () => undefined,
    preferences: () => ({ effortByModel: {}, setSession: () => undefined }),
  } as unknown as AgentRuntimeDeps;

  const runtime = new AgentRuntime(deps);
  (runtime as unknown as { agent?: AgentEngine }).agent = agent;
  (runtime as unknown as { provider?: unknown }).provider = {};
  store.update({
    targetExpression: 'web-01',
    targetHosts: ['web-01'],
    approvalMode: 'build',
  });

  return {
    store,
    approvals,
    runtime,
    calls,
    releaseNext(): void {
      const resolve = pending.shift();
      if (!resolve) throw new Error('no pending task');
      resolve();
    },
  };
}

describe('prompt queue', () => {
  it('queues a prompt and applies the policy selected while the first task runs', async () => {
    const harness = setup();
    const first = harness.runtime.runPrompt('first');
    await flush();
    expect(harness.calls.map((call) => call.kind)).toEqual(['prompt']);
    expect(harness.approvals.getMode()).toBe('build');

    harness.runtime.requestApprovalMode('plan');
    expect(harness.store.getSnapshot().approvalMode).toBe('plan');
    expect(harness.approvals.getMode()).toBe('build');

    await harness.runtime.runPrompt('second');
    const queuedItem = harness.store
      .getSnapshot()
      .transcript.find((item) => item.kind === 'user' && item.text === 'second');
    expect(queuedItem).toMatchObject({ mode: 'plan', queued: true });
    // Output from the running task can arrive after the queued prompt.
    harness.store.notice('first output');

    harness.releaseNext();
    await flush();
    expect(harness.calls).toHaveLength(2);
    expect(harness.approvals.getMode()).toBe('plan');
    const transcript = harness.store.getSnapshot().transcript;
    const activeItem = transcript.find(
      (item) => item.kind === 'user' && item.text === 'second',
    );
    expect(activeItem).toMatchObject({ mode: 'plan', queued: false });
    expect(activeItem && 'turnId' in activeItem ? activeItem.turnId : undefined).toBeTruthy();
    const firstIndex = transcript.findIndex(
      (item) => item.kind === 'user' && item.text === 'first',
    );
    const outputIndex = transcript.findIndex(
      (item) => item.kind === 'notice' && item.text === 'first output',
    );
    const secondIndex = transcript.findIndex(
      (item) => item.kind === 'user' && item.text === 'second',
    );
    expect(firstIndex).toBeLessThan(outputIndex);
    expect(outputIndex).toBeLessThan(secondIndex);

    harness.releaseNext();
    await first;
    await flush();
    expect(harness.store.getSnapshot().taskRunning).toBe(false);
  });

  it('clears queued prompts when the running task is cancelled', async () => {
    const harness = setup();
    const first = harness.runtime.runPrompt('first');
    await flush();
    await harness.runtime.runPrompt('second');
    expect(
      harness.store.getSnapshot().transcript.filter((item) => item.kind === 'user' && item.queued),
    ).toHaveLength(1);

    harness.runtime.cancel();
    expect(
      harness.store.getSnapshot().transcript.filter((item) => item.kind === 'user' && item.queued),
    ).toHaveLength(0);

    harness.releaseNext();
    await first;
    await flush();
    expect(harness.calls).toHaveLength(1);
    expect(harness.store.getSnapshot().taskRunning).toBe(false);
  });

  it('queues /run behind a prompt task', async () => {
    const harness = setup();
    const first = harness.runtime.runPrompt('first');
    await flush();
    await harness.runtime.runDirect('uptime');
    expect(
      harness.store
        .getSnapshot()
        .transcript.find((item) => item.kind === 'user' && item.text === '/run uptime'),
    ).toMatchObject({ queued: true });

    harness.releaseNext();
    await flush();
    expect(harness.calls.map((call) => call.kind)).toEqual(['prompt', 'direct']);
    harness.releaseNext();
    await first;
    await flush();
  });

  it('returns to the newest output when sending, but not when a queued run starts', async () => {
    const harness = setup();
    const first = harness.runtime.runPrompt('first');
    await flush();
    harness.store.update({ scrollBack: 12 });
    await harness.runtime.runPrompt('second');
    expect(harness.store.getSnapshot().scrollBack).toBe(0);
    harness.store.update({ scrollBack: 12 });
    await harness.runtime.runDirect('uptime');
    expect(harness.store.getSnapshot().scrollBack).toBe(0);

    harness.store.update({ scrollBack: 7 });
    harness.releaseNext();
    await flush();
    expect(harness.calls).toHaveLength(2);
    expect(harness.store.getSnapshot().scrollBack).toBe(7);
    harness.releaseNext();
    await flush();
    expect(harness.calls).toHaveLength(3);
    expect(harness.store.getSnapshot().scrollBack).toBe(7);
    harness.releaseNext();
    await first;
    await flush();
  });

  it('cycles the next-prompt mode between plan and build', () => {
    const harness = setup();
    expect(harness.store.getSnapshot().approvalMode).toBe('build');
    expect(harness.approvals.getMode()).toBe('build');

    harness.runtime.cycleApprovalMode();
    expect(harness.store.getSnapshot().approvalMode).toBe('plan');
    expect(harness.approvals.getMode()).toBe('plan');

    harness.runtime.cycleApprovalMode();
    expect(harness.store.getSnapshot().approvalMode).toBe('build');
    expect(harness.approvals.getMode()).toBe('build');
  });

  it('names an untitled session with the active model and low effort', async () => {
    const harness = setup();
    const stream = vi.fn(async (request: LLMRequest) => {
      expect(request.tools).toEqual([]);
      expect(request.reasoningEffort).toBe('low');
      return {
        content: [{ type: 'text', text: 'Check disk usage' }],
        stopReason: 'stop',
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    });
    (harness.runtime as unknown as { provider: LLMProvider }).provider = {
      name: 'test',
      model: 'test',
      stream,
    };
    (harness.runtime as unknown as { activeModel: LlmModelConfig }).activeModel = {
      id: 'mock',
      provider: 'anthropic',
      model: 'test',
      supportsThinking: true,
    };

    await expect(harness.runtime.suggestTitle('check disk')).resolves.toBe('Check disk usage');
    expect(stream).toHaveBeenCalledTimes(1);
  });

  it('attaches the session turn id to the starting prompt', async () => {
    const harness = setup();
    const task = taskRecord();
    const agent = (
      harness.runtime as unknown as {
        agent: { runTask: (run: unknown) => Promise<TaskRecord> };
      }
    ).agent;
    agent.runTask = async (run: unknown): Promise<TaskRecord> => {
      const onEvent = (run as { onEvent?: (event: unknown) => void }).onEvent;
      onEvent?.({ type: 'task-start', task });
      return task;
    };

    await harness.runtime.runPrompt('first');
    const item = harness.store
      .getSnapshot()
      .transcript.find((entry) => entry.kind === 'user' && entry.text === 'first');
    expect(item?.kind === 'user' ? item.sessionTurnId : undefined).toBe(task.id);
  });

  it('runs a prompt locally when no target is selected', async () => {
    const harness = setup();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opsh-local-prompt-'));
    try {
      harness.store.update({
        targetExpression: 'manual',
        targetHosts: [],
        workspaceRoot: dir,
      });

      const run = harness.runtime.runPrompt('create main.c');
      await flush();

      expect(harness.calls).toHaveLength(1);
      const queued = harness.calls[0]?.run as {
        targetExpression: string;
        targetHosts: string[];
        workspace?: unknown;
      };
      expect(queued.targetExpression).toBe('manual');
      expect(queued.targetHosts).toEqual([]);
      expect(queued.workspace).toBeDefined();

      harness.releaseNext();
      await run;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
