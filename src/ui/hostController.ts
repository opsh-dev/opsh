import type { HostConfig } from '../config/types.js';
import { saveHostsFile } from '../config/loader.js';
import { importSshConfig } from '../config/sshConfig.js';
import type { ConnectionManager } from '../ssh/manager.js';
import type { Tone } from './format.js';
import type { UIState } from './state.js';
import { HOST_AUTH_OPTIONS, type HostAuthOption, type HostFormValues, type Interaction } from './types.js';

export interface HostControllerDeps {
  getState: () => UIState;
  update: (patch: Partial<UIState>) => void;
  notice: (text: string, tone?: Tone) => void;
  error: (text: string) => void;
  hosts: () => HostConfig[];
  manager: () => ConnectionManager;
  projectHostNames: () => Set<string>;
  configFile: () => string;
  selectedHostName: () => string | undefined;
  syncHosts: () => void;
  recomputeTarget: () => void;
  persistHosts: () => Promise<void>;
  enqueueInteraction: (interaction: Interaction) => void;
}

/** Add, edit, delete, and (dis)connect hosts. */
export class HostController {
  constructor(private readonly deps: HostControllerDeps) {}

  saveHostForm(mode: 'add' | 'edit', originalName: string | undefined, values: HostFormValues): void {
    const port = Number(values.port || '22');
    if (!values.name.trim() || !values.address.trim() || !values.user.trim()) {
      this.deps.error('Host name, address, and user are required.');
      return;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      this.deps.error('Host port must be an integer between 1 and 65535.');
      return;
    }
    if (!HOST_AUTH_OPTIONS.includes(values.auth as HostAuthOption)) {
      this.deps.error(`Auth must be ${HOST_AUTH_OPTIONS.join(', ')}.`);
      return;
    }
    if (values.auth === 'key' && !values.keyPath.trim()) {
      this.deps.error('Key auth requires a key path.');
      return;
    }
    const hosts = this.deps.hosts();
    if (hosts.some((host) => host.name === values.name && host.name !== originalName)) {
      this.deps.error(`A host named ${values.name} already exists.`);
      return;
    }
    const host: HostConfig = {
      name: values.name.trim(),
      address: values.address.trim(),
      port,
      user: values.user.trim(),
      auth:
        values.auth === 'key'
          ? { type: 'key', keyPath: values.keyPath.trim() }
          : values.auth === 'password'
            ? { type: 'password' }
            : values.auth === 'keyboard-interactive'
              ? { type: 'keyboard-interactive' }
              : { type: 'agent' },
      ...(values.proxyJump.trim() ? { proxyJump: values.proxyJump.trim() } : {}),
      tags: values.tags
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
      ...(values.group.trim() ? { group: values.group.trim() } : {}),
    };
    const manager = this.deps.manager();
    if (mode === 'edit' && originalName) {
      const index = hosts.findIndex((entry) => entry.name === originalName);
      if (index >= 0) hosts[index] = host;
      manager.replaceHost(originalName, host);
    } else {
      hosts.push(host);
      manager.addHost(host);
    }
    if (this.deps.projectHostNames().has(originalName ?? '') || this.deps.projectHostNames().has(host.name)) {
      this.deps.notice(
        `Host ${host.name} also exists in the project opsh.yaml, which has higher precedence. Edit that file for the change to persist.`,
        'warn',
      );
    }
    void this.deps.persistHosts();
    this.deps.syncHosts();
    this.deps.recomputeTarget();
    this.deps.notice(`${mode === 'edit' ? 'Updated' : 'Added'} host ${host.name}.`, 'success');
  }

  requestDeleteHost(): void {
    const state = this.deps.getState();
    const host = state.hosts[state.sidebarIndex]?.host;
    if (!host) return;
    this.deps.enqueueInteraction({
      type: 'confirm',
      title: `Delete host ${host.name}?`,
      detail: `This removes it from ${this.deps.configFile().replace(/config\.yaml$/, 'hosts.yaml')}. Open sessions are disconnected.`,
      action: 'delete-host',
      host: host.name,
    });
  }

  async deleteHost(name: string): Promise<void> {
    const fromProject = this.deps.projectHostNames().has(name);
    const hosts = this.deps.hosts();
    const index = hosts.findIndex((host) => host.name === name);
    if (index >= 0) hosts.splice(index, 1);
    const manager = this.deps.manager();
    await manager.disconnect(name);
    manager.removeHost(name);
    await this.deps.persistHosts();
    this.deps.update({ sidebarIndex: Math.max(0, Math.min(index, hosts.length - 1)) });
    this.deps.syncHosts();
    this.deps.recomputeTarget();
    this.deps.notice(
      fromProject
        ? `Removed ${name} for this process, but it is defined in project opsh.yaml and will return on restart. Edit that file to remove it permanently.`
        : `Removed host ${name}.`,
      fromProject ? 'warn' : 'success',
    );
  }

  async hostImport(): Promise<void> {
    const imported = await importSshConfig();
    if (!imported.hosts.length) {
      this.deps.notice('No concrete hosts found in ~/.ssh/config.', 'warn');
      return;
    }
    const hosts = this.deps.hosts();
    const byName = new Map(hosts.map((host) => [host.name, host]));
    const added: HostConfig[] = [];
    for (const host of imported.hosts) {
      if (!byName.has(host.name)) {
        byName.set(host.name, host);
        added.push(host);
      }
    }
    hosts.splice(0, hosts.length, ...byName.values());
    await saveHostsFile(hosts);
    const manager = this.deps.manager();
    for (const host of added) manager.addHost(host);
    this.deps.syncHosts();
    this.deps.recomputeTarget();
    this.deps.notice(
      `Imported ${imported.hosts.length} host(s) from ~/.ssh/config (${added.length} new, existing names preserved).`,
      'success',
    );
  }

  async connectCommand(arg: string): Promise<void> {
    const hosts = this.deps.hosts();
    const names = arg === 'all' || !arg ? hosts.map((host) => host.name) : arg.split(/[\s,]+/).filter(Boolean);
    const manager = this.deps.manager();
    for (const name of names) {
      if (!manager.getHost(name)) {
        this.deps.error(`Unknown host ${name}`);
        continue;
      }
      this.deps.notice(`Connecting ${name}…`);
      try {
        await manager.connect(name);
        if (manager.status(name) === 'connected') this.deps.notice(`${name} connected.`, 'success');
        else this.deps.error(`${name}: ${manager.error(name) ?? manager.status(name)}`);
      } catch (error) {
        this.deps.error(`${name}: ${(error as Error).message}`);
      }
    }
  }

  async disconnectCommand(arg: string): Promise<void> {
    const hosts = this.deps.hosts();
    const names = arg === 'all' || !arg ? hosts.map((host) => host.name) : arg.split(/[\s,]+/).filter(Boolean);
    for (const name of names) await this.deps.manager().disconnect(name);
    this.deps.notice(`Disconnected ${names.join(', ')}`, 'success');
  }

  async reconnectCommand(arg: string): Promise<void> {
    if (!arg) {
      this.deps.error('Usage: /reconnect <host>');
      return;
    }
    try {
      await this.deps.manager().reconnect(arg);
      this.deps.notice(`Reconnected ${arg}`, 'success');
    } catch (error) {
      this.deps.error(`${arg}: ${(error as Error).message}`);
    }
  }

  async connectSelected(): Promise<void> {
    const name = this.deps.selectedHostName();
    if (!name) return;
    const manager = this.deps.manager();
    this.deps.notice(`Connecting ${name}…`);
    try {
      await manager.connect(name);
      if (manager.status(name) === 'connected') this.deps.notice(`${name} connected.`, 'success');
      else this.deps.error(`${name}: ${manager.error(name) ?? manager.status(name)}`);
    } catch (error) {
      this.deps.error(`${name}: ${(error as Error).message}`);
    }
  }

  async disconnectSelected(): Promise<void> {
    const name = this.deps.selectedHostName();
    if (!name) return;
    await this.deps.manager().disconnect(name);
    this.deps.notice(`Disconnected ${name}.`, 'success');
  }

  async reconnectSelected(): Promise<void> {
    const name = this.deps.selectedHostName();
    if (!name) return;
    try {
      await this.deps.manager().reconnect(name);
      this.deps.notice(`Reconnected ${name}.`, 'success');
    } catch (error) {
      this.deps.error(`${name}: ${(error as Error).message}`);
    }
  }
}
