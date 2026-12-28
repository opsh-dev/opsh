import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { ConversationContextSnapshot } from '../schema/session.js';
import { createEngine } from '../agent/engineFactory.js';
import { HeadlessApprover } from '../agent/headless.js';
import { parseRunbook } from '../agent/runbooks.js';
import { secretRedactionValues, validateSecretVariables } from '../agent/runbookSecrets.js';
import { isSessionId } from '../schema/session.js';
import type { AgentEngine } from '../agent/engine.js';
import type { AgentEvent } from '../agent/types.js';
import { loadState } from '../config/state.js';
import type { ApprovalDecision, ApprovalRequest, Approver, TaskRecord } from '../core/types.js';
import { Workspace } from '../core/workspace.js';
import type { LlmConfig, LlmModelConfig } from '../llm/config.js';
import { createProvider, findAnyModel, pickInitialModel } from '../llm/registry.js';
import type { LLMProvider } from '../llm/types.js';
import type {
  AttachResult,
  EventEnvelope,
  Interaction,
  RunInfo,
  RunRequest,
  RunStatus,
} from '../protocol/types.js';
import { ApprovalManager } from '../safety/approval.js';
import type { Redactor } from '../safety/redaction.js';
import type { ToolExecutor } from '../tools/executor.js';
import type { WorkspaceContext, WorkspaceContexts } from './contexts.js';
import type { Audience, InteractionBroker, InteractionOutcome } from './interactions.js';
import type { SessionWriter } from './sessionWriter.js';
import type { ClientHandle, SseSink } from './types.js';

/** Replay buffer per run. Older host output is dropped first when it fills. */
const MAX_BUFFER_BYTES = 32 * 1024 * 1024;
/** Finished runs kept regardless of age when there are more than this many. */
const MAX_FINISHED_RUNS = 200;
/** Approval state kept per session; least recently used beyond this is dropped. */
const MAX_SESSION_BUNDLES = 256;

export class RunError extends Error {
  constructor(
    readonly code: 'bad-request' | 'not-found' | 'busy' | 'denied',
    message: string,
  ) {
    super(message);
    this.name = 'RunError';
  }
}

export type ProviderFactory = (model: LlmModelConfig, llm: LlmConfig) => LLMProvider;

/** Which run or client an SSH or sudo prompt belongs to. */
export interface PromptScope {
  run?: DaemonRun;
  client?: ClientHandle;
}

/** Propagates across awaits and timers, so prompts raised deep in SSH reach the right clients. */
export const promptScope = new AsyncLocalStorage<PromptScope>();

interface BufferedEvent {
  envelope: EventEnvelope;
  bytes: number;
  hostData: boolean;
}

/** Approval state for one session (or one run), with a swappable target run. */
interface ApprovalBundle {
  approvals: ApprovalManager;
  executor: ToolExecutor;
  route: RoutingApprover;
  generation: number;
}

/** Sends each approval to the run currently using the bundle. */
class RoutingApprover implements Approver {
  run?: DaemonRun;

  constructor(private readonly ask: (run: DaemonRun, request: ApprovalRequest, signal?: AbortSignal) => Promise<ApprovalDecision>) {}

  requestApproval(request: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision> {
    const run = this.run;
    if (!run) return Promise.resolve({ approved: false, source: 'policy' });
    return this.ask(run, request, signal);
  }
}

export class DaemonRun {
  readonly info: RunInfo;
  readonly subscribers = new Map<string, ClientHandle>();
  readonly controller = new AbortController();
  readonly audience: Audience;
  readonly headless: boolean;
  private readonly buffer: BufferedEvent[] = [];
  private bufferBytes = 0;
  private seq = 0;
  /** Lowest sequence number dropped from the buffer, if any was. */
  droppedThrough = 0;
  finalContext?: ConversationContextSnapshot;
  engine?: AgentEngine;
  done: Promise<void> = Promise.resolve();

  constructor(
    readonly request: RunRequest,
    readonly context: WorkspaceContext,
    info: RunInfo,
  ) {
    this.info = info;
    this.headless = request.approvals.kind === 'headless';
    this.audience = { recipients: () => [...this.subscribers.values()].filter((client) => !client.closed) };
  }

  get finished(): boolean {
    return this.info.status !== 'running';
  }

  /** Ask the operator without counting the wait as task time. */
  waitForOperator<T>(ask: () => Promise<T>): Promise<T> {
    return this.engine ? this.engine.waitForOperator(ask) : ask();
  }

  /** A session-owning client (the TUI) is attached and writes the session itself. */
  hasSessionOwner(): boolean {
    return [...this.subscribers.values()].some((client) => client.kind === 'tui' && !client.closed);
  }

  push(event: AgentEvent, context?: ConversationContextSnapshot): void {
    const envelope: EventEnvelope = {
      runId: this.info.id,
      seq: ++this.seq,
      event,
      ...(context ? { context } : {}),
    };
    const bytes = Buffer.byteLength(JSON.stringify({ type: 'event', ...envelope }));
    const hostData = event.type === 'tool-event' && event.event.type === 'host-data';
    if (event.type === 'task-checkpoint') {
      // Each checkpoint supersedes the previous one.
      this.dropBuffered((item) => item.type === 'task-checkpoint');
    }
    if (event.type === 'tool-event' && event.event.type === 'host-progress') {
      // So does each progress report of the same transfer.
      const { callId, host } = event.event;
      this.dropBuffered((item) =>
        item.type === 'tool-event' &&
        item.event.type === 'host-progress' &&
        item.event.callId === callId &&
        item.event.host === host,
      );
    }
    this.buffer.push({ envelope, bytes, hostData });
    this.bufferBytes += bytes;
    this.trim();
    for (const client of this.subscribers.values()) client.send({ type: 'event', ...envelope });
  }

  private dropBuffered(match: (event: AgentEvent) => boolean): void {
    const index = this.buffer.findIndex((item) => match(item.envelope.event));
    if (index < 0) return;
    this.bufferBytes -= this.buffer[index]!.bytes;
    this.buffer.splice(index, 1);
  }

  /** Buffered events after `fromSeq`, and whether some of them were dropped. */
  replay(fromSeq: number): { events: EventEnvelope[]; truncated: boolean } {
    return {
      events: this.buffer.filter((item) => item.envelope.seq > fromSeq).map((item) => item.envelope),
      truncated: this.droppedThrough > fromSeq,
    };
  }

  private trim(): void {
    if (this.bufferBytes <= MAX_BUFFER_BYTES) return;
    // Host output first: results, plans, and text keep the replay coherent.
    for (const pass of [true, false]) {
      for (let index = 0; index < this.buffer.length && this.bufferBytes > MAX_BUFFER_BYTES; ) {
        const item = this.buffer[index]!;
        const keep = item.envelope.event.type === 'task-start' || (pass && !item.hostData);
        if (keep) {
          index++;
          continue;
        }
        this.buffer.splice(index, 1);
        this.bufferBytes -= item.bytes;
        this.droppedThrough = Math.max(this.droppedThrough, item.envelope.seq);
      }
    }
  }
}

export interface RunManagerOptions {
  contexts: WorkspaceContexts;
  broker: InteractionBroker;
  sessions: SessionWriter;
  providerFactory?: ProviderFactory;
  retainMs: () => number;
  log: (line: string) => void;
  /** A run started or finished; the daemon re-evaluates idleness and tells clients. */
  onChange: (run: RunInfo) => void;
}

export class RunManager {
  private readonly runs = new Map<string, DaemonRun>();
  private readonly bundles = new Map<string, ApprovalBundle>();
  private readonly pruneTimer: ReturnType<typeof setInterval>;

  constructor(private readonly options: RunManagerOptions) {
    this.pruneTimer = setInterval(() => this.prune(), 60_000);
    this.pruneTimer.unref?.();
  }

  activeCount(): number {
    let count = 0;
    for (const run of this.runs.values()) if (!run.finished) count++;
    return count;
  }

  get(runId: string): DaemonRun | undefined {
    return this.runs.get(runId);
  }

  list(filter: { sessionId?: string; active?: boolean } = {}): RunInfo[] {
    return [...this.runs.values()]
      .filter((run) => (filter.sessionId ? run.info.sessionId === filter.sessionId : true))
      .filter((run) => (filter.active ? !run.finished : true))
      .map((run) => this.snapshot(run))
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  /** Active runs in `contextKey`, for routing prompts no run owns. */
  activeIn(contextKey: string): DaemonRun[] {
    return [...this.runs.values()].filter((run) => !run.finished && run.context.key === contextKey);
  }

  snapshot(run: DaemonRun): RunInfo {
    return {
      ...run.info,
      targetHosts: [...run.info.targetHosts],
      attached: run.audience.recipients().length,
      pending: this.options.broker.countFor(run.audience),
    };
  }

  /** Validate and start a run. Execution begins after the caller has replied. */
  async start(client: ClientHandle, request: RunRequest): Promise<RunInfo> {
    if (request.sessionId !== undefined && !isSessionId(request.sessionId)) {
      throw new RunError('bad-request', `invalid session id "${request.sessionId}"`);
    }
    if (request.sessionId && this.list({ sessionId: request.sessionId, active: true }).length > 0) {
      throw new RunError('busy', `session ${request.sessionId} already has a running task`);
    }
    const context = await this.options.contexts.get(request.cwd);
    const { services } = context;
    const config = services.config;
    if (config.approval.profile === 'plan' && request.mode !== 'plan') {
      throw new RunError('denied', 'approval.profile is plan; build mode is locked by configuration');
    }
    const known = new Set(services.hostConfigs.map((host) => host.name));
    const unknown = request.targetHosts.filter((name) => !known.has(name));
    if (unknown.length > 0) {
      throw new RunError('bad-request', `unknown host(s) in the target set: ${unknown.join(', ')}`);
    }

    let workspace: Workspace | undefined;
    if (request.kind === 'prompt' && request.workspaceRoot) {
      try {
        workspace = new Workspace(request.workspaceRoot);
      } catch (error) {
        throw new RunError('bad-request', services.redactor.redact((error as Error).message));
      }
    }
    if (request.kind === 'prompt' && request.targetHosts.length === 0 && !workspace) {
      throw new RunError('bad-request', 'target set is empty and no workspace was given');
    }
    if (request.kind !== 'prompt' && request.targetHosts.length === 0) {
      throw new RunError('bad-request', 'target set is empty');
    }
    const runbook =
      request.kind === 'runbook'
        ? (() => {
            try {
              const { id, path, source, name, description, variables, rollout, steps } = request.runbook;
              return parseRunbook(
                { name, ...(description ? { description } : {}), variables, ...(rollout ? { rollout } : {}), steps },
                { id, path, source },
              );
            } catch (error) {
              throw new RunError('bad-request', (error as Error).message);
            }
          })()
        : undefined;
    if (request.kind === 'runbook' && request.completedHosts) {
      const target = new Set(request.targetHosts);
      if (!runbook?.rollout || request.completedHosts.some((name) => !target.has(name))) {
        throw new RunError('bad-request', 'completedHosts needs a runbook rollout and hosts from the target set');
      }
    }
    let secretVariables: Record<string, string> = {};
    if (runbook) {
      try {
        secretVariables = validateSecretVariables(
          runbook,
          request.kind === 'runbook' ? (request.secretVariables ?? {}) : {},
        );
      } catch (error) {
        throw new RunError('bad-request', (error as Error).message);
      }
    }
    const runRedactor =
      Object.keys(secretVariables).length > 0
        ? services.redactor.withSecrets(secretRedactionValues(secretVariables))
        : services.redactor;

    let model: LlmModelConfig | undefined;
    if (request.modelId) {
      model = findAnyModel(config.llm, request.modelId);
      if (!model) throw new RunError('bad-request', `unknown model "${request.modelId}"`);
    } else {
      model = pickInitialModel(config.llm, (await loadState()).activeModel);
    }
    let provider: LLMProvider | undefined;
    try {
      provider = model ? (this.options.providerFactory ?? createProvider)(model, config.llm) : undefined;
    } catch (error) {
      if (request.kind === 'prompt') {
        throw new RunError(
          'bad-request',
          `${services.redactor.redact((error as Error).message)} (the daemon reads API keys from its own environment and auth.json)`,
        );
      }
    }
    if (request.kind === 'prompt' && !provider) {
      throw new RunError('bad-request', 'no AI model is configured; add one with /models');
    }

    const id = `drun_${randomUUID()}`;
    const run = new DaemonRun(request, context, {
      id,
      kind: request.kind,
      label: this.label(request, services.redactor.redact.bind(services.redactor)),
      ...(request.sessionId ? { sessionId: request.sessionId } : {}),
      cwd: context.key,
      targetHosts: [...request.targetHosts],
      mode: request.mode,
      status: 'running',
      startedAt: new Date().toISOString(),
      attached: 0,
      pending: 0,
      startedBy: client.label,
    });
    const bundle = this.bundleFor(run, runRedactor);
    bundle.route.run = run;
    const engine = createEngine({
      config,
      executor: bundle.executor,
      approvals: bundle.approvals,
      redactor: runRedactor,
      targets: services.targets,
      mode: request.mode,
      ...(model ? { model } : {}),
      ...(provider ? { provider } : {}),
      ...(request.effort ? { effort: request.effort } : {}),
      ...(request.contextWindow ? { contextWindow: request.contextWindow } : {}),
      hooks: services.hooks,
      mcp: services.mcp,
    });
    if (request.context) engine.restoreContext(request.context);
    run.engine = engine;

    run.subscribers.set(client.id, client);
    this.runs.set(id, run);
    this.options.contexts.retain(context);
    this.options.log(`run ${id} started by ${client.label}: ${run.info.kind} in ${context.key}`);
    this.options.onChange(this.snapshot(run));

    const onEvent = (event: AgentEvent): void => {
      if (event.type === 'task-start') run.info.taskId = event.task.id;
      const final = event.type === 'task-end' ? engine.contextSnapshot() : undefined;
      if (final) run.finalContext = final;
      run.push(event, final);
      this.persist(run, event);
    };
    const signal = run.controller.signal;
    run.done = new Promise<void>((resolve) => {
      // Start after the run.start response is written, so it precedes every event.
      setImmediate(() => {
        void promptScope
          .run({ run }, async () => {
            if (request.kind === 'prompt') {
              return engine.runTask({
                prompt: request.prompt,
                targetExpression: request.targetExpression,
                targetHosts: request.targetHosts,
                ...(workspace ? { workspace } : {}),
                ...(request.mentions?.length ? { mentions: request.mentions } : {}),
                signal,
                onEvent,
              });
            }
            if (request.kind === 'direct') {
              return engine.runDirectCommand({
                command: request.command,
                prompt: `/run ${request.command}`,
                targetExpression: request.targetExpression,
                targetHosts: request.targetHosts,
                ...(request.sudo ? { sudo: true } : {}),
                ...(request.timeout ? { timeout: request.timeout } : {}),
                signal,
                onEvent,
              });
            }
            return engine.runRunbook({
              runbook: runbook!,
              variables: request.variables,
              secretVariables,
              targetExpression: request.targetExpression,
              targetHosts: request.targetHosts,
              ...(request.confirmRunbook ? { confirmRunbook: true } : {}),
              ...(request.completedHosts ? { completedHosts: request.completedHosts } : {}),
              signal,
              onEvent,
            });
          })
          .then(
            (task: TaskRecord) => this.finish(run, bundle, task.status === 'running' ? 'completed' : task.status),
            (error: unknown) =>
              this.finish(run, bundle, signal.aborted ? 'cancelled' : 'failed', runRedactor.redact((error as Error).message)),
          )
          .finally(resolve);
      });
    });
    return this.snapshot(run);
  }

  cancel(runId: string): RunInfo {
    const run = this.require(runId);
    if (!run.finished) {
      this.options.log(`run ${runId}: cancel requested`);
      run.controller.abort();
    }
    return this.snapshot(run);
  }

  async attach(client: ClientHandle, runId: string, fromSeq = 0): Promise<AttachResult> {
    const run = this.require(runId);
    if (client.kind === 'tui' && run.request.sessionId) {
      // Let the daemon's own session writes land before the TUI takes over.
      await this.options.sessions.flush(run.request.sessionId);
    }
    if (!run.finished) run.subscribers.set(client.id, client);
    const { events, truncated } = run.replay(fromSeq);
    const interactions: Interaction[] = run.finished ? [] : this.options.broker.takeFor(run.audience, client);
    this.options.broker.refresh();
    return {
      run: this.snapshot(run),
      events,
      truncated,
      interactions,
      ...(run.finished && run.finalContext ? { context: run.finalContext } : {}),
    };
  }

  /**
   * Open a run's SSE feed. The stream attaches first, then replays buffered
   * events after `fromSeq` synchronously, so no event can slip between the
   * replay snapshot and the live subscription.
   */
  openStream(client: ClientHandle, runId: string, fromSeq: number, sink: SseSink): () => void {
    const run = this.require(runId);
    run.subscribers.set(client.id, client);
    const detachSink = client.attachSink?.(runId, sink) ?? (() => {});
    sink.write('server.connected', { clientId: client.id });
    const { events, truncated } = run.replay(fromSeq);
    for (const envelope of events) sink.write('event', envelope, envelope.seq);
    if (truncated) {
      sink.write('notice', {
        text: 'Earlier host output of this task was dropped from the daemon replay buffer.',
        tone: 'warn',
      });
    }
    if (!run.finished) {
      for (const interaction of this.options.broker.takeFor(run.audience, client)) {
        sink.write('interaction', interaction);
      }
      // Re-evaluate recipients now that this stream can answer.
      this.options.broker.refresh();
    }
    if (run.finished) {
      sink.write('run-end', {
        run: this.snapshot(run),
        ...(run.finalContext ? { context: run.finalContext } : {}),
      });
      // Let the caller wire the detach before the response ends.
      setImmediate(() => sink.close());
    }
    return () => {
      detachSink();
      run.subscribers.delete(client.id);
      this.options.broker.refresh();
    };
  }

  detach(client: ClientHandle, runId: string): void {
    const run = this.require(runId);
    run.subscribers.delete(client.id);
    this.options.broker.refresh();
  }

  /** A connection closed: it no longer receives or answers anything. */
  clientGone(client: ClientHandle): void {
    for (const run of this.runs.values()) run.subscribers.delete(client.id);
    this.options.broker.refresh();
  }

  /** Cancel every active run and wait up to `timeoutMs` for them to settle. */
  async cancelAll(timeoutMs: number): Promise<void> {
    const active = [...this.runs.values()].filter((run) => !run.finished);
    for (const run of active) run.controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(active.map((run) => run.done)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
  }

  close(): void {
    clearInterval(this.pruneTimer);
  }

  /** Answer one approval for `run`, auditing who decided. */
  private async askApproval(run: DaemonRun, request: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision> {
    const outcome = await run.waitForOperator(() =>
      this.options.broker.request(
        {
          kind: 'approval',
          runId: run.info.id,
          ...(run.info.sessionId ? { sessionId: run.info.sessionId } : {}),
          request,
        },
        run.audience,
        signal,
      ),
    );
    const decision = approvalDecision(outcome, request);
    if (request.kind !== 'question') await this.auditApproval(run, request, outcome, decision);
    return decision;
  }

  private async auditApproval(
    run: DaemonRun,
    request: ApprovalRequest,
    outcome: InteractionOutcome,
    decision: ApprovalDecision,
  ): Promise<void> {
    const { services } = run.context;
    try {
      await services.audit.append({
        ts: new Date().toISOString(),
        taskId: run.info.taskId ?? run.info.id,
        host: request.hosts.length > 0 ? request.hosts.join(',') : 'local',
        command: request.command ?? request.title,
        risk: request.risk ?? 'modifying',
        approvalSource: decision.source,
        exitCode: null,
        durationMs: 0,
        timedOut: outcome.kind === 'timeout',
        userPrompt: run.info.label,
        cwd: run.context.key,
        action: 'approval',
        decision: decision.approved ? 'allow' : 'deny',
        rule:
          outcome.kind === 'reply'
            ? 'daemon.client'
            : outcome.kind === 'timeout'
              ? 'daemon.unattended-timeout'
              : 'daemon.cancelled',
        ...(request.capabilities ? { capabilities: request.capabilities } : {}),
        ...(decision.forTask && request.taskGrant ? { taskGrant: request.taskGrant } : {}),
        ...(outcome.kind === 'reply' ? { client: outcome.by.label } : {}),
      });
    } catch (error) {
      this.options.log(`audit append failed: ${(error as Error).message}`);
    }
  }

  private bundleFor(run: DaemonRun, redactor: Redactor): ApprovalBundle {
    const { request, context } = run;
    const create = (
      approver: Approver,
      route: RoutingApprover,
      runRedactor: Redactor = redactor,
    ): ApprovalBundle => {
      const approvals = new ApprovalManager({
        config: context.services.config.approval,
        redactor: runRedactor,
        approver,
        hooks: context.services.hooks,
      });
      return {
        approvals,
        executor: context.services.createExecutor(approvals, runRedactor),
        route,
        generation: context.generation,
      };
    };
    const route = new RoutingApprover((target, approval, signal) => this.askApproval(target, approval, signal));
    if (request.approvals.kind === 'headless') {
      return create(new HeadlessApprover(request.approvals), route);
    }
    // A secret runbook gets one-off approvals/executor with its run-scoped
    // redactor; never cache that redactor in a session bundle.
    if (redactor !== context.services.redactor) {
      return create(route, route);
    }
    if (!request.sessionId) return create(route, route);
    // One approval manager per session, as a TUI tab has, so remembered
    // denials carry across the session's runs.
    const key = `${context.key}\u0000${request.sessionId}`;
    const existing = this.bundles.get(key);
    if (existing && existing.generation === context.generation) {
      this.bundles.delete(key);
      this.bundles.set(key, existing);
      return existing;
    }
    const bundle = create(route, route);
    this.bundles.set(key, bundle);
    while (this.bundles.size > MAX_SESSION_BUNDLES) {
      const oldest = this.bundles.keys().next().value!;
      this.bundles.delete(oldest);
    }
    return bundle;
  }

  private persist(run: DaemonRun, event: AgentEvent): void {
    const { request } = run;
    if (!request.persistSession || !request.sessionId || run.hasSessionOwner()) return;
    if (event.type === 'task-start' || event.type === 'task-checkpoint') {
      void this.options.sessions.checkpoint(request.sessionId, event.task, run.context.services.redactor);
    } else if (event.type === 'task-end' && run.finalContext) {
      void this.options.sessions.finish(request.sessionId, run.finalContext);
    }
  }

  private finish(run: DaemonRun, bundle: ApprovalBundle, status: RunStatus, error?: string): void {
    if (bundle.route.run === run) bundle.route.run = undefined;
    run.info.status = status;
    run.info.endedAt = new Date().toISOString();
    if (error) run.info.error = error;
    const info = this.snapshot(run);
    for (const client of run.subscribers.values()) {
      client.send({ type: 'run-end', run: info, ...(run.finalContext ? { context: run.finalContext } : {}) });
    }
    this.options.contexts.release(run.context);
    this.options.log(`run ${run.info.id} ${status}${error ? `: ${error}` : ''}`);
    this.options.onChange(info);
  }

  private label(request: RunRequest, redact: (text: string) => string): string {
    const text =
      request.kind === 'prompt'
        ? request.prompt
        : request.kind === 'direct'
          ? `/run ${request.sudo ? '--sudo ' : ''}${request.command}`
          : `/runbook ${request.runbook.name}`;
    const line = redact(text).replace(/\s+/g, ' ').trim();
    return line.length > 200 ? `${line.slice(0, 199)}…` : line;
  }

  private require(runId: string): DaemonRun {
    const run = this.runs.get(runId);
    if (!run) throw new RunError('not-found', `run ${runId} was not found`);
    return run;
  }

  private prune(): void {
    const cutoff = Date.now() - this.options.retainMs();
    const finished = [...this.runs.values()]
      .filter((run) => run.finished)
      .sort((a, b) => (a.info.endedAt ?? '').localeCompare(b.info.endedAt ?? ''));
    for (const [index, run] of finished.entries()) {
      const old = Date.parse(run.info.endedAt ?? run.info.startedAt) < cutoff;
      const excess = finished.length - index > MAX_FINISHED_RUNS;
      if (old || excess) this.runs.delete(run.info.id);
    }
  }
}

function approvalDecision(outcome: InteractionOutcome, request: ApprovalRequest): ApprovalDecision {
  if (outcome.kind === 'timeout') return { approved: false, source: 'policy' };
  if (outcome.kind === 'aborted') return { approved: false, source: 'user' };
  const { reply } = outcome;
  if (reply.kind !== 'approval') return { approved: false, source: 'user' };
  // The source is always the operator; a client cannot claim an automatic or policy decision.
  return {
    approved: reply.decision.approved,
    source: 'user',
    // Only a request that offered a task grant can be answered with one.
    ...(reply.decision.approved && reply.decision.forTask === true && request.taskGrant ? { forTask: true } : {}),
    ...(reply.decision.editedText !== undefined ? { editedText: reply.decision.editedText } : {}),
    ...(reply.decision.answer !== undefined ? { answer: reply.decision.answer } : {}),
  };
}
