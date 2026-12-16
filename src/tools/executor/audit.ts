import type { RiskLevel, TargetPlatform } from '../../config/types.js';
import type {
  AuditAction,
  AuditDecision,
  AuditEntry,
  Capability,
  OperationScope,
} from '../../core/types.js';
import type { Redactor } from '../../safety/redaction.js';
import type { ToolRuntime } from './runtime.js';
import type { ToolContext } from './types.js';

export interface ToolAuditOptions {
  ts?: string;
  taskId?: string;
  host: string;
  command: string;
  risk: RiskLevel;
  approvalSource?: AuditEntry['approvalSource'];
  exitCode?: number | null;
  durationMs?: number;
  timedOut?: boolean;
  action?: AuditAction;
  scope?: OperationScope;
  decision?: AuditDecision;
  rule?: string;
  policyRule?: string;
  capabilities?: Capability[];
  platform?: TargetPlatform;
  path?: string;
  planHash?: string;
  client?: string;
}

/** Build one redacted tool audit entry from the repeated field set. */
export function toolAuditEntry(
  context: ToolContext,
  redactor: Redactor,
  cwd: string | undefined,
  options: ToolAuditOptions,
): AuditEntry {
  const planHash = options.planHash ?? context.planHash;
  return {
    ts: options.ts ?? new Date().toISOString(),
    taskId: options.taskId ?? context.taskId,
    host: options.host,
    command: redactor.redact(options.command),
    risk: options.risk,
    approvalSource: options.approvalSource ?? 'auto',
    exitCode: options.exitCode ?? null,
    durationMs: options.durationMs ?? 0,
    timedOut: options.timedOut ?? false,
    userPrompt: redactor.redact(context.prompt),
    cwd: cwd ?? process.cwd(),
    ...(options.action ? { action: options.action } : {}),
    ...(options.scope ? { scope: options.scope } : {}),
    ...(options.decision ? { decision: options.decision } : {}),
    ...(options.rule ? { rule: options.rule } : {}),
    ...(options.policyRule ? { policyRule: options.policyRule } : {}),
    ...(options.capabilities ? { capabilities: options.capabilities } : {}),
    ...(options.platform ? { platform: options.platform } : {}),
    ...(options.path !== undefined ? { path: redactor.redact(options.path) } : {}),
    ...(planHash ? { planHash } : {}),
    ...(options.client ? { client: options.client } : {}),
  };
}

/** Write one tool audit record. Every tool handler records through this. */
export function auditTool(
  runtime: ToolRuntime,
  context: ToolContext,
  options: ToolAuditOptions,
): Promise<void> {
  return runtime.writeAudit(
    toolAuditEntry(context, runtime.options.redactor, runtime.options.cwd, options),
  );
}
