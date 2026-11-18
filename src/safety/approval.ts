import type { ApprovalConfig, ApprovalMode, RiskLevel } from '../config/types.js';
import { UserError } from '../util/misc.js';
import type { ApprovalDecision, ApprovalRequest, Approver } from '../core/types.js';
import { Redactor } from './redaction.js';
import { APPROVAL_MODES, type ApprovalModePreset } from './modes.js';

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
}

export interface CommandApprovalResult {
  approved: boolean;
  source: 'auto' | 'user' | 'policy';
  reason?: string;
}

/** Central policy gate. Every command and file write must pass through this class. */
export class ApprovalManager {
  private readonly redactor: Redactor;
  private approver?: Approver;
  private mode: ApprovalMode;
  private preset: ApprovalModePreset;
  private readonly deniedCommands = new Set<string>();
  private readonly confirmedTargets = new Map<string, boolean>();
  private requestCounter = 0;

  constructor(options: ApprovalManagerOptions) {
    this.mode = options.config.profile;
    this.preset = APPROVAL_MODES[this.mode];
    this.redactor = options.redactor;
    this.approver = options.approver;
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
    return this.deniedCommands.has(command.trim());
  }

  denyCommand(command: string): void {
    this.deniedCommands.add(command.trim());
  }

  clearDenied(): void {
    this.deniedCommands.clear();
  }

  needsApproval(risk: RiskLevel, known = true): boolean {
    if (this.preset.ask === 'none') return false;
    if (this.preset.ask === 'modifications') return risk !== 'read-only';
    // Trusted: destructive commands and anything the classifier did not
    // recognize still require an explicit decision.
    return risk === 'destructive' || !known;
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
    const decision = await this.approver.requestApproval(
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
    known = true,
    signal?: AbortSignal,
  ): Promise<CommandApprovalResult> {
    if (this.isCommandDenied(command)) {
      return {
        approved: false,
        source: 'policy',
        reason: 'This command was denied earlier in this session and will not be run again.',
      };
    }
    if (this.preset.readOnly && risk !== 'read-only') {
      return {
        approved: false,
        source: 'policy',
        reason:
          'Approval policy "read-only" blocks modifying and destructive commands. Switch to another policy to execute.',
      };
    }
    if (!this.needsApproval(risk, known)) return { approved: true, source: 'auto' };
    if (!this.approver) {
      throw new UserError('opsh: approval is required, but no interactive approver is available.');
    }
    const safeCommand = this.redactor.redact(command);
    const decision = await this.approver.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'command',
        title:
          risk === 'destructive'
            ? 'Approve DESTRUCTIVE command?'
            : risk === 'modifying'
              ? 'Approve modifying command?'
              : 'Approve command?',
        detail: `Risk: ${risk}\nHosts (${hosts.length}): ${hosts.join(', ')}\n\n$ ${safeCommand}`,
        hosts,
        risk,
        command: safeCommand,
      },
      signal,
    );
    if (!decision.approved) this.deniedCommands.add(command.trim());
    return {
      approved: decision.approved,
      source: decision.approved ? decision.source : 'user',
      ...(decision.approved ? {} : { reason: 'Denied by the user.' }),
    };
  }

  async approvePlan(plan: string, signal?: AbortSignal): Promise<ApprovalDecision> {
    if (this.preset.ask === 'none') {
      return { approved: true, source: 'auto' };
    }
    if (!this.approver) throw new UserError('opsh: plan approval requires an interactive approver.');
    return this.approver.requestApproval(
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

  async approveWrite(
    host: string,
    path: string,
    diff: string,
    signal?: AbortSignal,
  ): Promise<CommandApprovalResult> {
    if (this.preset.writeApproval === 'block') {
      return {
        approved: false,
        source: 'policy',
        reason:
          'Approval policy "read-only" blocks file writes. Switch to another policy to execute.',
      };
    }
    if (this.preset.writeApproval === 'auto') {
      return { approved: true, source: 'auto' };
    }
    if (!this.approver) {
      return {
        approved: false,
        source: 'policy',
        reason: 'File writes require interactive approval and no approver is available.',
      };
    }
    const decision = await this.approver.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'write-file',
        title: `Write ${path} on ${host}?`,
        detail: this.redactor.redact(diff),
        hosts: [host],
        diff: this.redactor.redact(diff),
      },
      signal,
    );
    return {
      approved: decision.approved,
      source: decision.approved ? decision.source : 'user',
      ...(decision.approved ? {} : { reason: 'Write denied by the user.' }),
    };
  }

  async askUser(question: string, hosts: string[], options?: string[], signal?: AbortSignal): Promise<ApprovalDecision> {
    if (this.preset.ask === 'none') {
      return { approved: true, source: 'auto', answer: options?.[0] ?? 'No interactive user is available.' };
    }
    if (!this.approver) {
      return { approved: true, source: 'auto', answer: options?.[0] ?? 'No interactive user is available.' };
    }
    return this.approver.requestApproval(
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
