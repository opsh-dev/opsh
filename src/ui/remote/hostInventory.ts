import type { HostConfig } from '../../config/types.js';
import type { HostView } from '../../core/types.js';

/** Host metadata in display order; the server owns every connection. */
export interface HostInventory {
  getHost(name: string): HostConfig | undefined;
  addHost(host: HostConfig): void;
  replaceHost(originalName: string, host: HostConfig): void;
  removeHost(name: string): void;
  /** Every host, disconnected; the server's status is laid over it. */
  list(): HostView[];
}

/**
 * The TUI's copy of the inventory. Edits keep a host's position, as the
 * sidebar and every host action must agree on one order. It never connects.
 */
export class LocalHostInventory implements HostInventory {
  private hosts = new Map<string, HostConfig>();

  constructor(
    hosts: HostConfig[],
    private readonly onChange: () => void,
  ) {
    for (const host of hosts) this.hosts.set(host.name, host);
  }

  getHost(name: string): HostConfig | undefined {
    return this.hosts.get(name);
  }

  addHost(host: HostConfig): void {
    this.hosts.set(host.name, host);
    this.onChange();
  }

  replaceHost(originalName: string, host: HostConfig): void {
    if (!this.hosts.has(originalName)) {
      this.addHost(host);
      return;
    }
    this.hosts = new Map(
      [...this.hosts].map(([name, value]) => (name === originalName ? [host.name, host] : [name, value])),
    );
    this.onChange();
  }

  removeHost(name: string): void {
    this.hosts.delete(name);
    this.onChange();
  }

  list(): HostView[] {
    return [...this.hosts.values()].map((host) => ({ host, status: 'disconnected', attempt: 0 }));
  }
}
