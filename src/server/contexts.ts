import fs from 'node:fs/promises';
import path from 'node:path';
import type { ServiceOptions, Services } from '../agent/services.js';
import type { HostStatus } from '../protocol/types.js';
import { AutoApprover } from '../safety/approval.js';
import {
  authPath,
  configPath,
  hostsPath,
  mcpPath,
  projectConfigPath,
  projectMcpPath,
  rulesDir,
  trustedProjectsPath,
} from '../util/paths.js';
import type { ClientHandle } from './types.js';

/** Idle contexts beyond this many are closed, least recently used first. */
const MAX_IDLE_CONTEXTS = 16;

/**
 * Configuration and SSH state for one operator directory. `opsh.yaml` and
 * project hosts depend on the directory, so a daemon serving several
 * directories keeps one context, with its own connection pool, per directory.
 */
export interface WorkspaceContext {
  /** Canonical directory. */
  readonly key: string;
  readonly generation: number;
  readonly services: Services;
  readonly fingerprint: string;
  /** Runs using this context. A retired context closes when this reaches 0. */
  active: number;
  retired: boolean;
  /** Clients watching host status, with the directory each one asked for. */
  readonly watchers: Map<string, { client: ClientHandle; cwd: string }>;
  /** Eager connections are started once, by the first watcher. */
  eagerStarted: boolean;
  lastUsed: number;
}

export interface ContextHooks {
  /** Secret prompts for SSH and sudo in this directory's services. */
  prompts(key: string): Pick<ServiceOptions, 'prompts' | 'promptSecret'>;
  log(line: string): void;
  /** Host inventory or connection status changed. */
  onHosts(context: WorkspaceContext): void;
}

export type ServicesFactory = (options: ServiceOptions) => Promise<Services>;

export function hostStatuses(services: Services): HostStatus[] {
  return services.manager.list().map((view) => ({
    name: view.host.name,
    status: view.status,
    attempt: view.attempt,
    ...(view.error ? { error: services.redactor.redact(view.error) } : {}),
    ...(view.lastConnectedAt ? { lastConnectedAt: view.lastConnectedAt } : {}),
  }));
}

async function statKey(file: string): Promise<string> {
  try {
    const stat = await fs.stat(file);
    return `${file}:${stat.mtimeMs}:${stat.size}`;
  } catch {
    return `${file}:-`;
  }
}

/**
 * Files whose change requires fresh services: user config, hosts, risk
 * rules, stored API keys, and the directory's `opsh.yaml`.
 */
export async function configFingerprint(dir: string): Promise<string> {
  const parts = await Promise.all(
    [
      configPath(),
      hostsPath(),
      authPath(),
      projectConfigPath(dir),
      mcpPath(),
      projectMcpPath(dir),
      trustedProjectsPath(),
    ].map(statKey),
  );
  let rules: string[] = [];
  try {
    rules = (await fs.readdir(rulesDir())).filter((file) => /\.(ya?ml|json)$/i.test(file)).sort();
  } catch {
    // No rules directory: the built-in rules apply.
  }
  parts.push(...(await Promise.all(rules.map((file) => statKey(path.join(rulesDir(), file))))));
  return parts.join('\n');
}

export class WorkspaceContexts {
  private readonly current = new Map<string, WorkspaceContext>();
  private readonly building = new Map<string, Promise<WorkspaceContext>>();
  private readonly retired = new Set<WorkspaceContext>();
  private generation = 0;

  constructor(
    private readonly hooks: ContextHooks,
    private readonly create: ServicesFactory,
  ) {}

  /** Canonical directory for `cwd`; it must exist. */
  async resolveKey(cwd: string): Promise<string> {
    if (!path.isAbsolute(cwd)) throw new Error(`opsh: ${cwd} is not an absolute path`);
    const real = await fs.realpath(cwd);
    if (!(await fs.stat(real)).isDirectory()) throw new Error(`opsh: ${cwd} is not a directory`);
    return real;
  }

  /**
   * The current context for `cwd`, rebuilt when configuration changed. A
   * context with active runs is retired instead of closed: its runs finish on
   * the services they started with, and new work uses the new context.
   */
  async get(cwd: string): Promise<WorkspaceContext> {
    const key = await this.resolveKey(cwd);
    const pending = this.building.get(key);
    if (pending) return pending;
    const existing = this.current.get(key);
    const fingerprint = await configFingerprint(key);
    if (existing && existing.fingerprint === fingerprint) {
      existing.lastUsed = Date.now();
      return existing;
    }
    const build = this.build(key, fingerprint, existing);
    this.building.set(key, build);
    try {
      return await build;
    } finally {
      this.building.delete(key);
    }
  }

  peek(key: string): WorkspaceContext | undefined {
    return this.current.get(key);
  }

  all(): WorkspaceContext[] {
    return [...this.current.values()];
  }

  retain(context: WorkspaceContext): void {
    context.active++;
    context.lastUsed = Date.now();
  }

  release(context: WorkspaceContext): void {
    context.active = Math.max(0, context.active - 1);
    context.lastUsed = Date.now();
    if (context.retired && context.active === 0) {
      this.retired.delete(context);
      void this.dispose(context);
    }
  }

  async shutdownAll(): Promise<void> {
    const contexts = [...this.current.values(), ...this.retired];
    this.current.clear();
    this.retired.clear();
    await Promise.all(contexts.map((context) => this.dispose(context)));
  }

  private async build(
    key: string,
    fingerprint: string,
    previous: WorkspaceContext | undefined,
  ): Promise<WorkspaceContext> {
    const services = await this.create({
      cwd: key,
      // Every run builds its own approval manager; this one is never consulted.
      approver: new AutoApprover(false),
      notice: (text, tone) => this.hooks.log(`${tone ?? 'info'}: ${text}`),
      ...this.hooks.prompts(key),
    });
    const context: WorkspaceContext = {
      key,
      generation: ++this.generation,
      services,
      fingerprint,
      active: 0,
      retired: false,
      watchers: previous ? new Map(previous.watchers) : new Map(),
      eagerStarted: false,
      lastUsed: Date.now(),
    };
    const notify = (): void => {
      if (this.current.get(key) === context) this.hooks.onHosts(context);
    };
    services.manager.on('status', notify);
    services.manager.on('hosts', notify);
    this.current.set(key, context);
    if (previous) {
      previous.retired = true;
      previous.watchers.clear();
      if (previous.active === 0) void this.dispose(previous);
      else this.retired.add(previous);
      this.hooks.log(`context ${key}: configuration changed; generation ${context.generation}`);
      // Watchers moved over; give them the new inventory.
      this.hooks.onHosts(context);
    }
    this.evictIdle();
    return context;
  }

  private evictIdle(): void {
    const idle = [...this.current.values()]
      .filter((context) => context.active === 0 && context.watchers.size === 0)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    while (idle.length > MAX_IDLE_CONTEXTS) {
      const context = idle.shift()!;
      this.current.delete(context.key);
      void this.dispose(context);
    }
  }

  private async dispose(context: WorkspaceContext): Promise<void> {
    const { services } = context;
    try {
      await services.runs.drain();
      await services.journal.flush();
    } catch (error) {
      this.hooks.log(`context ${context.key}: drain failed: ${(error as Error).message}`);
    }
    services.sudo.clear();
    await services.mcp.close().catch(() => {});
    await services.manager.shutdown().catch(() => {});
  }
}
