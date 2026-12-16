import { describe, expect, it } from 'vitest';
import { HookRegistry } from '../../../src/core/hooks.js';

describe('internal hook registry', () => {
  it('registers, emits, and unregisters listeners', () => {
    const hooks = new HookRegistry();
    const task = { id: 'task-1' } as never;
    const seen: string[] = [];
    const unsubscribe = hooks.on('task.started', (event) => seen.push(`start:${event.task.id}`));
    hooks.on('task.started', (event) => seen.push(`second:${event.task.id}`));

    expect(hooks.listenerCount()).toBe(2);
    expect(hooks.listenerCount('task.started')).toBe(2);
    hooks.emit('task.started', { task });
    expect(seen).toEqual(['start:task-1', 'second:task-1']);

    unsubscribe();
    expect(hooks.listenerCount('task.started')).toBe(1);
    hooks.emit('task.started', { task });
    expect(seen).toEqual(['start:task-1', 'second:task-1', 'second:task-1']);

    hooks.clear();
    expect(hooks.listenerCount()).toBe(0);
  });

  it('isolates throwing listeners from the operation', () => {
    const hooks = new HookRegistry();
    const seen: string[] = [];
    hooks.on('tool.started', () => {
      throw new Error('observer failed');
    });
    hooks.on('tool.started', (event) => seen.push(event.tool));
    expect(() =>
      hooks.emit('tool.started', { tool: 'run_command', summary: 'df -h', hosts: ['web-01'] }),
    ).not.toThrow();
    expect(seen).toEqual(['run_command']);
  });
});
