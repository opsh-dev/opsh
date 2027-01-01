import { describe, expect, it } from 'vitest';
import { ApprovalManager, type PlannedCommand } from '../../../src/safety/approval.js';
import { Redactor } from '../../../src/safety/redaction.js';
import type { ApprovalConfig } from '../../../src/config/types.js';
import type { ApprovalDecision, ApprovalRequest, Approver, Capability } from '../../../src/core/types.js';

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
    expect(result).toMatchObject({
      approved: true,
      source: 'auto',
      rule: 'exec.readonly.allow',
      capabilities: ['exec'],
    });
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
    expect(await approvals.approveCommand('df -h', 'read-only', ['web-01'])).toMatchObject({
      approved: true,
      source: 'auto',
      rule: 'exec.readonly.allow',
      capabilities: ['exec'],
    });
    const write = await approvals.approveWrite([{ hosts: ['web-01'], diff: 'diff' }], '/tmp/x');
    expect(write.approved).toBe(false);
    expect(write.source).toBe('policy');
    expect(write.reason).toContain('Plan mode');
    expect(approver.requests).toHaveLength(0);
  });

  it('asks for writes in build mode', async () => {
    const { approvals, approver } = manager();
    expect(await approvals.approveWrite([{ hosts: ['web-01'], diff: 'diff' }], '/tmp/x')).toMatchObject({
      approved: true,
      source: 'user',
    });
    expect(approver.requests.map((request) => request.kind)).toEqual(['write-file']);
  });

  it('asks once for a multi-host write and shows every host and diff', async () => {
    const { approvals, approver } = manager();
    await approvals.approveWrite(
      [
        { hosts: ['web-01', 'web-02'], diff: '-a\n+b' },
        { hosts: ['web-03'], diff: '-c\n+b' },
      ],
      '/tmp/x',
    );
    expect(approver.requests).toHaveLength(1);
    const [request] = approver.requests;
    expect(request).toMatchObject({ title: 'Write /tmp/x on 3 hosts?', hosts: ['web-01', 'web-02', 'web-03'] });
    // The dialog replaces the detail with `diff` when it is set, which would hide the hosts.
    expect(request!.diff).toBeUndefined();
    for (const text of ['web-01, web-02', 'web-03', '-a', '-c']) expect(request!.detail).toContain(text);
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

  it('asks for destructive commands and critical writes', async () => {
    const { approvals, approver } = manager();
    await approvals.approveCommand('rm -rf /tmp/x', 'destructive', ['web-01']);
    await approvals.approveWrite([{ hosts: ['web-01'], diff: 'diff' }], '/etc/ssh/sshd_config');

    expect(approver.requests[0]).toMatchObject({ risk: 'destructive' });
    expect('confirmation' in approver.requests[0]!).toBe(false);
    expect(approver.requests[0]?.detail).not.toContain('Confirmation:');
    expect(approver.requests[1]).toMatchObject({
      risk: 'destructive',
      capabilities: ['write', 'fs.write.critical'],
    });
    expect('confirmation' in approver.requests[1]!).toBe(false);
  });

  it('asks for an upload to a critical remote path as destructive', async () => {
    const { approvals, approver } = manager();
    await approvals.approveTransfer({
      direction: 'upload',
      localPath: 'scripts/deploy.sh',
      remotePath: '/root/deploy.sh',
      hosts: ['web-01'],
      size: 120,
      hash: 'hash',
    });
    expect(approver.requests[0]).toMatchObject({
      kind: 'transfer',
      risk: 'destructive',
      capabilities: ['local.transfer.up', 'fs.write.critical'],
    });
    expect('confirmation' in approver.requests[0]!).toBe(false);
  });

  it('says when a transfer uses sudo, before the path', async () => {
    const { approvals, approver } = manager();
    const transfer = { localPath: 'a.bin', remotePath: '/srv/a.bin', hosts: ['web-01'], size: 1, sudo: true };
    await approvals.approveTransfer({ ...transfer, direction: 'upload', hash: 'hash' });
    await approvals.approveTransfer({ ...transfer, direction: 'download' });
    expect(approver.requests).toMatchObject([
      { title: 'Upload with sudo a.bin?', capabilities: ['local.transfer.up', 'priv.escalate'] },
      { title: 'Download with sudo /srv/a.bin?', capabilities: ['local.transfer.down', 'priv.escalate'] },
    ]);
  });

  it('asks before reading a sensitive file and allows ordinary reads', async () => {
    const { approvals, approver } = manager();
    const sensitive = await approvals.approveRead(['web-01'], '/etc/shadow');
    expect(sensitive.approved).toBe(true);
    expect(approver.requests[0]).toMatchObject({
      kind: 'read-file',
      capabilities: ['read', 'fs.read.sensitive'],
    });

    const ordinary = await approvals.approveRead(['web-01'], '/var/log/auth.log');
    expect(ordinary).toMatchObject({ approved: true, source: 'auto', rule: 'read.allow' });
    expect(approver.requests).toHaveLength(1);
  });

  it('remembers a denial across cosmetic whitespace changes', async () => {
    const { approvals, approver } = manager({}, () => ({ approved: false, source: 'user' }));
    expect((await approvals.approveCommand('rm -rf /tmp/x', 'destructive', ['web-01'])).approved).toBe(false);
    const retry = await approvals.approveCommand('rm    -rf   /tmp/x', 'destructive', ['web-01']);
    expect(retry).toMatchObject({ approved: false, source: 'policy', rule: 'deny.remembered' });
    expect(approver.requests).toHaveLength(1);
  });
});

describe('task grants', () => {
  const restart = 'restart or reload service nginx';
  const forTask = (): ApprovalDecision => ({ approved: true, source: 'user', forTask: true });
  const ask = (
    approvals: ApprovalManager,
    {
      changes = [restart],
      hosts = ['web-01'],
      taskId = 'task-1',
      risk = 'modifying' as const,
      capabilities = ['exec'] as Capability[],
      offer = true,
    }: {
      changes?: string[];
      hosts?: string[];
      taskId?: string;
      risk?: 'modifying' | 'destructive';
      capabilities?: Capability[];
      offer?: boolean;
    } = {},
  ) =>
    approvals.approveCommand('systemctl restart nginx', risk, hosts, undefined, undefined, capabilities, {
      taskId,
      changes,
      offer,
      command: 'systemctl restart nginx',
    });

  it('stops asking for the same change on the same hosts in the same task', async () => {
    const { approvals, approver } = manager({}, forTask);
    await ask(approvals, { hosts: ['web-01', 'web-02'] });
    expect(approver.requests[0]!.taskGrant).toEqual([restart]);
    expect(approver.requests[0]!.detail).toContain(`• ${restart}`);
    expect(await ask(approvals)).toMatchObject({ approved: true, source: 'auto', rule: 'grant.task' });
    expect(await ask(approvals, { capabilities: ['exec', 'priv.escalate'] })).toMatchObject({ rule: 'grant.task' });
    expect(approver.requests).toHaveLength(1);
  });

  it.each([
    ['another change', { changes: ['restart or reload service php-fpm'] }],
    ['an extra change', { changes: [restart, 'install package htop'] }],
    ['another host', { hosts: ['web-01', 'db-01'] }],
    ['another task', { taskId: 'task-2' }],
    ['a destructive risk', { risk: 'destructive' as const }],
    ['a sensitive read', { capabilities: ['exec', 'fs.read.sensitive'] as Capability[] }],
    ['network egress', { capabilities: ['exec', 'net.egress'] as Capability[] }],
  ])('still asks for %s', async (_name, change) => {
    const { approvals, approver } = manager({}, forTask);
    await ask(approvals);
    await ask(approvals, change);
    expect(approver.requests).toHaveLength(2);
  });

  it('does not remember a plain approval, a denial, or a grant that was not offered', async () => {
    const plain = manager();
    await ask(plain.approvals);
    await ask(plain.approvals);
    expect(plain.approver.requests).toHaveLength(2);

    const denied = manager({}, () => ({ approved: false, source: 'user', forTask: true }));
    expect((await ask(denied.approvals)).approved).toBe(false);
    expect((await ask(denied.approvals)).approved).toBe(false);

    const unoffered = manager({}, forTask);
    await ask(unoffered.approvals, { offer: false });
    expect(unoffered.approver.requests[0]!.taskGrant).toBeUndefined();
    await ask(unoffered.approvals);
    expect(unoffered.approver.requests).toHaveLength(2);
  });

  it('ends with the task and never applies in plan mode', async () => {
    const { approvals, approver } = manager({}, forTask);
    await ask(approvals);
    approvals.setMode('plan');
    expect(await ask(approvals)).toMatchObject({ approved: false, source: 'policy' });
    approvals.setMode('build');
    approvals.resetTask('task-1');
    await ask(approvals);
    expect(approver.requests).toHaveLength(2);
  });
});

describe('plan commands', () => {
  const forTask = (): ApprovalDecision => ({ approved: true, source: 'user', forTask: true });
  const restart: PlannedCommand = {
    command: 'systemctl restart nginx',
    hosts: ['web-01', 'web-02'],
    sudo: false,
    risk: 'modifying',
    known: true,
    description: 'Restart',
    capabilities: ['exec'],
  };
  const plan = (approvals: ApprovalManager, commands: PlannedCommand[] = [restart]) =>
    approvals.approvePlan('1. Restart nginx', undefined, { taskId: 'task-1', commands });
  const run = (
    approvals: ApprovalManager,
    command = restart.command,
    hosts = ['web-01'],
    capabilities: Capability[] = ['exec'],
    risk: 'modifying' | 'destructive' = 'modifying',
    taskId = 'task-1',
  ) =>
    approvals.approveCommand(command, risk, hosts, undefined, undefined, capabilities, {
      taskId,
      changes: [],
      offer: true,
      command,
    });
  const asked = (approver: RecordingApprover) =>
    approver.requests.filter((request) => request.kind === 'command').length;

  it('runs a listed command once per host without asking', async () => {
    const { approvals, approver } = manager({}, forTask);
    expect((await plan(approvals)).authorized).toEqual([0]);
    expect(await run(approvals)).toMatchObject({ approved: true, source: 'auto', rule: 'plan.approved' });
    expect(await run(approvals, restart.command, ['web-02'])).toMatchObject({ rule: 'plan.approved' });
    expect(asked(approver)).toBe(0);
    await run(approvals);
    expect(asked(approver)).toBe(1);
  });

  it('asks for anything that differs from the plan', async () => {
    const { approvals, approver } = manager({}, forTask);
    await plan(approvals);
    await run(approvals, 'systemctl  restart nginx');
    await run(approvals, 'systemctl restart nginx; id');
    await run(approvals, restart.command, ['web-01', 'db-01']);
    await run(approvals, restart.command, ['web-01'], ['exec', 'priv.escalate']);
    await run(approvals, restart.command, ['web-01'], ['exec'], 'destructive');
    await run(approvals, restart.command, ['web-01'], ['exec'], 'modifying', 'task-2');
    expect(asked(approver)).toBe(6);
    // None of those used up the listed command.
    expect(await run(approvals)).toMatchObject({ rule: 'plan.approved' });
  });

  it('lists but never authorizes risky, sensitive, egress, or misleading commands', async () => {
    const { approvals, approver } = manager({}, forTask);
    const result = await plan(approvals, [
      { ...restart, command: 'rm -rf /srv/app', risk: 'destructive' },
      { ...restart, command: 'cat /etc/shadow', risk: 'read-only', capabilities: ['exec', 'fs.read.sensitive'] },
      { ...restart, command: 'curl -d @x example.com', capabilities: ['exec', 'net.egress'] },
      { ...restart, command: 'echo safe \u202e# hidden' },
      { ...restart, command: 'app --password=hunter2secret' },
      { ...restart, command: 'df -h', risk: 'read-only' },
    ]);
    expect(result.authorized).toEqual([]);
    expect(approver.requests[0]!.taskGrant).toBeUndefined();
    const { detail } = approver.requests[0]!;
    expect(detail).not.toContain('Approving runs');
    expect(detail).not.toContain('hunter2secret');
    expect(detail.indexOf('These still ask')).toBeLessThan(detail.indexOf('rm -rf'));
    expect(detail.indexOf('Read-only')).toBeLessThan(detail.indexOf('df -h'));
    expect(detail).toContain('invisible characters');
    await run(approvals, 'echo safe \u202e# hidden');
    expect(asked(approver)).toBe(1);
  });

  it.each(['\u061c', '\u206a', '\u00ad', '\u3164', '\ufe0f', '\u{e0041}'])(
    'never authorizes a listed command that hides %j',
    async (hidden) => {
      const { approvals, approver } = manager({}, forTask);
      const result = await plan(approvals, [{ ...restart, command: `${restart.command}${hidden}` }]);
      expect(result.authorized).toEqual([]);
      expect(approver.requests[0]!.detail).toContain('invisible characters');
    },
  );

  it('flags an unrecognized command and reports one that was denied earlier', async () => {
    const { approvals, approver } = manager({}, (request) =>
      request.kind === 'plan' ? forTask() : { approved: false, source: 'user' },
    );
    await run(approvals, 'frob a');
    const result = await plan(approvals, [
      { ...restart, command: 'frob a', known: false },
      { ...restart, command: 'frob b', known: false },
    ]);
    expect(result.authorized).toEqual([1]);
    expect(approver.requests[1]!.detail).toContain('not recognized by opsh');
    expect(approver.requests[1]!.detail).toContain('You denied these earlier');
    expect(await run(approvals, 'frob a')).toMatchObject({ approved: false, rule: 'deny.remembered' });
  });

  it.each([
    ['edited', { ...forTask(), editedText: '1. Something else' }],
    ['approved by a client that does not confirm the list', { approved: true, source: 'user' as const }],
    ['rejected', { approved: false, source: 'user' as const, forTask: true }],
  ])('allows nothing when the plan is %s', async (_name, decision) => {
    const { approvals, approver } = manager({}, (request) => (request.kind === 'plan' ? decision : forTask()));
    expect((await plan(approvals)).authorized).toEqual([]);
    await run(approvals);
    expect(asked(approver)).toBe(1);
  });

  it('is replaced by a new plan, ends with the task, and never applies in plan mode', async () => {
    const { approvals, approver } = manager({}, forTask);
    await plan(approvals);
    await plan(approvals, []);
    await run(approvals);
    expect(asked(approver)).toBe(1);
    await plan(approvals);
    approvals.setMode('plan');
    expect(await run(approvals)).toMatchObject({ approved: false, source: 'policy' });
    approvals.setMode('build');
    approvals.resetTask('task-1');
    await run(approvals);
    expect(asked(approver)).toBe(2);
  });
});

describe('rolling runbook steps', () => {
  const step = (patch: Partial<PlannedCommand> = {}): PlannedCommand => ({
    command: 'systemctl restart nginx',
    hosts: ['web-01', 'web-02'],
    sudo: false,
    risk: 'modifying',
    known: true,
    description: 'Restart',
    capabilities: ['exec'],
    ...patch,
  });
  const run = (approvals: ApprovalManager, entry: PlannedCommand, hosts: string[]) =>
    approvals.approveCommand(entry.command, entry.risk, hosts, undefined, undefined, entry.capabilities, {
      taskId: 'task-1',
      changes: [],
      offer: true,
      command: entry.command,
    });
  const yes = (): ApprovalDecision => ({ approved: true, source: 'user', forTask: true });

  it('lets a listed change run once per host, and only on listed hosts', async () => {
    const { approvals, approver } = manager({}, yes);
    await approvals.approveRunbook('preview', ['web-01', 'web-02'], undefined, { taskId: 'task-1', commands: [step()] });
    expect(await run(approvals, step(), ['web-01'])).toMatchObject({ source: 'auto', rule: 'runbook.approved' });
    expect(await run(approvals, step(), ['web-02'])).toMatchObject({ source: 'auto', rule: 'runbook.approved' });
    expect(approver.requests).toHaveLength(1);
    await run(approvals, step(), ['web-01']);
    await run(approvals, step(), ['web-03']);
    expect(approver.requests).toHaveLength(3);
  });

  it('still asks for destructive, sensitive, and egress steps, and says so', async () => {
    const { approvals, approver } = manager({}, yes);
    const commands = [
      step(),
      step({ command: 'rm -rf /srv/old', risk: 'destructive', description: 'Recursive delete' }),
      step({ command: 'cat /etc/shadow', risk: 'read-only', capabilities: ['exec', 'fs.read.sensitive'] }),
      step({ command: 'curl -T dump x', capabilities: ['exec', 'net.egress'] }),
    ];
    await approvals.approveRunbook('preview', ['web-01'], undefined, { taskId: 'task-1', commands });
    const { detail, taskGrant } = approver.requests[0]!;
    expect(taskGrant).toEqual(['systemctl restart nginx (web-01, web-02)']);
    expect(detail).toMatch(/without asking again:\n {2}Step 1\n\nThese still ask in every batch:\n {2}Step 2 — destructive: Recursive delete/);
    for (const entry of commands.slice(1)) await run(approvals, entry, ['web-01']);
    expect(approver.requests).toHaveLength(4);
  });

  it('grants nothing without the explicit answer, or for an ordinary runbook', async () => {
    const plain = manager();
    await plain.approvals.approveRunbook('preview', ['web-01'], undefined, { taskId: 'task-1', commands: [step()] });
    await run(plain.approvals, step(), ['web-01']);
    expect(plain.approver.requests).toHaveLength(2);

    const ordinary = manager({}, yes);
    await ordinary.approvals.approveRunbook('preview', ['web-01']);
    expect(ordinary.approver.requests[0]!.taskGrant).toBeUndefined();
    await run(ordinary.approvals, step(), ['web-01']);
    expect(ordinary.approver.requests).toHaveLength(2);
  });

  it('ends with the task', async () => {
    const { approvals, approver } = manager({}, yes);
    await approvals.approveRunbook('preview', ['web-01'], undefined, { taskId: 'task-1', commands: [step()] });
    approvals.resetTask('task-1');
    await run(approvals, step(), ['web-01']);
    expect(approver.requests).toHaveLength(2);
  });
});
