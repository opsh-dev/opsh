import { describe, expect, it } from 'vitest';
import {
  HEADLESS_SCHEMA_VERSION,
  headlessEventRecord,
  headlessResultRecord,
  headlessStartedRecord,
  serializeHeadlessRecord,
} from '../../../src/protocol/headless.js';
import type { EventEnvelope, RunInfo } from '../../../src/protocol/types.js';
import type { TaskRecord } from '../../../src/core/types.js';
import { Redactor } from '../../../src/safety/redaction.js';

const run: RunInfo = {
  id: 'drun_123',
  kind: 'prompt',
  label: 'check',
  sessionId: 'ses_abcdefgh',
  cwd: '/srv',
  targetHosts: ['web-01'],
  mode: 'build',
  status: 'completed',
  startedAt: '2026-12-20T12:00:00.000Z',
  endedAt: '2026-12-20T12:00:01.000Z',
  attached: 0,
  pending: 0,
  startedBy: 'exec pid 42',
  taskId: 'task_1',
};

const task: TaskRecord = {
  id: 'task_1',
  prompt: 'check',
  targetExpression: 'web-01',
  targetHosts: ['web-01'],
  startedAt: '2026-12-20T12:00:00.000Z',
  endedAt: '2026-12-20T12:00:01.000Z',
  commandResults: [],
  toolCalls: [],
  iterations: 1,
  usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 },
  status: 'completed',
  summary: 'all good',
};

describe('headless JSONL contract', () => {
  it('wraps started, event, and result records in a versioned envelope', () => {
    const started = headlessStartedRecord(run);
    expect(started).toMatchObject({
      schemaVersion: HEADLESS_SCHEMA_VERSION,
      runId: 'drun_123',
      sessionId: 'ses_abcdefgh',
      seq: 0,
      type: 'started',
      data: { run: { id: 'drun_123' } },
    });

    const envelope: EventEnvelope = {
      runId: run.id,
      seq: 3,
      event: { type: 'assistant-text', text: 'hello' },
    };
    expect(headlessEventRecord(run, envelope)).toEqual({
      schemaVersion: 1,
      runId: 'drun_123',
      sessionId: 'ses_abcdefgh',
      seq: 3,
      type: 'event',
      data: { type: 'assistant-text', text: 'hello' },
    });

    expect(headlessResultRecord({ run, task, seq: 4, exitCode: 0 })).toEqual({
      schemaVersion: 1,
      runId: 'drun_123',
      sessionId: 'ses_abcdefgh',
      seq: 4,
      type: 'result',
      data: {
        status: 'completed',
        exitCode: 0,
        exitReason: 'completed',
        taskId: 'task_1',
        summary: 'all good',
        usage: task.usage,
      },
    });
  });

  it('uses null for a sessionless run and maps failure/cancellation reasons', () => {
    const noSession = { ...run, sessionId: undefined, status: 'cancelled' as const, error: 'stopped' };
    expect(headlessStartedRecord(noSession).sessionId).toBeNull();
    const result = headlessResultRecord({
      run: noSession,
      task: { ...task, status: 'cancelled', summary: 'cancelled by user' },
      seq: 1,
      exitCode: 130,
    });
    expect(result.data).toMatchObject({
      status: 'cancelled',
      exitCode: 130,
      exitReason: 'cancelled',
      summary: 'cancelled by user',
      error: 'stopped',
    });

    const failed = headlessResultRecord({
      run: { ...run, status: 'failed', error: 'boom' },
      seq: 2,
      exitCode: 1,
    });
    expect(failed.data).toMatchObject({
      status: 'failed',
      exitCode: 1,
      exitReason: 'failed',
      error: 'boom',
    });
  });

  it('serializes one line and applies redaction', () => {
    const record = headlessEventRecord(run, {
      runId: run.id,
      seq: 1,
      event: { type: 'notice', message: 'token=supersecretvalue' },
    });
    const line = serializeHeadlessRecord(record, new Redactor());
    expect(line.endsWith('\n')).toBe(true);
    expect(line.trim().split('\n')).toHaveLength(1);
    expect(line).not.toContain('supersecretvalue');
    expect(JSON.parse(line)).toMatchObject({
      schemaVersion: 1,
      type: 'event',
      data: { type: 'notice' },
    });
  });
});
