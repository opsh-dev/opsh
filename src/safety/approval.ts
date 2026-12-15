import type { ApprovalConfig, ApprovalMode, RiskLevel } from '../config/types.js';
import { UserError } from '../util/errors.js';
import type { HookRegistry } from '../core/hooks.js';
import type { ApprovalDecision, ApprovalRequest, Approver, Capability } from '../core/types.js';
import { Redactor } from './redaction.js';
import { APPROVAL_MODES, type ApprovalModePreset } from './modes.js';
import { commandCapabilities, readCapabilities, writeCapabilities } from './capabilities.js';
import { normalizeCommandKey } from './commandKey.js';
import { classifyReadPath, classifyWritePath, type PathSensitivity } from './paths.js';
import type { TargetPlatform } from '../config/types.js';
import { PolicyEngine, type PolicyDecision } from './policy.js';

export class AutoApprover implements Approver {
  constructor(private readonly decision: boolean = true) {}
  async requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    return {
      approved: this.decision,
      source: 'user',
      answer: request.options?.[0],
    };
  }
}


export interface ApprovalManagerOptions {
  config: ApprovalConfig;
  redactor: Redactor;
  approver?: Approver;
  /** Capability policy; a default engine is used when omitted. */
  policy?: PolicyEngine;
  /** Internal observer hooks; decisions are never changed by hooks. */
  hooks?: HookRegistry;
}

export interface CommandApprovalResult {
  approved: boolean;
  source: 'auto' | 'user' | 'policy';
  reason?: string;
  /** Stable policy or classifier rule recorded in the audit log. */
  rule?: string;
  /** Capabilities attached to this decision. */
  capabilities?: Capability[];
}

/** Central policy gate. Every command and file write must pass through this class. */
export class ApprovalManager {
  private readonly redactor: Redactor;
  private readonly policy: PolicyEngine;
  private approver?: Approver;
  private mode: ApprovalMode;
  private preset: ApprovalModePreset;
  private readonly deniedCommands = new Set<string>();
  private readonly confirmedTargets = new Map<string, boolean>();
  private readonly hooks?: HookRegistry;
  private requestCounter = 0;

  constructor(options: ApprovalManagerOptions) {
    this.mode = options.config.profile;
    this.preset = APPROVAL_MODES[this.mode];
    this.redactor = options.redactor;
    this.approver = options.approver;
    this.policy = options.policy ?? new PolicyEngine();
    this.hooks = options.hooks;
  }

  private async requestApproval(
    request: ApprovalRequest,
    signal?: AbortSignal,
  ): Promise<ApprovalDecision> {
    const approver = this.approver;
    if (!approver) {
      throw new UserError('opsh: approval is required, but no interactive approver is available.');
    }
    this.hooks?.emit('approval.requested', { request });
    const decision = await approver.requestApproval(request, signal);
    this.hooks?.emit('approval.decided', { request, decision });
    return decision;
  }

  setApprover(approver: Approver): void {
    this.approver = approver;
  }

  setMode(mode: ApprovalMode): void {
    this.mode = mode;
    this.preset = APPROVAL_MODES[mode];
  }

  getMode(): ApprovalMode {
    return this.mode;
  }

  resetTask(taskId: string): void {
    for (const key of this.confirmedTargets.keys()) {
      if (key.startsWith(`${taskId}:`)) this.confirmedTargets.delete(key);
    }
  }

  isCommandDenied(command: string): boolean {
    return this.deniedCommands.has(normalizeCommandKey(command));
  }

  denyCommand(command: string): void {
    this.deniedCommands.add(normalizeCommandKey(command));
  }

  clearDenied(): void {
    this.deniedCommands.clear();
  }

  /** Confirm a target set once per task when the mode asks for it. */
  async confirmTargetSet(
    taskId: string,
    hosts: string[],
    expression: string,
    signal?: AbortSignal,
  ): Promise<CommandApprovalResult> {
    if (!this.preset.multiHostConfirmation) return { approved: true, source: 'auto' };
    return this.confirmTargetList(taskId, hosts, expression, signal);
  }

  private async confirmTargetList(
    taskId: string,
    hosts: string[],
    expression: string,
    signal?: AbortSignal,
  ): Promise<CommandApprovalResult> {
    const key = `${taskId}:${[...hosts].sort().join(',')}`;
    const existing = this.confirmedTargets.get(key);
    if (existing === true) return { approved: true, source: 'auto' };
    if (existing === false) return { approved: false, source: 'user', reason: 'Target set was denied.' };
    if (!this.approver) {
      if (hosts.length <= 1) return { approved: true, source: 'auto' };
      throw new UserError('opsh: approval is required for multi-host execution, but no interactive approver is available.');
    }
    const decision = await this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'multi-host',
        title: `Run on ${hosts.length} hosts?`,
        detail: `Resolved target "${expression}":\n${hosts.map((host) => `  • ${host}`).join('\n')}`,
        hosts,
      },
      signal,
    );
    this.confirmedTargets.set(key, decision.approved);
    return {
      approved: decision.approved,
      source: decision.source,
      ...(decision.approved ? {} : { reason: 'Target set was denied by the user.' }),
    };
  }

  async approveCommand(
    command: string,
    risk: RiskLevel,
    hosts: string[],
    signal?: AbortSignal,
    /** Why the command needs approval, shown to the operator. */
    reason?: string,
    /** Capabilities derived by the caller; defaults to the risk mapping. */
    capabilities?: Capability[],
  ): Promise<CommandApprovalResult> {
    const key = normalizeCommandKey(command);
    if (this.deniedCommands.has(key)) {
      return {
        approved: false,
        source: 'policy',
        reason: 'This command was denied earlier in this session and will not be run again.',
        rule: 'deny.remembered',
      };
    }
    const caps = capabilities ?? commandCapabilities();
    // Defense in depth: the mode is a hard ceiling even if a caller attaches
    // an inconsistent capability set.
    if (this.preset.readOnly && risk !== 'read-only') {
      return {
        approved: false,
        source: 'policy',
        reason: 'Plan mode blocks modifying and destructive commands. Switch to build mode to execute.',
        rule: 'plan.mutation',
        capabilities: caps,
      };
    }
    const decision = this.policy.evaluate({
      mode: this.mode,
      tool: 'run_command',
      capabilities: caps,
      hosts,
      risk,
      scope: 'remote',
    });
    const decided = this.fromPolicy(decision, caps);
    if (decided) return decided;
    if (!this.approver) {
      throw new UserError('opsh: approval is required, but no interactive approver is available.');
    }
    const safeCommand = this.redactor.redact(command);
    const sensitiveRead = caps.includes('fs.read.sensitive') && risk === 'read-only';
    const title = sensitiveRead
      ? 'Approve sensitive read?'
      : risk === 'destructive'
        ? 'Approve DESTRUCTIVE command?'
        : risk === 'modifying'
          ? 'Approve modifying command?'
          : 'Approve command?';
    const detail = [
      `Risk: ${risk}`,
      `Capabilities: ${caps.join(', ')}`,
      `Policy: ${decision.rule}`,
      ...(reason ? [`Reason: ${this.redactor.redact(reason)}`] : []),
      `Hosts (${hosts.length}): ${hosts.join(', ')}`,
      '',
      `$ ${safeCommand}`,
    ].join('\n');
    const approval = await this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'command',
        title,
        detail,
        hosts,
        risk,
        command: safeCommand,
        capabilities: caps,
      },
      signal,
    );
    if (!approval.approved) this.deniedCommands.add(key);
    return {
      approved: approval.approved,
      source: approval.approved ? approval.source : 'user',
      ...(approval.approved ? {} : { reason: 'Denied by the user.' }),
      rule: decision.rule,
      capabilities: caps,
    };
  }

  /**
   * Turn a policy outcome into a final result, or undefined when the operator
   * must decide. Keeping this in one place makes the three outcomes auditable.
   */
  private fromPolicy(
    decision: PolicyDecision,
    capabilities: Capability[],
  ): CommandApprovalResult | undefined {
    if (decision.outcome === 'deny') {
      return {
        approved: false,
        source: 'policy',
        reason: decision.reason ?? 'Blocked by the safety policy.',
        rule: decision.rule,
        capabilities,
      };
    }
    if (decision.outcome === 'allow') {
      return {
        approved: true,
        source: 'auto',
        ...(decision.reason ? { reason: decision.reason } : {}),
        rule: decision.rule,
        capabilities,
      };
    }
    return undefined;
  }

  /** Plan mode never executes, so a proposed plan is informational and needs no decision. */
  planRequiresApproval(): boolean {
    return !this.preset.readOnly;
  }

  async approvePlan(plan: string, signal?: AbortSignal): Promise<ApprovalDecision> {
    if (!this.approver) throw new UserError('opsh: plan approval requires an interactive approver.');
    return this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'plan',
        title: 'Approve plan?',
        detail: this.redactor.redact(plan),
        hosts: [],
        command: this.redactor.redact(plan),
      },
      signal,
    );
  }

  /** Whole-runbook preview before the first step runs. */
  async approveRunbook(
    preview: string,
    hosts: string[],
    signal?: AbortSignal,
  ): Promise<ApprovalDecision> {
    if (!this.approver) throw new UserError('opsh: runbook approval requires an interactive approver.');
    return this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'runbook',
        title: 'Run runbook?',
        detail: this.redactor.redact(preview),
        hosts,
        command: this.redactor.redact(preview),
      },
      signal,
    );
  }

  async approveWrite(
    host: string,
    path: string,
    diff: string,
    signal?: AbortSignal,
    sensitivity: PathSensitivity = classifyWritePath(path),
  ): Promise<CommandApprovalResult> {
    const capabilities = writeCapabilities(sensitivity);
    // Defense in depth: plan mode never writes.
    if (this.preset.writeApproval === 'block') {
      return {
        approved: false,
        source: 'policy',
        reason: 'Plan mode blocks file writes. Switch to build mode to write files.',
        rule: 'plan.write',
        capabilities,
      };
    }
    const policy = this.policy.evaluate({
      mode: this.mode,
      tool: 'write_file',
      capabilities,
      hosts: [host],
      path,
      scope: 'remote',
    });
    const decided = this.fromPolicy(policy, capabilities);
    if (decided) return decided;
    if (!this.approver) {
      return {
        approved: false,
        source: 'policy',
        reason: 'File writes require interactive approval and no approver is available.',
        rule: policy.rule,
        capabilities,
      };
    }
    const safeDiff = this.redactor.redact(diff);
    const detail = [
      `Path: ${path}`,
      `Host: ${host}`,
      `Capabilities: ${capabilities.join(', ')}`,
      `Policy: ${policy.rule}`,
      ...(sensitivity === 'critical'
        ? ['This path is system configuration or executable and may not be recoverable from the diff alone.']
        : []),
      '',
      safeDiff,
    ].join('\n');
    const decision = await this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'write-file',
        title: `Write ${path} on ${host}?`,
        detail,
        hosts: [host],
        risk: sensitivity === 'critical' ? 'destructive' : 'modifying',
        diff: safeDiff,
        capabilities,
      },
      signal,
    );
    return {
      approved: decision.approved,
      source: decision.approved ? decision.source : 'user',
      ...(decision.approved ? {} : { reason: 'Write denied by the user.' }),
      rule: policy.rule,
      capabilities,
    };
  }

  /**
   * Local workspace reads are allowed unless the path looks like a secret.
   * The workspace root itself is enforced by the local tool, not here.
   */
  async approveLocalRead(path: string, signal?: AbortSignal): Promise<CommandApprovalResult> {
    const sensitive = classifyReadPath(path) === 'sensitive';
    const capabilities: Capability[] = sensitive
      ? ['read', 'fs.read.sensitive']
      : ['read'];
    const policy = this.policy.evaluate({
      mode: this.mode,
      tool: 'read_file',
      capabilities,
      path,
      scope: 'local',
    });
    const decided = this.fromPolicy(policy, capabilities);
    if (decided) return decided;
    if (!this.approver) {
      return {
        approved: false,
        source: 'policy',
        reason: 'Sensitive local reads require interactive approval and no approver is available.',
        rule: policy.rule,
        capabilities,
      };
    }
    const decision = await this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'local-read',
        title: `Read local file ${path}?`,
        detail: [
          `Path: ${path}`,
          `Capabilities: ${capabilities.join(', ')}`,
          'The file contents are sent to the model and may be retained in task history.',
        ].join('\n'),
        hosts: ['local'],
        risk: 'read-only',
        command: this.redactor.redact(path),
        capabilities,
      },
      signal,
    );
    return {
      approved: decision.approved,
      source: decision.approved ? decision.source : 'user',
      ...(decision.approved ? {} : { reason: 'Local read denied by the user.' }),
      rule: policy.rule,
      capabilities,
    };
  }

  /** A local write always asks in build mode and is blocked in plan mode. */
  async approveLocalWrite(
    path: string,
    diff: string,
    signal?: AbortSignal,
  ): Promise<CommandApprovalResult> {
    const critical = classifyWritePath(path) === 'critical';
    const capabilities: Capability[] = critical
      ? ['write', 'fs.write.critical']
      : ['write'];
    const policy = this.policy.evaluate({
      mode: this.mode,
      tool: 'write_file',
      capabilities,
      path,
      scope: 'local',
    });
    const decided = this.fromPolicy(policy, capabilities);
    if (decided) return decided;
    if (!this.approver) {
      return {
        approved: false,
        source: 'policy',
        reason: 'Local file writes require interactive approval and no approver is available.',
        rule: policy.rule,
        capabilities,
      };
    }
    const safeDiff = this.redactor.redact(diff);
    const decision = await this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'local-write',
        title: `Write local file ${path}?`,
        detail: [
          `Path: ${path}`,
          `Capabilities: ${capabilities.join(', ')}`,
          `Policy: ${policy.rule}`,
          '',
          safeDiff,
        ].join('\n'),
        hosts: ['local'],
        risk: critical ? 'destructive' : 'modifying',
        command: this.redactor.redact(path),
        diff: safeDiff,
        capabilities,
      },
      signal,
    );
    return {
      approved: decision.approved,
      source: decision.approved ? decision.source : 'user',
      ...(decision.approved ? {} : { reason: 'Local write denied by the user.' }),
      rule: policy.rule,
      capabilities,
    };
  }

  /** Deleting a workspace file or directory is always destructive and asks. */
  async approveLocalDelete(
    path: string,
    detail: string,
    signal?: AbortSignal,
  ): Promise<CommandApprovalResult> {
    const capabilities: Capability[] = ['delete'];
    const policy = this.policy.evaluate({
      mode: this.mode,
      tool: 'delete_file',
      capabilities,
      path,
      scope: 'local',
    });
    const decided = this.fromPolicy(policy, capabilities);
    if (decided) return decided;
    if (!this.approver) {
      return {
        approved: false,
        source: 'policy',
        reason: 'Local deletes require interactive approval and no approver is available.',
        rule: policy.rule,
        capabilities,
      };
    }
    const decision = await this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'local-delete',
        title: `Delete ${path}?`,
        detail: [
          `Path: ${path}`,
          `Capabilities: ${capabilities.join(', ')}`,
          `Policy: ${policy.rule}`,
          '',
          this.redactor.redact(detail),
        ].join('\n'),
        hosts: ['local'],
        risk: 'destructive',
        command: this.redactor.redact(path),
        capabilities,
      },
      signal,
    );
    return {
      approved: decision.approved,
      source: decision.approved ? decision.source : 'user',
      ...(decision.approved ? {} : { reason: 'Local delete denied by the user.' }),
      rule: policy.rule,
      capabilities,
    };
  }

  /** Moving a workspace file or directory asks in build mode. */
  async approveLocalMove(
    from: string,
    to: string,
    signal?: AbortSignal,
  ): Promise<CommandApprovalResult> {
    const capabilities: Capability[] = ['write'];
    const policy = this.policy.evaluate({
      mode: this.mode,
      tool: 'move_file',
      capabilities,
      path: from,
      scope: 'local',
    });
    const decided = this.fromPolicy(policy, capabilities);
    if (decided) return decided;
    if (!this.approver) {
      return {
        approved: false,
        source: 'policy',
        reason: 'Local moves require interactive approval and no approver is available.',
        rule: policy.rule,
        capabilities,
      };
    }
    const decision = await this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'local-move',
        title: `Move ${from} to ${to}?`,
        detail: [
          `From: ${from}`,
          `To: ${to}`,
          `Capabilities: ${capabilities.join(', ')}`,
          `Policy: ${policy.rule}`,
        ].join('\n'),
        hosts: ['local'],
        risk: 'modifying',
        command: this.redactor.redact(`${from} -> ${to}`),
        capabilities,
      },
      signal,
    );
    return {
      approved: decision.approved,
      source: decision.approved ? decision.source : 'user',
      ...(decision.approved ? {} : { reason: 'Local move denied by the user.' }),
      rule: policy.rule,
      capabilities,
    };
  }

  /** Creating a workspace directory asks in build mode. */
  async approveLocalMkdir(path: string, signal?: AbortSignal): Promise<CommandApprovalResult> {
    const capabilities: Capability[] = ['write'];
    const policy = this.policy.evaluate({
      mode: this.mode,
      tool: 'mkdir',
      capabilities,
      path,
      scope: 'local',
    });
    const decided = this.fromPolicy(policy, capabilities);
    if (decided) return decided;
    if (!this.approver) {
      return {
        approved: false,
        source: 'policy',
        reason: 'Creating local directories requires interactive approval and no approver is available.',
        rule: policy.rule,
        capabilities,
      };
    }
    const decision = await this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'local-mkdir',
        title: `Create directory ${path}?`,
        detail: [
          `Path: ${path}`,
          `Capabilities: ${capabilities.join(', ')}`,
          `Policy: ${policy.rule}`,
        ].join('\n'),
        hosts: ['local'],
        risk: 'modifying',
        command: this.redactor.redact(path),
        capabilities,
      },
      signal,
    );
    return {
      approved: decision.approved,
      source: decision.approved ? decision.source : 'user',
      ...(decision.approved ? {} : { reason: 'Local mkdir denied by the user.' }),
      rule: policy.rule,
      capabilities,
    };
  }

  /**
   * A local command runs with the operator's own account, not inside the
   * workspace, so it always asks in build mode regardless of its risk label.
   */
  async approveLocalExec(
    command: string,
    cwd: string,
    risk: RiskLevel,
    signal?: AbortSignal,
  ): Promise<CommandApprovalResult> {
    const capabilities: Capability[] = ['exec'];
    const policy = this.policy.evaluate({
      mode: this.mode,
      tool: 'run_command',
      capabilities,
      path: cwd,
      risk,
      scope: 'local',
    });
    const decided = this.fromPolicy(policy, capabilities);
    if (decided) return decided;
    if (!this.approver) {
      return {
        approved: false,
        source: 'policy',
        reason: 'Local commands require interactive approval and no approver is available.',
        rule: policy.rule,
        capabilities,
      };
    }
    const safeCommand = this.redactor.redact(command);
    const decision = await this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'local-exec',
        title: 'Run local command?',
        detail: [
          `Command: ${safeCommand}`,
          `Directory: ${cwd}`,
          `Risk: ${risk}`,
          `Capabilities: ${capabilities.join(', ')}`,
          `Policy: ${policy.rule}`,
          '',
          'This runs with your local user privileges and is not contained by the workspace.',
        ].join('\n'),
        hosts: ['local'],
        risk,
        command: safeCommand,
        capabilities,
      },
      signal,
    );
    return {
      approved: decision.approved,
      source: decision.approved ? decision.source : 'user',
      ...(decision.approved ? {} : { reason: 'Local command denied by the user.' }),
      rule: policy.rule,
      capabilities,
    };
  }

  /** Uploads and downloads are explicit data flows, never auto-approved. */
  async approveTransfer(
    direction: 'upload' | 'download',
    localPath: string,
    remotePath: string,
    hosts: string[],
    size: number,
    hash: string,
    diff?: string,
    signal?: AbortSignal,
    platform: TargetPlatform = 'linux',
  ): Promise<CommandApprovalResult> {
    const capability: Capability =
      direction === 'upload' ? 'local.transfer.up' : 'local.transfer.down';
    const capabilities: Capability[] = [capability];
    if (direction === 'upload' && classifyWritePath(remotePath, platform) === 'critical') {
      capabilities.push('fs.write.critical');
    }
    const policy = this.policy.evaluate({
      mode: this.mode,
      tool: direction === 'upload' ? 'upload_file' : 'download_file',
      capabilities,
      hosts,
      path: remotePath,
      scope: 'transfer',
    });
    const decided = this.fromPolicy(policy, capabilities);
    if (decided) return decided;
    if (!this.approver) {
      return {
        approved: false,
        source: 'policy',
        reason: 'File transfers require interactive approval and no approver is available.',
        rule: policy.rule,
        capabilities,
      };
    }
    const safeDiff = diff ? this.redactor.redact(diff) : undefined;
    const decision = await this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'transfer',
        title: direction === 'upload' ? `Upload ${localPath}?` : `Download ${remotePath}?`,
        detail: [
          direction === 'upload' ? `Local: ${localPath}` : `Local destination: ${localPath}`,
          direction === 'upload' ? `Remote: ${remotePath}` : `Remote source: ${remotePath}`,
          `Hosts (${hosts.length}): ${hosts.join(', ')}`,
          `Size: ${size} bytes`,
          `SHA-256: ${hash}`,
          `Capabilities: ${capabilities.join(', ')}`,
          `Policy: ${policy.rule}`,
          ...(safeDiff ? ['', safeDiff] : []),
        ].join('\n'),
        hosts,
        risk: direction === 'upload' && capabilities.includes('fs.write.critical')
          ? 'destructive'
          : 'modifying',
        command: this.redactor.redact(direction === 'upload' ? remotePath : localPath),
        capabilities,
        ...(safeDiff ? { diff: safeDiff } : {}),
      },
      signal,
    );
    return {
      approved: decision.approved,
      source: decision.approved ? decision.source : 'user',
      ...(decision.approved ? {} : { reason: 'Transfer denied by the user.' }),
      rule: policy.rule,
      capabilities,
    };
  }

  /**
   * A sensitive read (private key, credential, account database, process
   * secret) is still read-only, but it feeds the model and can leave through a
   * later egress step. Plan and build both ask; headless denies unless the
   * operator passed `--allow-sensitive-read`.
   */
  async approveRead(
    hosts: string[],
    path: string,
    signal?: AbortSignal,
    sensitivity: PathSensitivity = classifyReadPath(path),
  ): Promise<CommandApprovalResult> {
    const capabilities = readCapabilities(sensitivity);
    const policy = this.policy.evaluate({
      mode: this.mode,
      tool: 'read_file',
      capabilities,
      hosts,
      path,
      scope: 'remote',
    });
    const decided = this.fromPolicy(policy, capabilities);
    if (decided) return decided;
    if (!this.approver) {
      return {
        approved: false,
        source: 'policy',
        reason: 'Sensitive file reads require interactive approval and no approver is available.',
        rule: policy.rule,
        capabilities,
      };
    }
    const decision = await this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'read-file',
        title: `Read sensitive file ${path}?`,
        detail: [
          `Path: ${path}`,
          `Hosts (${hosts.length}): ${hosts.join(', ')}`,
          `Capabilities: ${capabilities.join(', ')}`,
          `Policy: ${policy.rule}`,
          'The file contents are sent to the model and may be retained in task history.',
        ].join('\n'),
        hosts,
        risk: 'read-only',
        command: this.redactor.redact(path),
        capabilities,
      },
      signal,
    );
    return {
      approved: decision.approved,
      source: decision.approved ? decision.source : 'user',
      ...(decision.approved ? {} : { reason: 'Sensitive read denied by the user.' }),
      rule: policy.rule,
      capabilities,
    };
  }

  async askUser(question: string, hosts: string[], options?: string[], signal?: AbortSignal): Promise<ApprovalDecision> {
    if (!this.approver) {
      return { approved: true, source: 'auto', answer: options?.[0] ?? 'No interactive user is available.' };
    }
    return this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'question',
        title: 'Question from opsh',
        detail: this.redactor.redact(question),
        hosts,
        options,
      },
      signal,
    );
  }
}
