import type { HostConfig } from '../../config/types.js';
import type { ApprovalDecision, ApprovalRequest, ConnectionStatus, HostView } from '../../core/types.js';
import type { DaemonClient } from '../../client/client.js';
import { RunStream } from '../../client/runStream.js';
import type { HostStatus, Interaction, InteractionReply, RunInfo, RunRequest } from '../../protocol/types.js';
import type { Tone } from '../format.js';
import type { HostInventory } from './hostInventory.js';
import type { HostConnections, RemoteRunHandlers, RemoteRuns } from './types.js';

export interface DaemonControllerDeps {
  /** Operator directory this TUI was started in. */
  cwd: string;
  /** Local inventory: host metadata stays in this process and in hosts.yaml. */
  local: HostInventory;
  requestApproval: (request: ApprovalRequest, signal: AbortSignal, sessionId?: string) => Promise<ApprovalDecision>;
  requestSecret: (title: string, label: string, host: string, signal: AbortSignal) => Promise<string>;
  notice: (text: string, tone?: Tone) => void;
  /** A host's status changed in the daemon. */
  onHostView: (view: HostView) => void;
  /** The connection has been down long enough to show (`true`), or is back (`false`). */
  onReconnecting: (reconnecting: boolean) => void;
  /** The connection dropped unexpectedly; the app falls back to in-process runs. */
  onDisconnect: () => void;
}

/** Shorter drops are not shown, so a brief reconnect does not flicker. */
const RECONNECT_NOTICE_MS = 1_000;

/**
 * The TUI's side of the daemon: it starts and attaches to runs, answers their
 * approvals and secrets through the normal dialogs, and mirrors the daemon's
 * host status so the sidebar shows the connections tasks use.
 */
export class DaemonController implements HostConnections, RemoteRuns {
  private readonly statuses = new Map<string, HostStatus>();
  private readonly activeRuns = new Map<string, RunInfo>();
  private readonly interactions = new Map<string, AbortController>();
  private closing = false;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private reconnecting = false;

  constructor(
    private readonly client: DaemonClient,
    private readonly deps: DaemonControllerDeps,
  ) {
    client.onHosts((cwd, hosts) => {
      if (cwd === deps.cwd) this.applyStatuses(hosts);
    });
    client.onInteraction((interaction) => void this.answer(interaction));
    client.onInteractionResolved((id) => this.interactions.get(id)?.abort());
    client.onNotice((text, tone) => deps.notice(text, tone));
    client.onRunStatus((run) => this.trackRun(run));
    client.onConnection((connected) => this.connectionChanged(connected));
    client.onClose(() => {
      clearTimeout(this.reconnectTimer);
      for (const controller of this.interactions.values()) controller.abort();
      if (!this.closing) deps.onDisconnect();
    });
  }

  private connectionChanged(connected: boolean): void {
    clearTimeout(this.reconnectTimer);
    if (this.closing) return;
    if (!connected) {
      this.reconnectTimer = setTimeout(() => {
        this.reconnecting = true;
        this.deps.onReconnecting(true);
      }, RECONNECT_NOTICE_MS);
      this.reconnectTimer.unref?.();
    } else if (this.reconnecting) {
      this.reconnecting = false;
      this.deps.onReconnecting(false);
    }
  }

  get connected(): boolean {
    return !this.client.closed && !this.closing;
  }

  get pid(): number {
    return this.client.registration.pid;
  }

  /** Watch this directory's hosts and learn which sessions have runs in flight. */
  async initialize(): Promise<void> {
    const [hosts, runs] = await Promise.all([
      this.client.request('hosts.watch', { cwd: this.deps.cwd }),
      this.client.request('run.list', { active: true }),
    ]);
    this.applyStatuses(hosts);
    for (const run of runs) this.trackRun(run);
  }

  /** The run in flight for a session, if the daemon has one. */
  activeRunFor(sessionId: string): RunInfo | undefined {
    return this.activeRuns.get(sessionId);
  }

  /** Ask the daemon to reload configuration after hosts.yaml changed. */
  async refreshContext(): Promise<void> {
    if (!this.connected) return;
    await this.client.request('context.refresh', { cwd: this.deps.cwd }).catch(() => {});
  }

  /** Detach: runs keep going in the daemon. */
  close(): void {
    this.closing = true;
    clearTimeout(this.reconnectTimer);
    for (const controller of this.interactions.values()) controller.abort();
    this.client.close();
  }

  // RemoteRuns

  async start(request: RunRequest, handlers: RemoteRunHandlers, signal: AbortSignal): Promise<RunInfo | undefined> {
    const run = await this.client.request('run.start', request);
    this.trackRun(run);
    return this.follow(run, handlers, signal);
  }

  attach(run: RunInfo, handlers: RemoteRunHandlers, signal: AbortSignal): Promise<RunInfo | undefined> {
    return this.follow(run, handlers, signal);
  }

  private follow(run: RunInfo, handlers: RemoteRunHandlers, signal: AbortSignal): Promise<RunInfo | undefined> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result: RunInfo | undefined): void => {
        if (settled) return;
        settled = true;
        stopClose();
        signal.removeEventListener('abort', onAbort);
        if (result) this.trackRun(result);
        resolve(result);
      };
      const stream = new RunStream(this.client, run.id, {
        event: (envelope) => handlers.event(envelope.event, envelope.context),
        end: (info, context) => {
          handlers.end(info, context);
          finish(info);
        },
        interaction: (interaction) => void this.answer(interaction),
        resolved: (id) => this.interactions.get(id)?.abort(),
      });
      const onAbort = (): void => {
        // Quitting the TUI closes the connection first, so only an operator
        // stop reaches the daemon as a cancel.
        if (this.connected) void this.client.request('run.cancel', { runId: run.id }).catch(() => {});
      };
      signal.addEventListener('abort', onAbort, { once: true });
      const stopClose = this.client.onClose(() => {
        stream.dispose();
        finish(undefined);
      });
      stream
        .attach()
        .then((result) => {
          if (result.truncated) {
            this.deps.notice('Earlier host output of this task was dropped from the daemon replay buffer.', 'warn');
          }
        })
        .catch((error: unknown) => {
          stream.dispose();
          this.deps.notice(`Could not attach to the running task: ${(error as Error).message}`, 'warn');
          finish(undefined);
        });
    });
  }

  private trackRun(run: RunInfo): void {
    if (!run.sessionId) return;
    if (run.status === 'running') this.activeRuns.set(run.sessionId, run);
    else if (this.activeRuns.get(run.sessionId)?.id === run.id) this.activeRuns.delete(run.sessionId);
  }

  /** Show an interaction in the normal dialog and send the operator's answer. */
  private async answer(interaction: Interaction): Promise<void> {
    if (this.interactions.has(interaction.id)) return;
    const controller = new AbortController();
    this.interactions.set(interaction.id, controller);
    try {
      let reply: InteractionReply;
      if (interaction.kind === 'approval') {
        const decision = await this.deps.requestApproval(interaction.request, controller.signal, interaction.sessionId);
        if (controller.signal.aborted) return;
        reply = {
          kind: 'approval',
          decision: {
            approved: decision.approved,
            ...(decision.forTask ? { forTask: true } : {}),
            ...(decision.editedText !== undefined ? { editedText: decision.editedText } : {}),
            ...(decision.answer !== undefined ? { answer: decision.answer } : {}),
          },
        };
      } else {
        try {
          const secret = await this.deps.requestSecret(
            interaction.title,
            interaction.label,
            interaction.host,
            controller.signal,
          );
          reply = { kind: 'secret', secret };
        } catch {
          reply = { kind: 'cancel' };
        }
        if (controller.signal.aborted) return;
      }
      if (!this.connected) return;
      await this.client.request('interaction.reply', { interactionId: interaction.id, reply });
    } catch (error) {
      if (this.connected) this.deps.notice(`Could not send the answer to the daemon: ${(error as Error).message}`, 'warn');
    } finally {
      this.interactions.delete(interaction.id);
    }
  }

  // HostConnections: metadata is local, connection state is the daemon's.

  getHost(name: string): HostConfig | undefined {
    return this.deps.local.getHost(name);
  }

  addHost(host: HostConfig): void {
    this.deps.local.addHost(host);
  }

  replaceHost(originalName: string, host: HostConfig): void {
    this.deps.local.replaceHost(originalName, host);
  }

  removeHost(name: string): void {
    this.deps.local.removeHost(name);
    this.statuses.delete(name);
  }

  status(name: string): ConnectionStatus {
    return this.statuses.get(name)?.status ?? 'disconnected';
  }

  error(name: string): string | undefined {
    return this.statuses.get(name)?.error;
  }

  list(): HostView[] {
    return this.deps.local.list().map((view) => this.overlay(view));
  }

  connect(name: string): Promise<void> {
    return this.hostAction('hosts.connect', name);
  }

  disconnect(name: string): Promise<void> {
    return this.hostAction('hosts.disconnect', name);
  }

  reconnect(name: string): Promise<void> {
    return this.hostAction('hosts.reconnect', name);
  }

  private async hostAction(
    method: 'hosts.connect' | 'hosts.disconnect' | 'hosts.reconnect',
    name: string,
  ): Promise<void> {
    const status = await this.client.request(method, { cwd: this.deps.cwd, host: name });
    this.applyStatuses([status]);
  }

  private overlay(view: HostView): HostView {
    const remote = this.statuses.get(view.host.name);
    const { error: _error, lastConnectedAt: _last, ...base } = view;
    if (!remote) return { ...base, status: 'disconnected', attempt: 0 };
    return {
      ...base,
      status: remote.status,
      attempt: remote.attempt,
      ...(remote.error ? { error: remote.error } : {}),
      ...(remote.lastConnectedAt ? { lastConnectedAt: remote.lastConnectedAt } : {}),
    };
  }

  private applyStatuses(hosts: HostStatus[]): void {
    for (const status of hosts) {
      const previous = this.statuses.get(status.name);
      this.statuses.set(status.name, status);
      if (
        previous?.status === status.status &&
        previous.error === status.error &&
        previous.attempt === status.attempt
      ) {
        continue;
      }
      const view = this.deps.local.list().find((item) => item.host.name === status.name);
      if (view) this.deps.onHostView(this.overlay(view));
    }
  }
}
