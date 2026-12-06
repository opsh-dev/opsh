import { describe, expect, it } from 'vitest';
import type { ApprovalRequest } from '../../../src/core/types.js';
import { HeadlessApprover, type HeadlessApprovalOptions } from '../../../src/agent/headless.js';

function request(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    id: 'approval-1',
    kind: 'command',
    title: 'Approve command?',
    detail: 'echo hi',
    hosts: ['web-01'],
    ...overrides,
  };
}

function approver(overrides: Partial<HeadlessApprovalOptions> = {}): HeadlessApprover {
  return new HeadlessApprover({
    allowModifying: false,
    allowDestructive: false,
    allowPlan: false,
    ...overrides,
  });
}

describe('HeadlessApprover', () => {
  it('denies modifying commands by default', async () => {
    const decision = await approver().requestApproval(
      request({ risk: 'modifying', command: 'systemctl restart nginx' }),
    );
    expect(decision.approved).toBe(false);
    expect(decision.source).toBe('policy');
  });

  it('approves modifying commands with the flag', async () => {
    const decision = await approver({ allowModifying: true }).requestApproval(
      request({ risk: 'modifying', command: 'systemctl restart nginx' }),
    );
    expect(decision.approved).toBe(true);
  });

  it('does not let the modifying flag approve a destructive command', async () => {
    const decision = await approver({ allowModifying: true }).requestApproval(
      request({ risk: 'destructive', command: 'rm -rf /srv/app' }),
    );
    expect(decision.approved).toBe(false);

    const allowed = await approver({ allowDestructive: true }).requestApproval(
      request({ risk: 'destructive', command: 'rm -rf /srv/app' }),
    );
    expect(allowed.approved).toBe(true);
  });

  it('gates plans, runbooks, and multi-host sets on the plan flag', async () => {
    const denied = await approver().requestApproval(request({ kind: 'plan' }));
    expect(denied.approved).toBe(false);
    expect((await approver().requestApproval(request({ kind: 'runbook' }))).approved).toBe(false);

    const allowed = await approver({ allowPlan: true }).requestApproval(
      request({ kind: 'multi-host', hosts: ['a', 'b'] }),
    );
    expect(allowed.approved).toBe(true);
    expect((await approver({ allowPlan: true }).requestApproval(request({ kind: 'runbook' }))).approved).toBe(true);
  });

  it('gates writes and never approves sudo', async () => {
    const write = await approver({ allowModifying: true }).requestApproval(
      request({ kind: 'write-file', hosts: ['web-01'] }),
    );
    expect(write.approved).toBe(true);

    const sudo = await approver({ allowModifying: true, allowDestructive: true }).requestApproval(
      request({ kind: 'sudo' }),
    );
    expect(sudo.approved).toBe(false);
  });

  it('answers questions with the first option', async () => {
    const decision = await approver().requestApproval(
      request({ kind: 'question', options: ['yes', 'no'] }),
    );
    expect(decision).toEqual({ approved: true, source: 'auto', answer: 'yes' });
  });
});
