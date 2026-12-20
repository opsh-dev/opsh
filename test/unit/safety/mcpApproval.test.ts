import { describe, expect, it } from 'vitest';
import { ApprovalManager } from '../../../src/safety/approval.js';
import { PolicyEngine } from '../../../src/safety/policy.js';
import { Redactor } from '../../../src/safety/redaction.js';
import type { ApprovalDecision, ApprovalRequest, Approver } from '../../../src/core/types.js';
import type { ApprovalMode } from '../../../src/config/types.js';
import { HeadlessApprover } from '../../../src/agent/headless.js';

class RecordingApprover implements Approver {
  requests: ApprovalRequest[] = [];
  constructor(private readonly decision: ApprovalDecision = { approved: true, source: 'user' }) {}
  async requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    this.requests.push(request);
    return this.decision;
  }
}

function manager(mode: ApprovalMode, approver: Approver) {
  return new ApprovalManager({
    config: { profile: mode },
    redactor: new Redactor(),
    approver,
  });
}

describe('MCP approval policy', () => {
  it('auto-approves operator-marked read-only MCP tools in both modes', async () => {
    for (const mode of ['plan', 'build'] as const) {
      const approver = new RecordingApprover();
      const approvals = manager(mode, approver);
      const result = await approvals.approveMcpCall({
        server: 'docs',
        tool: 'search',
        args: { query: 'nginx' },
        readOnly: true,
      });
      expect(result).toMatchObject({ approved: true, source: 'auto', rule: 'read.allow' });
      expect(approver.requests).toHaveLength(0);
    }
  });

  it('asks before a modifying MCP tool in build mode with redacted arguments', async () => {
    const approver = new RecordingApprover();
    const approvals = manager('build', approver);
    const result = await approvals.approveMcpCall({
      server: 'ops',
      tool: 'restart',
      args: { host: 'web-01', password: 'hunter2' },
      readOnly: false,
    });
    expect(result).toMatchObject({ approved: true, source: 'user', rule: 'mcp.ask' });
    expect(approver.requests).toHaveLength(1);
    const request = approver.requests[0]!;
    expect(request.kind).toBe('mcp');
    expect(request.title).toBe('Approve MCP tool ops/restart?');
    expect(request.detail).toContain('Server: ops');
    expect(request.detail).toContain('Tool: restart');
    expect(request.detail).toContain('web-01');
    expect(request.detail).not.toContain('hunter2');
    expect(request.hosts).toEqual(['mcp:ops']);
  });

  it('blocks modifying MCP tools in plan mode without asking', async () => {
    const approver = new RecordingApprover();
    const approvals = manager('plan', approver);
    const result = await approvals.approveMcpCall({
      server: 'ops',
      tool: 'restart',
      args: {},
      readOnly: false,
    });
    expect(result).toMatchObject({ approved: false, source: 'policy', rule: 'plan.mcp' });
    expect(result.reason).toContain('Plan mode');
    expect(approver.requests).toHaveLength(0);
  });

  it('remembers denied MCP calls for the rest of the session', async () => {
    const approver = new RecordingApprover({ approved: false, source: 'user' });
    const approvals = manager('build', approver);
    const request = {
      server: 'ops',
      tool: 'restart',
      args: { host: 'web-01' },
      readOnly: false,
    };
    const first = await approvals.approveMcpCall(request);
    expect(first.approved).toBe(false);
    expect(first.source).toBe('user');
    const second = await approvals.approveMcpCall(request);
    expect(second).toMatchObject({ approved: false, source: 'policy', rule: 'deny.remembered' });
    expect(approver.requests).toHaveLength(1);
  });

  it('honors headless flags for MCP calls', async () => {
    const denied = new HeadlessApprover({ allowModifying: false, allowDestructive: false, allowPlan: false });
    const allowed = new HeadlessApprover({ allowModifying: true, allowDestructive: false, allowPlan: false });
    const request: ApprovalRequest = {
      id: 'a',
      kind: 'mcp',
      title: 'Approve MCP?',
      detail: 'x',
      hosts: ['mcp:ops'],
      risk: 'modifying',
    };
    expect((await denied.requestApproval(request)).approved).toBe(false);
    expect((await allowed.requestApproval(request)).approved).toBe(true);
  });

  it('uses dedicated policy rules for MCP execution', () => {
    const policy = new PolicyEngine();
    expect(
      policy.evaluate({
        mode: 'build',
        tool: 'mcp:ops:restart',
        capabilities: ['exec'],
        risk: 'modifying',
        scope: 'local',
      }),
    ).toMatchObject({ outcome: 'ask', rule: 'mcp.ask' });
    expect(
      policy.evaluate({
        mode: 'plan',
        tool: 'mcp:ops:restart',
        capabilities: ['exec'],
        risk: 'modifying',
        scope: 'local',
      }),
    ).toMatchObject({ outcome: 'deny', rule: 'plan.mcp' });
  });
});
