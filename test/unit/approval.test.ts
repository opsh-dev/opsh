import { describe, expect, it } from 'vitest';
import { ApprovalManager } from '../../src/safety/approval.js';
import { Redactor } from '../../src/safety/redaction.js';
import type { ApprovalConfig } from '../../src/config/types.js';
import type { ApprovalDecision, ApprovalRequest, Approver } from '../../src/core/types.js';

class RecordingApprover implements Approver {
  requests: ApprovalRequest[] = [];
  constructor(private readonly approve: (request: ApprovalRequest) => ApprovalDecision = () => ({ approved: true, source: 'user' })) {}
  async requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    this.requests.push(request);
    return this.approve(request);
  }
}

const standard: ApprovalConfig = {
  profile: 'standard',
};

function manager(patch: Partial<ApprovalConfig> = {}, approve?: (request: ApprovalRequest) => ApprovalDecision): {
  approvals: ApprovalManager;
  approver: RecordingApprover;
} {
  const approver = new RecordingApprover(approve);
  return {
    approver,
    approvals: new ApprovalManager({
      config: { ...standard, ...patch },
      redactor: new Redactor(),
      approver,
    }),
  };
}

describe('approval policy', () => {
  it('auto-approves read-only commands in standard mode', async () => {
    const { approvals, approver } = manager();
    const result = await approvals.approveCommand('df -h', 'read-only', ['web-01']);
    expect(result).toEqual({ approved: true, source: 'auto' });
    expect(approver.requests).toHaveLength(0);
  });

  it('asks for modifying and destructive commands', async () => {
    const { approvals, approver } = manager();
    expect((await approvals.approveCommand('systemctl restart nginx', 'modifying', ['web-01'])).approved).toBe(true);
    expect((await approvals.approveCommand('rm -rf /tmp/x', 'destructive', ['web-01'])).approved).toBe(true);
    expect(approver.requests.map((request) => request.title)).toEqual(['Approve modifying command?', 'Approve DESTRUCTIVE command?']);
  });

  it('blocks modifying commands in read-only profile without asking', async () => {
    const { approvals, approver } = manager({ profile: 'read-only' });
    const result = await approvals.approveCommand('systemctl restart nginx', 'modifying', ['web-01']);
    expect(result.approved).toBe(false);
    expect(result.source).toBe('policy');
    expect(approver.requests).toHaveLength(0);
  });

  it('auto-approves read-only commands and denies file writes in read-only profile', async () => {
    const { approvals, approver } = manager({ profile: 'read-only' });
    expect(await approvals.approveCommand('df -h', 'read-only', ['web-01'])).toEqual({
      approved: true,
      source: 'auto',
    });
    const write = await approvals.approveWrite('web-01', '/tmp/x', 'diff');
    expect(write.approved).toBe(false);
    expect(write.source).toBe('policy');
    expect(write.reason).toContain('read-only');
    expect(approver.requests).toHaveLength(0);
  });

  it('auto-approves known modifying commands in trusted mode', async () => {
    const { approvals, approver } = manager({ profile: 'trusted' });
    expect((await approvals.approveCommand('systemctl restart nginx', 'modifying', ['web-01'])).source).toBe('auto');
    expect((await approvals.approveCommand('rm -rf /tmp/x', 'destructive', ['web-01'])).approved).toBe(true);
    expect(approver.requests).toHaveLength(1);
  });

  it('asks for unknown and destructive commands in trusted mode', async () => {
    const { approvals, approver } = manager({ profile: 'trusted' });
    expect(
      (await approvals.approveCommand('some-unknown-tool --flag', 'modifying', ['web-01'], false)).source,
    ).toBe('user');
    expect(
      (await approvals.approveCommand('rm -rf /tmp/x', 'destructive', ['web-01'])).source,
    ).toBe('user');
    expect(approver.requests).toHaveLength(2);
  });

  it('still asks for writes and multi-host targets in trusted mode', async () => {
    const { approvals, approver } = manager({ profile: 'trusted' });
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

  it('never asks in unsafe mode', async () => {
    const { approvals, approver } = manager({ profile: 'unsafe' });
    for (const risk of ['read-only', 'modifying', 'destructive'] as const) {
      const result = await approvals.approveCommand('rm -rf /tmp/x', risk, ['web-01']);
      expect(result).toEqual({ approved: true, source: 'auto' });
    }
    expect(approver.requests).toHaveLength(0);
  });

  it('auto-approves writes, plans, targets, and questions in unsafe mode', async () => {
    const { approvals, approver } = manager({ profile: 'unsafe' });
    expect(await approvals.approveWrite('web-01', '/tmp/x', 'diff')).toMatchObject({
      approved: true,
      source: 'auto',
    });
    expect(await approvals.approvePlan('1. do it')).toMatchObject({
      approved: true,
      source: 'auto',
    });
    expect(
      await approvals.confirmTargetSet('t', ['web-01', 'web-02'], 'tag:web'),
    ).toMatchObject({ approved: true, source: 'auto' });
    expect(await approvals.askUser('Proceed?', ['web-01'], ['yes', 'no'])).toMatchObject({
      approved: true,
      source: 'auto',
      answer: 'yes',
    });
    expect(approver.requests).toHaveLength(0);
  });

  it('supports changing the profile at runtime', async () => {
    const { approvals, approver } = manager({ profile: 'standard' });
    expect((await approvals.approveCommand('systemctl restart nginx', 'modifying', ['web-01'])).source).toBe('user');
    expect(approver.requests).toHaveLength(1);
    approvals.setMode('trusted');
    expect(approvals.getMode()).toBe('trusted');
    expect((await approvals.approveCommand('systemctl restart nginx', 'modifying', ['web-01'])).source).toBe('auto');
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

  it('propagates plan edits', async () => {
    const { approvals, approver } = manager({}, () => ({ approved: true, source: 'user', editedText: '1. revised' }));
    const decision = await approvals.approvePlan('1. original');
    expect(decision.editedText).toBe('1. revised');
    expect(approver.requests[0]?.kind).toBe('plan');
  });
});
