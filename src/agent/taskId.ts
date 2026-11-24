import { randomBytes } from 'node:crypto';

export function newTaskId(): string {
  const ts = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `task_${ts}_${randomBytes(4).toString('hex')}`;
}
