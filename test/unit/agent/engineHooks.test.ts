import { describe, expect, it } from 'vitest';
import { HookRegistry } from '../../../src/core/hooks.js';
import type { TaskRecord } from '../../../src/core/types.js';
import type { ApprovalManager } from '../../../src/safety/approval.js';
import type { Redactor } from '../../../src/safety/redaction.js';
import type { TargetRuntime } from '../../../src/core/targetRuntime.js';
import type { ToolExecutor } from '../../../src/tools/executor.js';
import { AgentEngine } from '../../../src/agent/engine.js';

describe('agent task observer hooks', () => {
  it('emits task start and end events', () => {
    const hooks = new HookRegistry();
    const seen: string[] = [];
    hooks.on('task.started', (event) => seen.push(`start:${event.task.id}`));
    hooks.on('task.ended', (event) => seen.push(`end:${event.task.status}`));
    const engine = new AgentEngine({
      executor: { setEventHandlers: () => {} } as unknown as ToolExecutor,
      approvals: {} as ApprovalManager,
      redactor: {} as Redactor,
      targets: {} as TargetRuntime,
      maxToolIterations: 0,
      maxTokens: 1,
      temperature: 0,
      maxCostUsd: 0,
      inputCostPerMTok: 0,
      outputCostPerMTok: 0,
      cacheReadCostPerMTok: 0,
      cacheWriteCostPerMTok: 0,
      confirmThreshold: 1,
      confirmMultiHost: false,
      planFirst: false,
      tasksDir: '',
      hooks,
    });
    const task = {
      id: 'task-hook',
      status: 'completed',
    } as TaskRecord;
    engine.emit({ type: 'task-start', task });
    engine.emit({ type: 'task-end', task });
    expect(seen).toEqual(['start:task-hook', 'end:completed']);
  });
});
