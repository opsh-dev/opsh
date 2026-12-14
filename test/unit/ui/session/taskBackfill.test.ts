import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { TaskRecord } from '../../../../src/core/types.js';
import type { ConversationContextSnapshot } from '../../../../src/agent/context.js';
import { restoreTruncatedTaskHistory } from '../../../../src/ui/session/taskBackfill.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('restoreTruncatedTaskHistory', () => {
  it('restores every action from the task file when a saved turn was capped', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-backfill-'));
    dirs.push(dir);
    const id = 'task-20261214215337_1dde9e33';
    const toolCalls = Array.from({ length: 20 }, (_, index) => ({
      id: `call-${index}`,
      name: 'read_file',
      input: { path: `src/file-${index}.ts` },
      result: {
        tool: 'read_file',
        ok: true,
        summary: `summary-${index}`,
        results: [],
      },
    }));
    const task: TaskRecord = {
      id,
      prompt: 'inspect src',
      targetExpression: 'manual',
      targetHosts: [],
      startedAt: '2026-12-14T21:53:37.954Z',
      endedAt: '2026-12-14T21:54:12.411Z',
      commandResults: [],
      toolCalls,
      activity: toolCalls.map((call, index) => ({
        kind: 'tool' as const,
        callId: call.id,
        label: `label-${index}`,
      })),
      summary: 'Done.',
      iterations: 1,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      status: 'completed',
    };
    await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify(task));

    const context: ConversationContextSnapshot = {
      summary: '',
      turns: [
        {
          id,
          prompt: 'inspect src',
          summary: 'Done.',
          status: 'completed',
          actions: [],
          at: '2026-12-14T21:54:12.411Z',
        },
      ],
    };

    expect(await restoreTruncatedTaskHistory(context, dir)).toBe(true);
    const turn = context.turns[0]!;
    expect(turn.actions).toHaveLength(20);
    expect(turn.actions[0]?.label).toBe('label-0');
    expect(turn.actions[19]?.label).toBe('label-19');
    expect(turn.steps).toHaveLength(20);
    expect(turn.steps?.[19]).toEqual({ kind: 'tool', action: 19 });
  });

  it('leaves a turn alone when its task file is missing', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-backfill-'));
    dirs.push(dir);
    const context: ConversationContextSnapshot = {
      summary: '',
      turns: [
        {
          id: 'task-missing',
          prompt: 'inspect src',
          summary: 'Done.',
          status: 'completed',
          actions: [],
          at: '2026-12-14T21:54:12.411Z',
        },
      ],
    };
    expect(await restoreTruncatedTaskHistory(context, dir)).toBe(false);
    expect(context.turns[0]?.actions).toEqual([]);
  });
});
