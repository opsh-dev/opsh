import fs from 'node:fs/promises';
import path from 'node:path';
import type { TaskRecord } from '../core/types.js';

/**
 * Write the (already redacted) history file of a task. The previous version
 * stays intact until the new one is on disk, so a crash never loses both.
 */
export async function writeTaskFile(dir: string, task: TaskRecord): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const temp = path.join(dir, `.${task.id}.${process.pid}.tmp`);
  try {
    const file = await fs.open(temp, 'w', 0o600);
    try {
      await file.writeFile(JSON.stringify(task, null, 2));
      await file.sync();
    } finally {
      await file.close();
    }
    await fs.rename(temp, path.join(dir, `${task.id}.json`));
  } catch (error) {
    await fs.unlink(temp).catch(() => undefined);
    throw error;
  }
}
