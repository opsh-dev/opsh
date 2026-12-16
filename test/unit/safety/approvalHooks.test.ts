import { describe, expect, it } from 'vitest';
import { HookRegistry } from '../../../src/core/hooks.js';
import type { ApprovalDecision, ApprovalRequest, Approver } from '../../../src/core/types.js';
import { ApprovalManager } from '../../../src/safety/approval.js';
import { Redactor } from '../../../src/safety/redaction.js';

class FixedApprover implements Approver {
  requests: ApprovalRequest[] = [];
  constructor(private readonly approved = true) {}
  async requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    this.requests.push(request);
    return { approved: this.approved, source: 'user' };
  }
}

describe('approval observer hooks', () => {
  it('emits requested and decided without changing the decision', async () => {
    const hooks = new HookRegistry();
    const events: string[] = [];
    hooks.on('approval.requested', (event) => events.push(`requested:${event.request.kind}`));
    hooks.on('approval.decided', (event) =>
      events.push(`decided:${event.request.kind}:${String(event.decision.approved)}`),
    );
    hooks.on('approval.requested', () => {
      throw new Error('observer must not block approval');
    });
    const approver = new FixedApprover(true);
    const approvals = new ApprovalManager({
      config: { profile: 'build' },
      redactor: new Redactor(),
      approver,
      hooks,
    });
    const result = await approvals.approveCommand('systemctl restart nginx', 'modifying', ['web-01']);
    expect(result).toMatchObject({ approved: true, source: 'user' });
    expect(events).toEqual(['requested:command', 'decided:command:true']);
    expect(approver.requests).toHaveLength(1);

    const denied = new ApprovalManager({
      config: { profile: 'build' },
      redactor: new Redactor(),
      approver: new FixedApprover(false),
      hooks,
    });
    expect((await denied.approveWrite([{ hosts: ['web-01'], diff: 'diff' }], '/tmp/x')).approved).toBe(false);
  });
});
