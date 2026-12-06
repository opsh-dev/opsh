import { describe, expect, it } from 'vitest';
import { ApprovalManager } from '../../../src/safety/approval.js';
import { Redactor } from '../../../src/safety/redaction.js';
import type { ApprovalConfig } from '../../../src/config/types.js';
import type { ApprovalDecision, ApprovalRequest, Approver } from '../../../src/core/types.js';

class RecordingApprover implements Approver {
  requests: ApprovalRequest[] = [];
  constructor(private readonly approve: (request: ApprovalRequest) => ApprovalDecision = () => ({ approved: true, source: 'user' })) {}
  async requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    this.requests.push(request);
    return this.approve(request);
  }
}

const build: ApprovalConfig = {
  profile: 'build',
};

function manager(patch: Partial<ApprovalConfig> = {}, approve?: (request: ApprovalRequest) => ApprovalDecision): {
  approvals: ApprovalManager;
  approver: RecordingApprover;
} {
  const approver = new RecordingApprover(approve);
  return {
    approver,
    approvals: new ApprovalManager({
      config: { ...build, ...patch },
      redactor: new Redactor(),
      approver,
    }),
  };
}

describe('approval policy', () => {
  it('auto-approves read-only commands in build mode', async () => {
    const { approvals, approver } = manager();
    const result = await approvals.approveCommand('df -h', 'read-only', ['web-01']);
    expect(result).toEqual({ approved: true, source: 'auto' });
    expect(approver.requests).toHaveLength(0);
  });

  it('asks for modifying and destructive commands in build mode', async () => {
    const { approvals, approver } = manager();
    expect((await approvals.approveCommand('systemctl restart nginx', 'modifying', ['web-01'])).approved).toBe(true);
    expect((await approvals.approveCommand('rm -rf /tmp/x', 'destructive', ['web-01'])).approved).toBe(true);
    expect(approver.requests.map((request) => request.title)).toEqual(['Approve modifying command?', 'Approve DESTRUCTIVE command?']);
  });

  it('shows why a command needs approval, redacted', async () => {
    const { approvals, approver } = manager();
    await approvals.approveCommand('x', 'modifying', ['web-01'], undefined, 'Not recognized as read-only: x password=hunter2');
    expect(approver.requests[0]!.detail).toContain('Reason: Not recognized as read-only: x');
    expect(approver.requests[0]!.detail).not.toContain('hunter2');
  });

  it('blocks modifying and destructive commands in plan mode without asking', async () => {
    const { approvals, approver } = manager({ profile: 'plan' });
    for (const risk of ['modifying', 'destructive'] as const) {
      const result = await approvals.approveCommand('systemctl restart nginx', risk, ['web-01']);
      expect(result.approved).toBe(false);
      expect(result.source).toBe('policy');
      expect(result.reason).toContain('Plan mode');
    }
    expect(approver.requests).toHaveLength(0);
  });

  it('auto-approves read-only commands and denies file writes in plan mode', async () => {
    const { approvals, approver } = manager({ profile: 'plan' });
    expect(await approvals.approveCommand('df -h', 'read-only', ['web-01'])).toEqual({
      approved: true,
      source: 'auto',
    });
    const write = await approvals.approveWrite('web-01', '/tmp/x', 'diff');
    expect(write.approved).toBe(false);
    expect(write.source).toBe('policy');
    expect(write.reason).toContain('Plan mode');
    expect(approver.requests).toHaveLength(0);
  });

  it('asks for writes and multi-host targets in build mode', async () => {
    const { approvals, approver } = manager();
    expect(await approvals.approveWrite('web-01', '/tmp/x', 'diff')).toMatchObject({
      approved: true,
      source: 'user',
    });
    expect(
      await approvals.confirmTargetSet('t', ['web-01', 'web-02'], 'tag:web'),
    ).toMatchObject({ approved: true, source: 'user' });
    expect(approver.requests.map((request) => request.kind)).toEqual([
      'write-file',
      'multi-host',
    ]);
  });

  it('asks for plan approval only when execution is possible', async () => {
    const plan = manager({ profile: 'plan' });
    expect(plan.approvals.planRequiresApproval()).toBe(false);
    expect(plan.approver.requests).toHaveLength(0);

    const build = manager({ profile: 'build' });
    expect(build.approvals.planRequiresApproval()).toBe(true);
    expect(await build.approvals.approvePlan('1. do it')).toMatchObject({
      approved: true,
      source: 'user',
    });
    expect(build.approver.requests.map((request) => request.kind)).toEqual(['plan']);
  });

  it('asks for a whole-runbook preview', async () => {
    const { approvals, approver } = manager();
    expect(await approvals.approveRunbook('Runbook: x', ['web-01'])).toMatchObject({
      approved: true,
      source: 'user',
    });
    expect(approver.requests.map((request) => request.kind)).toEqual(['runbook']);
    expect(approver.requests[0]!.detail).toBe('Runbook: x');
  });

  it('asks questions in both modes', async () => {
    for (const profile of ['plan', 'build'] as const) {
      const { approvals, approver } = manager({ profile });
      expect(await approvals.askUser('Proceed?', ['web-01'], ['yes', 'no'])).toMatchObject({
        approved: true,
        source: 'user',
      });
      expect(approver.requests.map((request) => request.kind)).toEqual(['question']);
    }
  });

  it('supports changing the mode at runtime', async () => {
    const { approvals, approver } = manager({ profile: 'build' });
    expect((await approvals.approveCommand('systemctl restart nginx', 'modifying', ['web-01'])).source).toBe('user');
    expect(approver.requests).toHaveLength(1);
    approvals.setMode('plan');
    expect(approvals.getMode()).toBe('plan');
    expect((await approvals.approveCommand('systemctl restart nginx', 'modifying', ['web-01'])).source).toBe('policy');
  });

  it('remembers denied commands for the rest of the session', async () => {
    const { approvals, approver } = manager({}, () => ({ approved: false, source: 'user' }));
    const first = await approvals.approveCommand('rm -rf /tmp/x', 'destructive', ['web-01']);
    expect(first.approved).toBe(false);
    const second = await approvals.approveCommand('rm -rf /tmp/x', 'destructive', ['web-01']);
    expect(second.approved).toBe(false);
    expect(second.source).toBe('policy');
    expect(approver.requests).toHaveLength(1);
  });

  it('requires confirmation for a multi-host target and caches the answer per task', async () => {
    const { approvals, approver } = manager();
    const first = await approvals.confirmTargetSet('t', ['web-01', 'web-02'], 'tag:web');
    const second = await approvals.confirmTargetSet('t', ['web-02', 'web-01'], 'tag:web');
    expect(first.approved).toBe(true);
    expect(second.approved).toBe(true);
    expect(approver.requests).toHaveLength(1);
  });
});
