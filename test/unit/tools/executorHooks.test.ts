import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_RISK_RULES } from '../../../src/config/defaults.js';
import { HookRegistry } from '../../../src/core/hooks.js';
import type { ExecOptions, ExecResult } from '../../../src/core/types.js';
import { ApprovalManager } from '../../../src/safety/approval.js';
import { AuditLog } from '../../../src/safety/audit.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { RiskClassifier } from '../../../src/safety/risk.js';
import { InMemorySudo } from '../../../src/safety/sudo.js';
import { ToolExecutor } from '../../../src/tools/executor.js';
import type { ToolContext } from '../../../src/tools/executor/types.js';
import { host } from '../../support/fixtures.js';
import { targetRuntime } from '../../support/targets.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('tool executor observer hooks', () => {
  it('emits approval, tool lifecycle, and audit events', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-hook-test-'));
    dirs.push(dir);
    const hooks = new HookRegistry();
    const events: string[] = [];
    hooks.on('approval.requested', () => events.push('approval.requested'));
    hooks.on('approval.decided', (event) => events.push(`approval.decided:${String(event.decision.approved)}`));
    hooks.on('tool.started', (event) => events.push(`tool.started:${event.tool}`));
    hooks.on('tool.finished', (event) => events.push(`tool.finished:${event.tool}:${String(event.ok)}`));
    hooks.on('audit.appended', (event) => events.push(`audit:${event.entry.host}`));
    hooks.on('tool.started', () => {
      throw new Error('observer failure');
    });
    const redactor = new Redactor();
    const approvals = new ApprovalManager({
      config: { profile: 'build' },
      redactor,
      approver: { requestApproval: async () => ({ approved: true, source: 'user' }) },
      hooks,
    });
    const exec = async (_host: string, _command: string, options: ExecOptions): Promise<ExecResult> => {
      options.onStdout?.('ok');
      return {
        exitCode: 0,
        stdout: 'ok',
        stderr: '',
        timedOut: false,
        remoteKilled: false,
        durationMs: 2,
      };
    };
    const sessions = {
      status: () => 'connected' as const,
      exec,
      readFile: async () => ({ content: '', truncated: false, size: 0 }),
      writeFile: async () => undefined,
      writeFileAtomic: async () => ({}),
    };
    const executor = new ToolExecutor({
      sessions,
      classifier: new RiskClassifier(DEFAULT_RISK_RULES),
      approvals,
      audit: new AuditLog({ enabled: true, path: path.join(dir, 'audit.jsonl') }, redactor, hooks),
      redactor,
      sudo: new InMemorySudo(async () => ''),
      config: { concurrency: 1, maxOutputBytes: 4096, commandTimeoutMs: 5000, failFast: false },
      targets: targetRuntime([host('web-01')]),
      hooks,
    });
    const context: ToolContext = {
      taskId: 'task-hooks',
      prompt: 'restart nginx',
      targetExpression: 'web-01',
      targetHosts: ['web-01'],
      targetSet: new Set(['web-01']),
      signal: new AbortController().signal,
    };
    executor.emit({
      type: 'tool-start',
      name: 'run_command',
      summary: 'systemctl restart nginx',
      hosts: ['web-01'],
      risk: 'modifying',
    });
    const result = await executor.runCommand(
      { scope: 'remote', hosts: ['web-01'], command: 'systemctl restart nginx' },
      context,
    );
    executor.emit({ type: 'tool-result', name: 'run_command', result });
    expect(result.ok).toBe(true);
    expect(events).toEqual([
      'tool.started:run_command',
      'approval.requested',
      'approval.decided:true',
      'audit:web-01',
      'tool.finished:run_command:true',
    ]);
  });
});
