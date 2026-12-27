import type { ConversationContextSnapshot, SessionFile, SessionSummary } from '../schema/session.js';
import type { RunbookDocument } from '../agent/runbooks.js';
import type { AgentEvent } from '../agent/types.js';
import type { ApprovalMode, HostPlatform, TargetShell } from '../config/types.js';
import type {
  ApprovalDecision,
  ApprovalRequest,
  ConnectionStatus,
  PromptMention,
} from '../core/types.js';
import type { EffortSetting } from '../llm/effort.js';

/**
 * Wire version. A client and daemon with different versions refuse each other
 * at the health check; bump it whenever a request or event shape changes
 * incompatibly. `daemon.info` and `daemon.stop` are the exception: after an
 * upgrade the new opsh uses them on the old daemon (`client/lifecycle.ts`), so
 * they must stay compatible across versions.
 */
export const PROTOCOL_VERSION = 5;

/**
 * Public local API version. This is separate from the internal client/daemon
 * protocol: additive changes keep v1, while breaking changes require v2.
 */
export const API_VERSION = 1;

/** Largest request body or SSE frame either side accepts. */
export const MAX_BODY_BYTES = 16 * 1024 * 1024;

/** Bytes queued for a client that is not reading before its stream is closed. */
export const MAX_QUEUED_BYTES = 64 * 1024 * 1024;

/** Who is connected. Only clients that own a session file persist it. */
export type ClientKind = 'tui' | 'exec' | 'cli';

/**
 * A client identifies itself on every request. The daemon uses the id to keep
 * one attachment and watcher set per client across separate HTTP requests.
 */
export interface ClientIdentity {
  id: string;
  kind: ClientKind;
  pid: number;
  version: string;
}

/** Contents of the 0600 registration file written by a running daemon. */
export interface DaemonRegistration {
  protocol: number;
  version: string;
  pid: number;
  /** Loopback base URL, for example `http://127.0.0.1:43127`. */
  url: string;
  /** Per-start HTTP Basic password every client must present. */
  password: string;
  startedAt: string;
}

export interface DaemonInfo {
  version: string;
  /** Public local API version. */
  apiVersion: number;
  /** Internal bundled client/daemon wire version. */
  protocol: number;
  pid: number;
  startedAt: string;
  url: string;
  /** Other connected clients, excluding the one asking. */
  clients: number;
  runs: RunInfo[];
}

/** Flag-based consent for runs that must never prompt, as in `opsh exec`. */
export interface HeadlessApprovals {
  kind: 'headless';
  allowModifying: boolean;
  allowDestructive: boolean;
  allowPlan: boolean;
  allowSensitiveRead: boolean;
}

/** Approvals and secrets go to attached clients; unanswered ones are denied after a timeout. */
export interface InteractiveApprovals {
  kind: 'interactive';
}

export type RunApprovals = HeadlessApprovals | InteractiveApprovals;

export interface RunRequestBase {
  /** Durable session the run belongs to. */
  sessionId?: string;
  /**
   * Persist the outcome in the session file while no session-owning client is
   * attached. The TUI sets it; `exec` keeps today's read-only session use.
   */
  persistSession?: boolean;
  /** Operator directory: project config (`opsh.yaml`) and audit `cwd`. */
  cwd: string;
  targetExpression: string;
  targetHosts: string[];
  mode: ApprovalMode;
  /** Configured or catalog model id; omitted uses the saved active model. */
  modelId?: string;
  effort?: EffortSetting;
  /** Window the client learned for a model without a configured one. */
  contextWindow?: number;
  /** Conversation before this run; the daemon restores it first. */
  context?: ConversationContextSnapshot;
  approvals: RunApprovals;
}

export interface PromptRunRequest extends RunRequestBase {
  kind: 'prompt';
  prompt: string;
  /** Root for local-scope tools; absent keeps the task remote-only. */
  workspaceRoot?: string;
  mentions?: PromptMention[];
}

export interface DirectRunRequest extends RunRequestBase {
  kind: 'direct';
  command: string;
  sudo?: boolean;
  /** Seconds. */
  timeout?: number;
}

export interface RunbookRunRequest extends RunRequestBase {
  kind: 'runbook';
  runbook: RunbookDocument;
  variables: Record<string, string>;
  /** Resolved secret variable values, carried separately from ordinary variables. */
  secretVariables?: Record<string, string>;
  /** Ask for a whole-runbook preview before executing any step. */
  confirmRunbook?: boolean;
  /** Hosts in `targetHosts` that an earlier rollout finished; needs a runbook with a rollout. */
  completedHosts?: string[];
}

export type RunRequest = PromptRunRequest | DirectRunRequest | RunbookRunRequest;

export type RunKind = RunRequest['kind'];
export type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled';

export interface RunInfo {
  id: string;
  kind: RunKind;
  /** Redacted prompt, `/run <command>`, or `/runbook <name>`. */
  label: string;
  sessionId?: string;
  cwd: string;
  targetHosts: string[];
  mode: ApprovalMode;
  status: RunStatus;
  startedAt: string;
  endedAt?: string;
  /** Task record id, once the task has started. */
  taskId?: string;
  /** Clients currently attached. */
  attached: number;
  /** Approvals or secrets waiting for an answer. */
  pending: number;
  /** Who started it, for example `tui pid 4242`. */
  startedBy: string;
  error?: string;
}

export interface EventEnvelope {
  runId: string;
  /** Monotonic per run, starting at 1. Attach with `fromSeq` to resume. */
  seq: number;
  event: AgentEvent;
  /** Final conversation snapshot, carried on `task-end`. */
  context?: ConversationContextSnapshot;
}

export interface ApprovalInteraction {
  id: string;
  kind: 'approval';
  runId?: string;
  sessionId?: string;
  request: ApprovalRequest;
}

export interface SecretInteraction {
  id: string;
  kind: 'secret';
  runId?: string;
  sessionId?: string;
  title: string;
  label: string;
  host: string;
}

export type Interaction = ApprovalInteraction | SecretInteraction;

export type InteractionReply =
  | { kind: 'approval'; decision: Pick<ApprovalDecision, 'approved' | 'forTask' | 'editedText' | 'answer'> }
  | { kind: 'secret'; secret: string }
  | { kind: 'cancel' };

export interface HostStatus {
  name: string;
  status: ConnectionStatus;
  attempt: number;
  error?: string;
  lastConnectedAt?: number;
}

/** Credential-free summary of one configured MCP server for local clients. */
export interface McpToolSummary {
  name: string;
  description: string;
  readOnly: boolean;
}

export interface McpServerSummary {
  name: string;
  source: 'user' | 'project';
  transport: 'stdio' | 'http';
  enabled: boolean;
  state: 'disconnected' | 'connecting' | 'connected' | 'error';
  toolCount: number;
  tools: McpToolSummary[];
  description?: string;
  error?: string;
}

export interface McpStatusResult {
  servers: McpServerSummary[];
  problems: Array<{ name: string; source: 'user' | 'project'; error: string }>;
  warnings: string[];
}

/** Public, credential-free host metadata for API clients. */
export interface HostSummary {
  name: string;
  address: string;
  port: number;
  user: string;
  tags: string[];
  group?: string;
  platform?: HostPlatform;
  shell?: TargetShell;
  status: ConnectionStatus;
  attempt: number;
  error?: string;
  lastConnectedAt?: number;
}

export interface TargetResolutionResult {
  expression: string;
  hosts: string[];
  missingTerms: string[];
}

export interface AttachResult {
  run: RunInfo;
  /** Buffered events after `fromSeq`, oldest first. */
  events: EventEnvelope[];
  /** True when older host output was dropped from the replay buffer. */
  truncated: boolean;
  /** Interactions still waiting; the client should show them. */
  interactions: Interaction[];
  /** Final conversation snapshot, when the run has finished. */
  context?: ConversationContextSnapshot;
}

/** Request methods, their parameters, and their results. */
export interface Methods {
  'daemon.info': { params: Record<string, never>; result: DaemonInfo };
  'daemon.stop': { params: { force?: boolean }; result: { stopping: true } };
  'run.start': { params: RunRequest; result: RunInfo };
  'run.cancel': { params: { runId: string }; result: RunInfo };
  'run.list': { params: { sessionId?: string; active?: boolean }; result: RunInfo[] };
  'run.attach': { params: { runId: string; fromSeq?: number }; result: AttachResult };
  'run.detach': { params: { runId: string }; result: Record<string, never> };
  'interaction.reply': {
    params: { interactionId: string; reply: InteractionReply };
    result: { accepted: boolean };
  };
  'hosts.list': { params: { cwd: string }; result: HostSummary[] };
  'target.resolve': {
    params: { cwd: string; expression: string };
    result: TargetResolutionResult;
  };
  'sessions.list': { params: Record<string, never>; result: SessionSummary[] };
  'sessions.get': { params: { sessionId: string }; result: SessionFile };
  'hosts.watch': { params: { cwd: string }; result: HostStatus[] };
  'hosts.unwatch': { params: { cwd: string }; result: Record<string, never> };
  'hosts.connect': { params: { cwd: string; host: string }; result: HostStatus };
  'hosts.disconnect': { params: { cwd: string; host: string }; result: HostStatus };
  'hosts.reconnect': { params: { cwd: string; host: string }; result: HostStatus };
  'context.refresh': { params: { cwd: string }; result: Record<string, never> };
  'mcp.status': {
    params: { cwd: string; reconnect?: boolean };
    result: McpStatusResult;
  };
}

export type Method = keyof Methods;
export type Params<M extends Method> = Methods[M]['params'];
export type Result<M extends Method> = Methods[M]['result'];

/** Stable error codes; `message` is human-readable and already redacted. */
export type ErrorCode =
  | 'bad-request'
  | 'unauthorized'
  | 'protocol-mismatch'
  | 'not-found'
  | 'busy'
  | 'denied'
  | 'internal';

/** A message the daemon pushes to one client, carried as one SSE frame. */
export type ServerMessage =
  | ({ type: 'event' } & EventEnvelope)
  | { type: 'run-end'; run: RunInfo; context?: ConversationContextSnapshot }
  /** Broadcast to every client when any run starts or ends. */
  | { type: 'run-status'; run: RunInfo }
  | { type: 'interaction'; interaction: Interaction }
  | { type: 'interaction-resolved'; interactionId: string; by?: string }
  | { type: 'hosts'; cwd: string; hosts: HostStatus[] }
  | { type: 'notice'; text: string; tone: 'info' | 'warn' | 'error' };
