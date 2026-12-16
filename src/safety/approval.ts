import type { ApprovalConfig, ApprovalMode, RiskLevel } from '../config/types.js';
import { UserError } from '../util/errors.js';
import type { HookRegistry } from '../core/hooks.js';
import type { ApprovalDecision, ApprovalRequest, Approver, Capability, OperationScope } from '../core/types.js';
import { Redactor } from './redaction.js';
import { APPROVAL_MODES, type ApprovalModePreset } from './modes.js';
import { commandCapabilities, readCapabilities, writeCapabilities } from './capabilities.js';
import { normalizeCommandKey } from './commandKey.js';
import { classifyReadPath, classifyWritePath, type PathSensitivity } from './paths.js';
import type { TargetPlatform } from '../config/types.js';
import { PolicyEngine } from './policy.js';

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

/** One gated action, described for the policy, the operator, and the audit log. */
interface GatedAction {
  kind: ApprovalRequest['kind'];
  tool: string;
  scope: OperationScope;
  capabilities: Capability[];
  risk: RiskLevel;
  /** A local command proven to read only ordinary workspace files. */
  contained?: boolean;
  /** Hosts shown to the operator; a local action omits them. */
  hosts?: string[];
  title: string;
  /** Dialog body. `line` holds the rendered capability and policy lines. */
  detail: (line: { capabilities: string; policy: string; grant: string[] }) => string[];
  /** Already redacted. */
  command?: string;
  /** Already redacted. */
  diff?: string;
  /** Reason reported when the operator refuses. */
  denied: string;
  /** Changes the operator may allow for the rest of `taskId`. */
  grant?: { taskId: string; changes: readonly string[]; offer: boolean };
  /** Subject of the refusal without an approver; when absent the call throws. */
  unattended?: string;
}

/** Central policy gate. Every command and file write must pass through this class. */
export class ApprovalManager {
  private readonly redactor: Redactor;
  private readonly policy: PolicyEngine;
  private readonly approver?: Approver;
  private mode: ApprovalMode;
  private preset: ApprovalModePreset;
  private readonly deniedCommands = new Set<string>();
  /** Per task: `change` + host pairs the operator allowed. Never persisted. */
  private readonly taskGrants = new Map<string, Set<string>>();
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

  setMode(mode: ApprovalMode): void {
    this.mode = mode;
    this.preset = APPROVAL_MODES[mode];
  }

  getMode(): ApprovalMode {
    return this.mode;
  }

  resetTask(taskId: string): void {
    this.taskGrants.delete(taskId);
    for (const key of this.confirmedTargets.keys()) {
      if (key.startsWith(`${taskId}:`)) this.confirmedTargets.delete(key);
    }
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

  /**
   * The single decision path for every gated action: the capability policy
   * decides, the mode is a hard ceiling on top of it, and only then does the
   * operator get asked. Each public method below only describes its action.
   */
  private async authorize(action: GatedAction, signal?: AbortSignal): Promise<CommandApprovalResult> {
    const { capabilities, risk } = action;
    const policy = this.policy.evaluate({
      mode: this.mode,
      tool: action.tool,
      capabilities,
      risk,
      scope: action.scope,
      ...(action.contained ? { contained: true } : {}),
    });
    const decided = { rule: policy.rule, capabilities };
    if (policy.outcome === 'deny') {
      return {
        approved: false,
        source: 'policy',
        reason: policy.reason ?? 'Blocked by the safety policy.',
        ...decided,
      };
    }
    // Defense in depth: plan mode stays read-only even if a caller attaches an
    // inconsistent capability set.
    if (this.preset.readOnly && risk !== 'read-only') {
      return {
        approved: false,
        source: 'policy',
        reason: 'Plan mode blocks modifying and destructive commands. Switch to build mode to execute.',
        rule: 'plan.mutation',
        capabilities,
      };
    }
    if (policy.outcome === 'allow') {
      return {
        approved: true,
        source: 'auto',
        ...(policy.reason ? { reason: policy.reason } : {}),
        ...decided,
      };
    }
    const grant = this.grantFor(action);
    if (grant && grant.keys.every((key) => this.taskGrants.get(grant.taskId)?.has(key))) {
      return { approved: true, source: 'auto', reason: 'Allowed by the user for this task.', ...decided, rule: 'grant.task' };
    }
    if (!this.approver) {
      if (!action.unattended) {
        throw new UserError('opsh: approval is required, but no interactive approver is available.');
      }
      return {
        approved: false,
        source: 'policy',
        reason: `${action.unattended} require interactive approval and no approver is available.`,
        ...decided,
      };
    }
    const offered = grant?.offer ? grant : undefined;
    const decision = await this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: action.kind,
        title: action.title,
        detail: action
          .detail({
            capabilities: `Capabilities: ${capabilities.join(', ')}`,
            policy: `Policy: ${policy.rule}`,
            grant: offered
              ? ['', 'Allowing for this task stops asking, on these hosts, to:', ...offered.changes.map((change) => `  • ${change}`)]
              : [],
          })
          .join('\n'),
        hosts: action.hosts ?? ['local'],
        risk,
        ...(action.command !== undefined ? { command: action.command } : {}),
        ...(action.diff ? { diff: action.diff } : {}),
        capabilities,
        ...(offered ? { taskGrant: offered.changes } : {}),
      },
      signal,
    );
    if (decision.approved && decision.forTask === true && offered) {
      const granted = this.taskGrants.get(offered.taskId) ?? new Set<string>();
      for (const key of offered.keys) granted.add(key);
      this.taskGrants.set(offered.taskId, granted);
    }
    return {
      approved: decision.approved,
      source: decision.approved ? decision.source : 'user',
      ...(decision.approved ? {} : { reason: action.denied }),
      ...decided,
    };
  }

  /**
   * The grant an action qualifies for. Only an ordinary change does: any
   * capability beyond execution and sudo, or a destructive risk, always asks.
   */
  private grantFor(
    action: GatedAction,
  ): { taskId: string; changes: string[]; keys: string[]; offer: boolean } | undefined {
    const { grant, hosts = [], capabilities, risk } = action;
    if (!grant || grant.changes.length === 0 || hosts.length === 0 || risk !== 'modifying') return undefined;
    if (!capabilities.every((capability) => capability === 'exec' || capability === 'priv.escalate')) return undefined;
    const changes = grant.changes.map((change) => this.redactor.redact(change));
    // A redacted change cannot be shown exactly, so it cannot be allowed ahead of time.
    if (changes.some((change, index) => change !== grant.changes[index])) return undefined;
    return {
      taskId: grant.taskId,
      changes,
      keys: changes.flatMap((change) => hosts.map((host) => JSON.stringify([change, host]))),
      offer: grant.offer,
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
    capabilities: Capability[] = commandCapabilities(),
    /** Changes the operator may allow for the rest of the task. */
    grant?: GatedAction['grant'],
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
    const safeCommand = this.redactor.redact(command);
    const result = await this.authorize(
      {
        kind: 'command',
        tool: 'run_command',
        scope: 'remote',
        capabilities,
        risk,
        hosts,
        title:
          capabilities.includes('fs.read.sensitive') && risk === 'read-only'
            ? 'Approve sensitive read?'
            : risk === 'destructive'
              ? 'Approve DESTRUCTIVE command?'
              : risk === 'modifying'
                ? 'Approve modifying command?'
                : 'Approve command?',
        detail: (line) => [
          `Risk: ${risk}`,
          line.capabilities,
          line.policy,
          ...(reason ? [`Reason: ${this.redactor.redact(reason)}`] : []),
          `Hosts (${hosts.length}): ${hosts.join(', ')}`,
          '',
          `$ ${safeCommand}`,
          ...line.grant,
        ],
        command: safeCommand,
        denied: 'Denied by the user.',
        ...(grant ? { grant } : {}),
      },
      signal,
    );
    if (!result.approved && result.source === 'user') this.deniedCommands.add(key);
    return result;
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

  /**
   * One decision for one change on every host. `changes` lists each distinct
   * diff with the hosts it applies to; all of them are shown.
   */
  async approveWrite(
    changes: readonly { hosts: readonly string[]; diff: string }[],
    path: string,
    signal?: AbortSignal,
    sensitivity: PathSensitivity = classifyWritePath(path),
  ): Promise<CommandApprovalResult> {
    const hosts = changes.flatMap((change) => change.hosts);
    const single = hosts.length === 1;
    const safeDiff = changes
      .map((change) => {
        const diff = this.redactor.redact(change.diff);
        return changes.length === 1 ? diff : `=== ${change.hosts.join(', ')} ===\n${diff}`;
      })
      .join('\n\n');
    return this.authorize(
      {
        kind: 'write-file',
        tool: 'write_file',
        scope: 'remote',
        capabilities: writeCapabilities(sensitivity),
        risk: sensitivity === 'critical' ? 'destructive' : 'modifying',
        hosts,
        title: `Write ${path} on ${single ? hosts[0] : `${hosts.length} hosts`}?`,
        detail: (line) => [
          `Path: ${path}`,
          single ? `Host: ${hosts[0]}` : `Hosts (${hosts.length}): ${hosts.join(', ')}`,
          line.capabilities,
          line.policy,
          ...(sensitivity === 'critical'
            ? ['This path is system configuration or executable and may not be recoverable from the diff alone.']
            : []),
          '',
          safeDiff,
        ],
        // A dialog with a diff shows only the diff, which would hide the host list.
        ...(single ? { diff: safeDiff } : {}),
        denied: 'Write denied by the user.',
        unattended: 'File writes',
      },
      signal,
    );
  }

  /**
   * Local workspace reads are allowed unless the path looks like a secret.
   * The workspace root itself is enforced by the local tool, not here.
   */
  async approveLocalRead(
    path: string,
    signal?: AbortSignal,
    sensitivity: PathSensitivity = classifyReadPath(path),
  ): Promise<CommandApprovalResult> {
    return this.authorize(
      {
        kind: 'local-read',
        tool: 'read_file',
        scope: 'local',
        capabilities: readCapabilities(sensitivity),
        risk: 'read-only',
        title: `Read local file ${path}?`,
        detail: (line) => [
          `Path: ${path}`,
          line.capabilities,
          'The file contents are sent to the model and may be retained in task history.',
        ],
        command: this.redactor.redact(path),
        denied: 'Local read denied by the user.',
        unattended: 'Sensitive local reads',
      },
      signal,
    );
  }

  /** A local write always asks in build mode and is blocked in plan mode. */
  async approveLocalWrite(
    path: string,
    diff: string,
    signal?: AbortSignal,
    sensitivity: PathSensitivity = classifyWritePath(path),
  ): Promise<CommandApprovalResult> {
    const safeDiff = this.redactor.redact(diff);
    return this.authorize(
      {
        kind: 'local-write',
        tool: 'write_file',
        scope: 'local',
        capabilities: writeCapabilities(sensitivity),
        risk: sensitivity === 'critical' ? 'destructive' : 'modifying',
        title: `Write local file ${path}?`,
        detail: (line) => [`Path: ${path}`, line.capabilities, line.policy, '', safeDiff],
        command: this.redactor.redact(path),
        diff: safeDiff,
        denied: 'Local write denied by the user.',
        unattended: 'Local file writes',
      },
      signal,
    );
  }

  /** Deleting a workspace file or directory is always destructive and asks. */
  async approveLocalDelete(
    path: string,
    detail: string,
    signal?: AbortSignal,
  ): Promise<CommandApprovalResult> {
    return this.authorize(
      {
        kind: 'local-delete',
        tool: 'delete_file',
        scope: 'local',
        capabilities: ['delete'],
        risk: 'destructive',
        title: `Delete ${path}?`,
        detail: (line) => [
          `Path: ${path}`,
          line.capabilities,
          line.policy,
          '',
          this.redactor.redact(detail),
        ],
        command: this.redactor.redact(path),
        denied: 'Local delete denied by the user.',
        unattended: 'Local deletes',
      },
      signal,
    );
  }

  /** Moving a workspace file or directory asks in build mode. */
  async approveLocalMove(
    from: string,
    to: string,
    signal?: AbortSignal,
  ): Promise<CommandApprovalResult> {
    return this.authorize(
      {
        kind: 'local-move',
        tool: 'move_file',
        scope: 'local',
        capabilities: ['write'],
        risk: 'modifying',
        title: `Move ${from} to ${to}?`,
        detail: (line) => [`From: ${from}`, `To: ${to}`, line.capabilities, line.policy],
        command: this.redactor.redact(`${from} -> ${to}`),
        denied: 'Local move denied by the user.',
        unattended: 'Local moves',
      },
      signal,
    );
  }

  /** Creating a workspace directory asks in build mode. */
  async approveLocalMkdir(path: string, signal?: AbortSignal): Promise<CommandApprovalResult> {
    return this.authorize(
      {
        kind: 'local-mkdir',
        tool: 'mkdir',
        scope: 'local',
        capabilities: ['write'],
        risk: 'modifying',
        title: `Create directory ${path}?`,
        detail: (line) => [`Path: ${path}`, line.capabilities, line.policy],
        command: this.redactor.redact(path),
        denied: 'Local mkdir denied by the user.',
        unattended: 'New local directories',
      },
      signal,
    );
  }

  /**
   * A local command runs with the operator's own account, not inside the
   * workspace, so it asks in build mode unless it is a proven read for which
   * the containment check found no concern.
   */
  async approveLocalExec(
    command: string,
    cwd: string,
    risk: RiskLevel,
    signal: AbortSignal | undefined,
    /** Why the command must ask; undefined only for a contained read. */
    concern: string | undefined,
  ): Promise<CommandApprovalResult> {
    const safeCommand = this.redactor.redact(command);
    return this.authorize(
      {
        kind: 'local-exec',
        tool: 'run_command',
        scope: 'local',
        capabilities: ['exec'],
        risk,
        contained: risk === 'read-only' && concern === undefined,
        title: 'Run local command?',
        detail: (line) => [
          `Command: ${safeCommand}`,
          `Directory: ${cwd}`,
          `Risk: ${risk}`,
          ...(concern ? [`Reason: ${this.redactor.redact(concern)}`] : []),
          line.capabilities,
          line.policy,
          '',
          'This runs with your local user privileges and is not contained by the workspace.',
        ],
        command: safeCommand,
        denied: 'Local command denied by the user.',
        unattended: 'Local commands',
      },
      signal,
    );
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
    const upload = direction === 'upload';
    const critical = upload && classifyWritePath(remotePath, platform) === 'critical';
    const safeDiff = diff ? this.redactor.redact(diff) : undefined;
    return this.authorize(
      {
        kind: 'transfer',
        tool: upload ? 'upload_file' : 'download_file',
        scope: 'transfer',
        capabilities: [
          upload ? 'local.transfer.up' : 'local.transfer.down',
          ...(critical ? (['fs.write.critical'] as const) : []),
        ],
        risk: critical ? 'destructive' : 'modifying',
        hosts,
        title: upload ? `Upload ${localPath}?` : `Download ${remotePath}?`,
        detail: (line) => [
          upload ? `Local: ${localPath}` : `Local destination: ${localPath}`,
          upload ? `Remote: ${remotePath}` : `Remote source: ${remotePath}`,
          `Hosts (${hosts.length}): ${hosts.join(', ')}`,
          `Size: ${size} bytes`,
          `SHA-256: ${hash}`,
          line.capabilities,
          line.policy,
          ...(safeDiff ? ['', safeDiff] : []),
        ],
        command: this.redactor.redact(upload ? remotePath : localPath),
        diff: safeDiff,
        denied: 'Transfer denied by the user.',
        unattended: 'File transfers',
      },
      signal,
    );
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
    return this.authorize(
      {
        kind: 'read-file',
        tool: 'read_file',
        scope: 'remote',
        capabilities: readCapabilities(sensitivity),
        risk: 'read-only',
        hosts,
        title: `Read sensitive file ${path}?`,
        detail: (line) => [
          `Path: ${path}`,
          `Hosts (${hosts.length}): ${hosts.join(', ')}`,
          line.capabilities,
          line.policy,
          'The file contents are sent to the model and may be retained in task history.',
        ],
        command: this.redactor.redact(path),
        denied: 'Sensitive read denied by the user.',
        unattended: 'Sensitive file reads',
      },
      signal,
    );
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
