import type { ApprovalConfig, ApprovalMode, RiskLevel } from '../config/types.js';
import { UserError } from '../util/errors.js';
import { formatBytes } from '../util/progress.js';
import type { HookRegistry } from '../core/hooks.js';
import type { ApprovalDecision, ApprovalRequest, Approver, Capability, OperationScope } from '../core/types.js';
import { Redactor } from './redaction.js';
import { APPROVAL_MODES, type ApprovalModePreset } from './modes.js';
import { commandCapabilities, readCapabilities, writeCapabilities } from './capabilities.js';
import { normalizeCommandKey } from './commandKey.js';
import { classifyReadPath, classifyWritePath, type PathSensitivity } from './paths.js';
import type { TargetPlatform } from '../config/types.js';
import { PolicyEngine } from './policy.js';

/** Counts first, then every file with the replaced ones on top, so nothing in a directory is copied unseen. */
function transferTreeDetail(
  tree: {
    directories: number;
    skipped: number;
    files: readonly { path: string; size: number; replaces: readonly string[] }[];
  },
  source: string,
  destinations: number,
): { summary: string[]; files: string[] } {
  const replaced = tree.files.filter((file) => file.replaces.length > 0);
  const sensitive = tree.files.filter(
    (file) => classifyReadPath(`${source}/${file.path}`) === 'sensitive',
  );
  return {
    summary: [
      `Files: ${tree.files.length} in ${tree.directories + 1} directories`,
      `Replaces: ${replaced.length} existing files${replaced.length > 0 ? ', kept as .opsh.bak' : ''}`,
      ...(tree.skipped > 0 ? [`Skipped: ${tree.skipped} links, special files, backups, or unusual names`] : []),
      ...(sensitive.length > 0 ? [`Sensitive files: ${sensitive.map((file) => file.path).join(', ')}`] : []),
    ],
    files: [...replaced, ...tree.files.filter((file) => file.replaces.length === 0)].map(({ path, size, replaces }) => {
      const where = replaces.length === 0 ? 'new' : replaces.length < destinations ? `replace on ${replaces.join(', ')}` : 'replace';
      return `${where}: ${path} (${formatBytes(size)})`;
    }),
  };
}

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

/** One command listed in a plan, assessed by the engine rather than the model. */
export interface PlannedCommand {
  command: string;
  hosts: string[];
  sudo: boolean;
  risk: RiskLevel;
  /** False when no rule recognizes the command. */
  known: boolean;
  description: string;
  capabilities: Capability[];
}

export interface PlanApprovalResult extends ApprovalDecision {
  /** Indexes of the commands this approval lets run without another dialog. */
  authorized: number[];
}

/** Only an ordinary change can be allowed ahead of time: no data exposure, egress, or destructive risk. */
const isOrdinaryChange = (risk: RiskLevel, capabilities: readonly Capability[]): boolean =>
  risk === 'modifying' &&
  capabilities.every((capability) => capability === 'exec' || capability === 'priv.escalate');

/** Characters that can make a command look different from what runs. */
const DECEPTIVE = /[\0-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

const plannedKey = (command: string, sudo: boolean, host: string): string =>
  JSON.stringify([command.trim(), sudo, host]);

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
  /** The task, the changes the operator may allow for the rest of it, and the exact command a plan may list. */
  task?: TaskGrantRequest;
  /** Subject of the refusal without an approver; when absent the call throws. */
  unattended?: string;
}

export interface TaskGrantRequest {
  taskId: string;
  /** Every change the command makes, when all of them are routine. */
  changes: readonly string[];
  /** The dialog may offer to allow the changes for the task. */
  offer: boolean;
  /** The command exactly as it will run. */
  command: string;
}

/** Central policy gate. Every command and file write must pass through this class. */
export class ApprovalManager {
  private readonly redactor: Redactor;
  private readonly policy: PolicyEngine;
  private readonly approver?: Approver;
  private mode: ApprovalMode;
  private preset: ApprovalModePreset;
  private readonly deniedCommands = new Set<string>();
  /** Same denial memory for MCP tools, keyed by server, tool, and arguments. */
  private readonly deniedMcpCalls = new Set<string>();
  /** Per task: `change` + host pairs the operator allowed. Never persisted. */
  private readonly taskGrants = new Map<string, Set<string>>();
  /** Per task: how often each exact command may still run on a host under the approved plan or rolling runbook. */
  private readonly planGrants = new Map<string, { source: 'plan' | 'runbook'; left: Map<string, number> }>();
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
    this.planGrants.delete(taskId);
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
    const planned = this.claimPlanned(action);
    if (planned) {
      return { approved: true, source: 'auto', reason: `Listed in the approved ${planned}.`, ...decided, rule: `${planned}.approved` };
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
   * Use up one entry per host when the approved plan or runbook lists this
   * exact command for all of them. Returns which one allowed it.
   */
  private claimPlanned({ task, hosts = [], capabilities, risk }: GatedAction): 'plan' | 'runbook' | undefined {
    const grant = task && this.planGrants.get(task.taskId);
    if (!grant || hosts.length === 0 || !isOrdinaryChange(risk, capabilities)) return undefined;
    const planned = grant.left;
    const keys = hosts.map((host) => plannedKey(task.command, capabilities.includes('priv.escalate'), host));
    if (!keys.every((key) => (planned.get(key) ?? 0) > 0)) return undefined;
    for (const key of keys) planned.set(key, planned.get(key)! - 1);
    return grant.source;
  }

  /**
   * The grant an action qualifies for. Only an ordinary change does: any
   * capability beyond execution and sudo, or a destructive risk, always asks.
   */
  private grantFor(
    action: GatedAction,
  ): { taskId: string; changes: string[]; keys: string[]; offer: boolean } | undefined {
    const { task: grant, hosts = [], capabilities, risk } = action;
    if (!grant || grant.changes.length === 0 || hosts.length === 0) return undefined;
    if (!isOrdinaryChange(risk, capabilities)) return undefined;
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
    /** The running task; without it nothing can be allowed ahead of time. */
    task?: TaskGrantRequest,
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
        ...(task ? { task } : {}),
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

  /**
   * Approve a plan. `commands` are the exact commands the model says it will
   * run, already assessed. An ordinary change among them then runs once on each
   * of its hosts without another dialog; everything else still asks when it
   * runs. Each new plan replaces the previous one, and an edited plan allows
   * nothing, because the commands may no longer match it.
   */
  async approvePlan(
    plan: string,
    signal?: AbortSignal,
    planned?: { taskId: string; commands: readonly PlannedCommand[] },
  ): Promise<PlanApprovalResult> {
    if (!this.approver) throw new UserError('opsh: plan approval requires an interactive approver.');
    const safePlan = this.redactor.redact(plan);
    const commands = planned?.commands ?? [];
    if (planned) this.planGrants.delete(planned.taskId);
    const { authorized, runs, asks, reads, refused } = this.sortPlanned(commands, (entry, index, note) => {
      const text = this.redactor.redact(entry.command);
      const where = `on ${entry.hosts.join(', ')}${entry.sudo ? ', with sudo' : ''}`;
      return `  ${index + 1}. $ ${text.replaceAll('\n', '\n       ')}\n     ${where}${note ? ` — ${note}` : ''}`;
    });
    // The checked commands come first, so text the model wrote cannot pose as this list.
    const section = (title: string, lines: string[]): string[] => (lines.length > 0 ? [title, ...lines, ''] : []);
    const detail = [
      ...section('Approving runs these once on each host without asking again:', runs),
      ...section('These still ask when they run:', asks),
      ...section('You denied these earlier in this session, so they will not run:', refused),
      ...section('Read-only, no approval needed:', reads),
      ...(authorized.length > 0 ? ['If you edit the plan, every change asks again.', ''] : []),
      ...(commands.length > 0 ? ['Plan:'] : []),
      safePlan,
    ].join('\n');
    const decision = await this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'plan',
        title: 'Approve plan?',
        detail,
        hosts: [],
        command: safePlan,
        ...(authorized.length > 0
          ? {
              taskGrant: this.plannedGrant(commands, authorized),
            }
          : {}),
      },
      signal,
    );
    // `forTask` is the operator's answer to the list above; a headless or older client never sends it.
    if (!planned || !decision.approved || decision.forTask !== true || decision.editedText !== undefined) {
      return { ...decision, authorized: [] };
    }
    this.grantPlanned('plan', planned.taskId, commands, authorized);
    return { ...decision, authorized };
  }

  /** Decide which listed commands an approval covers. Plans and rolling runbooks share these rules. */
  private sortPlanned(
    commands: readonly PlannedCommand[],
    line: (entry: PlannedCommand, index: number, note?: string) => string,
  ): { authorized: number[]; runs: string[]; asks: string[]; reads: string[]; refused: string[] } {
    const sorted = { authorized: [] as number[], runs: [] as string[], asks: [] as string[], reads: [] as string[], refused: [] as string[] };
    commands.forEach((entry, index) => {
      const add = (list: string[], note?: string): void => void list.push(line(entry, index, note));
      const ordinary = isOrdinaryChange(entry.risk, entry.capabilities);
      if (this.deniedCommands.has(normalizeCommandKey(entry.command))) add(sorted.refused);
      else if (entry.risk === 'read-only' && !entry.capabilities.includes('fs.read.sensitive')) add(sorted.reads);
      else if (!ordinary) add(sorted.asks, entry.risk === 'read-only' ? 'reads a sensitive file' : `${entry.risk}: ${entry.description}`);
      else if (this.redactor.redact(entry.command) !== entry.command) add(sorted.asks, 'contains a redacted value');
      else if (DECEPTIVE.test(entry.command)) add(sorted.asks, 'contains invisible characters');
      else {
        sorted.authorized.push(index);
        add(sorted.runs, entry.known ? undefined : 'not recognized by opsh, review it closely');
      }
    });
    return sorted;
  }

  /** What the audit log records as granted. */
  private plannedGrant(commands: readonly PlannedCommand[], authorized: readonly number[]): string[] {
    return authorized.map((index) => {
      const { command, hosts, sudo } = commands[index]!;
      return `${sudo ? 'sudo: ' : ''}${command} (${hosts.join(', ')})`;
    });
  }

  private grantPlanned(
    source: 'plan' | 'runbook',
    taskId: string,
    commands: readonly PlannedCommand[],
    authorized: readonly number[],
  ): void {
    const left = new Map<string, number>();
    for (const index of authorized) {
      const { command, hosts, sudo } = commands[index]!;
      for (const host of hosts) {
        const key = plannedKey(command, sudo, host);
        left.set(key, (left.get(key) ?? 0) + 1);
      }
    }
    this.planGrants.set(taskId, { source, left });
  }

  /**
   * Approve one MCP tool call. Tools the operator explicitly marked read-only
   * use the read capability and pass the normal policy; everything else is a
   * modifying local action that asks in build mode and is blocked in plan mode.
   */
  async approveMcpCall(
    request: { server: string; tool: string; args: Record<string, unknown>; readOnly: boolean; description?: string },
    signal?: AbortSignal,
  ): Promise<CommandApprovalResult> {
    const { server, tool, args, readOnly } = request;
    const host = `mcp:${server}`;
    const risk: RiskLevel = readOnly ? 'read-only' : 'modifying';
    const capabilities: Capability[] = readOnly ? ['read'] : ['exec'];
    const toolKey = `mcp:${server}:${tool}`;
    const key = JSON.stringify([server, tool, args]);
    if (!readOnly && this.deniedMcpCalls.has(key)) {
      return {
        approved: false,
        source: 'policy',
        reason: 'This MCP tool call was denied earlier in this session and will not be sent again.',
        rule: 'deny.remembered',
        capabilities,
      };
    }
    let safeArgs: string;
    try {
      safeArgs = JSON.stringify(args, null, 2) ?? '{}';
    } catch {
      safeArgs = '(arguments could not be serialized)';
    }
    const redactedArgs = this.redactor.redact(safeArgs);
    const boundedArgs = redactedArgs.length > 8_000 ? `${redactedArgs.slice(0, 8_000)}\n…` : redactedArgs;
    const result = await this.authorize(
      {
        kind: 'mcp',
        tool: toolKey,
        scope: 'local',
        capabilities,
        risk,
        hosts: [host],
        title: `Approve MCP tool ${server}/${tool}?`,
        detail: (line) => [
          `Server: ${server}`,
          `Tool: ${tool}`,
          `Risk: ${risk}`,
          line.capabilities,
          line.policy,
          ...(request.description
            ? [`Description: ${this.redactor.redact(request.description)}`]
            : []),
          '',
          'Arguments:',
          boundedArgs,
          ...line.grant,
        ],
        denied: 'MCP tool call denied by the user.',
        unattended: 'MCP tool calls',
      },
      signal,
    );
    if (!readOnly && !result.approved && result.source === 'user') {
      this.deniedMcpCalls.add(key);
    }
    return result;
  }

  /**
   * Whole-runbook preview before the first step runs. A rolling run passes its
   * steps as `planned`: approving then lets every ordinary change among them
   * run once on each host, so the operator is not asked again in every batch.
   */
  async approveRunbook(
    preview: string,
    hosts: string[],
    signal?: AbortSignal,
    planned?: { taskId: string; commands: readonly PlannedCommand[] },
  ): Promise<ApprovalDecision> {
    const commands = planned?.commands ?? [];
    const { authorized, runs, asks, refused } = this.sortPlanned(
      commands,
      (_entry, index, note) => `  Step ${index + 1}${note ? ` — ${note}` : ''}`,
    );
    const section = (title: string, lines: string[]): string[] => (lines.length > 0 ? [title, ...lines, ''] : []);
    const detail = [
      ...section('Approving runs these once on each host without asking again:', runs),
      ...section('These still ask in every batch:', asks),
      ...section('You denied these earlier in this session, so they will not run:', refused),
      preview,
    ].join('\n');
    const decision = await this.askRunbook(
      'Run runbook?',
      detail,
      hosts,
      signal,
      this.plannedGrant(commands, authorized),
    );
    if (planned && decision.approved && decision.forTask === true) {
      this.grantPlanned('runbook', planned.taskId, commands, authorized);
    }
    return decision;
  }

  /** Ask once, after the first batch of a rolling run, before the other hosts are touched. */
  async approveRolloutContinue(report: string, hosts: string[], signal?: AbortSignal): Promise<ApprovalDecision> {
    return this.askRunbook('Continue rollout?', report, hosts, signal);
  }

  private async askRunbook(
    title: string,
    detail: string,
    hosts: string[],
    signal?: AbortSignal,
    taskGrant: string[] = [],
  ): Promise<ApprovalDecision> {
    if (!this.approver) throw new UserError('opsh: runbook approval requires an interactive approver.');
    const safeDetail = this.redactor.redact(detail);
    return this.requestApproval(
      {
        id: `approval-${++this.requestCounter}`,
        kind: 'runbook',
        title,
        detail: safeDetail,
        hosts,
        command: safeDetail,
        ...(taskGrant.length > 0 ? { taskGrant } : {}),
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
    /** The files are read and replaced as root. */
    sudo = false,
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
        capabilities: writeCapabilities(sensitivity, sudo),
        risk: sensitivity === 'critical' ? 'destructive' : 'modifying',
        hosts,
        // Sudo comes before the path, so a long path cannot hide it.
        title: `Write ${sudo ? 'with sudo to ' : ''}${path} on ${single ? hosts[0] : `${hosts.length} hosts`}?`,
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
    transfer: {
      direction: 'upload' | 'download';
      localPath: string;
      remotePath: string;
      hosts: string[];
      size: number;
      /** Unknown for a download, whose content is not read before the approval. */
      hash?: string;
      /** Content of a small text upload. */
      text?: string;
      platform?: TargetPlatform;
      /** The remote file is read or replaced as root. */
      sudo?: boolean;
      /** Set for a directory. Paths are relative to it. */
      tree?: {
        directories: number;
        skipped: number;
        /** `replaces` names the hosts, or the workspace, where a file exists already. */
        files: readonly { path: string; size: number; replaces: readonly string[] }[];
      };
    },
    signal?: AbortSignal,
  ): Promise<CommandApprovalResult> {
    const { direction, localPath, remotePath, hosts, size, hash, text, platform = 'linux', sudo = false, tree } = transfer;
    const upload = direction === 'upload';
    const targets = [remotePath, ...(tree?.files.map((file) => `${remotePath}/${file.path}`) ?? [])];
    const critical = upload && targets.some((path) => classifyWritePath(path, platform) === 'critical');
    const contents = tree && transferTreeDetail(tree, upload ? localPath : remotePath, upload ? hosts.length : 1);
    const safeDiff = text ? this.redactor.redact(text) : undefined;
    const withSudo = sudo ? 'with sudo ' : '';
    return this.authorize(
      {
        kind: 'transfer',
        tool: upload ? 'upload_file' : 'download_file',
        scope: 'transfer',
        capabilities: [
          upload ? 'local.transfer.up' : 'local.transfer.down',
          ...(critical ? (['fs.write.critical'] as const) : []),
          ...(sudo ? (['priv.escalate'] as const) : []),
        ],
        risk: critical ? 'destructive' : 'modifying',
        hosts,
        // Sudo comes before the path, so a long path cannot hide it.
        title: `${upload ? 'Upload' : 'Download'} ${withSudo}${tree ? 'directory ' : ''}${upload ? localPath : remotePath}?`,
        detail: (line) => [
          upload ? `Local: ${localPath}` : `Local destination: ${localPath}`,
          upload ? `Remote: ${remotePath}` : `Remote source: ${remotePath}`,
          `Hosts (${hosts.length}): ${hosts.join(', ')}`,
          `Size: ${size < 1024 ? '' : `${formatBytes(size)}, `}${size} bytes`,
          ...(contents ? contents.summary : [`SHA-256: ${hash ?? 'computed while downloading'}`]),
          ...(upload && !tree && !safeDiff ? ['Content: not shown (empty, binary, or larger than 20 kB)'] : []),
          line.capabilities,
          line.policy,
          ...(contents ? ['', ...contents.files] : []),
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
