import type { RiskLevel } from '../config/types.js';
import type { ApprovalDecision, ApprovalRequest, AuditEntry, TaskRecord } from './types.js';

/** Internal observer events. Hooks observe only; they never alter decisions. */
export interface HookEvents {
  'approval.requested': { request: ApprovalRequest };
  'approval.decided': { request: ApprovalRequest; decision: ApprovalDecision };
  'task.started': { task: TaskRecord };
  'task.ended': { task: TaskRecord };
  'audit.appended': { entry: AuditEntry };
  'tool.started': {
    tool: string;
    summary: string;
    hosts: string[];
    risk?: RiskLevel;
    detail?: string;
  };
  'tool.finished': {
    tool: string;
    ok: boolean;
    summary: string;
    hosts?: string[];
    blocked?: boolean;
  };
  'tool.blocked': { tool: string; reason: string; hosts: string[] };
}

type Listener<T> = (event: T) => void;

/**
 * Small in-process hook registry. Listeners are isolated: a listener failure
 * is ignored so observers can never block approvals, tools, or task runs.
 */
export class HookRegistry {
  private readonly listeners = new Map<keyof HookEvents, Set<Listener<unknown>>>();

  on<K extends keyof HookEvents>(
    event: K,
    listener: Listener<HookEvents[K]>,
  ): () => void {
    const typed = listener as Listener<unknown>;
    const set = this.listeners.get(event) ?? new Set<Listener<unknown>>();
    set.add(typed);
    this.listeners.set(event, set);
    return () => {
      set.delete(typed);
      if (set.size === 0) this.listeners.delete(event);
    };
  }

  emit<K extends keyof HookEvents>(event: K, payload: HookEvents[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        (listener as Listener<HookEvents[K]>)(payload);
      } catch {
        // Observers are best-effort and must not affect execution.
      }
    }
  }

  listenerCount(event?: keyof HookEvents): number {
    if (event) return this.listeners.get(event)?.size ?? 0;
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }

  clear(): void {
    this.listeners.clear();
  }
}
