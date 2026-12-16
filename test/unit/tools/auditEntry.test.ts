import { describe, expect, it } from 'vitest';
import { Redactor } from '../../../src/safety/redaction.js';
import { toolAuditEntry } from '../../../src/tools/executor/audit.js';
import type { ToolContext } from '../../../src/tools/executor/types.js';

function context(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    taskId: 'task-1',
    prompt: 'inspect password=secret',
    targetExpression: 'web',
    targetHosts: ['web'],
    targetSet: new Set(['web']),
    signal: new AbortController().signal,
    planHash: 'plan-hash',
    ...overrides,
  };
}

describe('tool audit entry builder', () => {
  it('applies redaction, defaults, and plan hash', () => {
    const entry = toolAuditEntry(context(), new Redactor(), '/work/project', {
      host: 'web',
      command: 'run token=abc',
      risk: 'modifying',
      action: 'write',
      scope: 'remote',
      decision: 'allow',
      path: '/etc/token=abc',
      exitCode: 0,
      policyRule: 'write.ask',
      capabilities: ['write'],
    });
    expect(entry).toMatchObject({
      taskId: 'task-1',
      host: 'web',
      command: 'run [REDACTED]',
      userPrompt: 'inspect [REDACTED]',
      cwd: '/work/project',
      approvalSource: 'auto',
      durationMs: 0,
      timedOut: false,
      action: 'write',
      scope: 'remote',
      decision: 'allow',
      path: '/etc/[REDACTED]',
      planHash: 'plan-hash',
      policyRule: 'write.ask',
      capabilities: ['write'],
    });
  });

  it('can override the plan hash and omit optional fields', () => {
    const entry = toolAuditEntry(context(), new Redactor(), undefined, {
      host: 'local',
      command: 'read_file',
      risk: 'read-only',
      planHash: '',
    });
    expect(entry.planHash).toBeUndefined();
    expect(entry).not.toHaveProperty('action');
    expect(entry.cwd).toBe(process.cwd());
  });
});
