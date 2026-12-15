import fs from 'node:fs/promises';
import path from 'node:path';
import type { TaskRecord } from '../../core/types.js';
import { contextTurnFromTask } from '../../agent/context.js';
import type { ConversationContextSnapshot } from '../../schema/session.js';
import { Redactor } from '../../safety/redaction.js';
import { tasksDir } from '../../util/paths.js';

/**
 * Sessions written before transcript actions were stored in full kept only the
 * last twelve actions. Their task history still has every tool call, so fill
 * those older turns back in when the task file is available.
 */
const LEGACY_ACTION_CAP = 12;

export async function restoreTruncatedTaskHistory(
  context: ConversationContextSnapshot,
  dir = tasksDir(),
): Promise<boolean> {
  const redactor = new Redactor();
  let changed = false;
  await Promise.all(
    context.turns.map(async (turn) => {
      if (!turn.id || turn.actions.length > LEGACY_ACTION_CAP) return;
      let task: TaskRecord;
      try {
        task = JSON.parse(
          await fs.readFile(path.join(dir, `${turn.id}.json`), 'utf8'),
        ) as TaskRecord;
      } catch {
        return;
      }
      if (task.id !== turn.id || !Array.isArray(task.toolCalls)) return;
      try {
        const restored = contextTurnFromTask(task, redactor, turn.mode);
        if (restored.actions.length <= turn.actions.length) return;
        turn.actions = restored.actions;
        turn.steps = restored.steps;
        changed = true;
      } catch {
        // A malformed or partial task file leaves the saved transcript alone.
      }
    }),
  );
  return changed;
}
