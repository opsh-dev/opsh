import type { HostConfig, HostPlatform, TargetShell } from '../../config/types.js';
import { isHostKeyAlias } from '../../config/hostKeyAlias.js';
import {
  normalizeHostTarget,
  parseCommandAllowlist,
  validateHostTarget,
} from '../../core/hostTarget.js';
import { groupOrder, hostGroup, reorderGroup, UNGROUPED } from '../../core/group.js';
import { renameTargetHost } from './targetRename.js';
import type { HostConnections } from '../remote/types.js';
import type { UiErrorDeps, UiNoticeDeps, UiStateDeps } from '../controllerDeps.js';
import type { Tone } from '../format.js';
import { HOST_AUTH_OPTIONS, projectHostError, type HostAuthOption, type HostFormValues } from './hostForm.js';
import type { Interaction } from '../interaction/types.js';

export interface HostControllerDeps extends UiStateDeps, UiNoticeDeps, UiErrorDeps {
  hosts: () => HostConfig[];
  groups: () => string[];
  setGroups: (groups: string[]) => void;
  manager: () => HostConnections;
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

  private announce(text: string, tone: Tone = 'info'): void {
    // Successful lifecycle changes are visible in the sidebar/status line.
    // Keep only warnings and errors, which need an explanation.
    if (tone === 'warn' || tone === 'error') this.deps.notice(text, tone);
  }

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
    const proxyJump = values.proxyJump.trim();
    const proxyCommand = values.proxyCommand.trim();
    const hostKeyAlias = values.hostKeyAlias.trim();
    if (proxyJump && proxyCommand) {
      this.deps.error('Use either a proxy jump or a proxy command, not both.');
      return;
    }
    if (hostKeyAlias && !isHostKeyAlias(hostKeyAlias)) {
      this.deps.error('The host key alias must be a plain name, without spaces or wildcards.');
      return;
    }
    const platform = values.platform as HostPlatform;
    const shell = values.shell.trim() ? (values.shell as TargetShell) : undefined;
    const validationError = validateHostTarget(values.platform, shell);
    if (validationError) {
      this.deps.error(validationError);
      return;
    }
    const commandAllowlist = parseCommandAllowlist(values.allowCommands);
    const hosts = this.deps.hosts();
    if (hosts.some((host) => host.name === values.name && host.name !== originalName)) {
      this.deps.error(`A host named ${values.name} already exists.`);
      return;
    }
    // Also a name whose project host was removed from the list for this session.
    const projectName = [originalName, values.name.trim()].find(
      (name) => name !== undefined && this.deps.projectHostNames().has(name),
    );
    if (projectName !== undefined) {
      this.deps.error(projectHostError(projectName));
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
      ...(proxyJump ? { proxyJump } : {}),
      ...(proxyCommand ? { proxyCommand } : {}),
      ...(hostKeyAlias ? { hostKeyAlias } : {}),
      ...normalizeHostTarget({ platform, shell, commandAllowlist }),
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
      if (originalName !== host.name) {
        const state = this.deps.getState();
        const patch = renameTargetHost(
          state.targetExpression,
          state.targetHosts,
          originalName,
          host.name,
        );
        if (patch) this.deps.update(patch);
      }
    } else {
      hosts.push(host);
      manager.addHost(host);
    }
    void this.deps.persistHosts();
    this.deps.syncHosts();
    this.deps.recomputeTarget();
    this.announce(`${mode === 'edit' ? 'Updated' : 'Added'} host ${host.name}.`, 'success');
  }

  requestDeleteHost(name?: string, hosts = false): void {
    const state = this.deps.getState();
    const hostName = name ?? state.hosts[state.sidebarIndex]?.host.name;
    if (!hostName) return;
    const host = state.hosts.find((view) => view.host.name === hostName)?.host;
    if (!host) return;
    this.deps.enqueueInteraction({
      type: 'confirm',
      title: `Delete host ${host.name}?`,
      detail: `This removes it from ${this.deps.configFile().replace(/config\.yaml$/, 'hosts.yaml')}. Open sessions are disconnected.`,
      action: 'delete-host',
      host: host.name,
      ...(hosts ? { hosts: true } : {}),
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
    this.announce(
      fromProject
        ? `Removed ${name} for this process, but it is defined in project opsh.yaml and will return on restart. Edit that file to remove it permanently.`
        : `Removed host ${name}.`,
      fromProject ? 'warn' : 'success',
    );
  }

  createGroup(raw: string): void {
    const name = raw.trim();
    if (!name) {
      this.deps.error('Group name is required.');
      return;
    }
    if (name === UNGROUPED) {
      this.deps.error(`"${UNGROUPED}" is reserved for hosts without a group.`);
      return;
    }
    const groups = this.deps.groups();
    if (
      groups.includes(name) ||
      this.deps.hosts().some((host) => hostGroup(host) === name)
    ) {
      this.deps.error(`Group "${name}" already exists.`);
      return;
    }
    this.deps.setGroups([...groups, name]);
    void this.deps.persistHosts();
    this.announce(`Created group ${name}.`, 'success');
  }

  renameGroup(oldName: string, raw: string): void {
    const name = raw.trim();
    if (oldName === UNGROUPED) {
      this.deps.error(`"${UNGROUPED}" cannot be renamed.`);
      return;
    }
    if (!name) {
      this.deps.error('Group name is required.');
      return;
    }
    if (name === UNGROUPED) {
      this.deps.error(`"${UNGROUPED}" is reserved for hosts without a group.`);
      return;
    }
    if (name === oldName) return;
    const groups = this.deps.groups();
    if (
      groups.includes(name) ||
      this.deps.hosts().some(
        (host) => hostGroup(host) === name && hostGroup(host) !== oldName,
      )
    ) {
      this.deps.error(`Group "${name}" already exists.`);
      return;
    }
    let changed = 0;
    let fromProject = false;
    for (const host of this.deps.hosts()) {
      if (hostGroup(host) !== oldName) continue;
      host.group = name;
      changed += 1;
      if (this.deps.projectHostNames().has(host.name)) fromProject = true;
    }
    const next = groups.includes(oldName)
      ? groups.map((group) => (group === oldName ? name : group))
      : [...groups, name];
    this.deps.setGroups(next);
    void this.deps.persistHosts();
    this.deps.syncHosts();
    this.deps.recomputeTarget();
    this.announce(
      `Renamed group ${oldName} to ${name} (${changed} host${changed === 1 ? '' : 's'})${fromProject ? '; project hosts are session-only' : ''}.`,
      fromProject ? 'warn' : 'success',
    );
  }

  requestDeleteGroup(name: string, hosts = false): void {
    if (name === UNGROUPED) {
      this.deps.error(`"${UNGROUPED}" is not a stored group.`);
      return;
    }
    this.deps.enqueueInteraction({
      type: 'confirm',
      title: `Delete group ${name}?`,
      detail:
        'Hosts keep their configuration; only the group assignment is cleared. A matching first tag is removed so the group does not reappear.',
      action: 'delete-group',
      group: name,
      ...(hosts ? { hosts: true } : {}),
    });
  }

  deleteGroup(name: string): void {
    let changed = 0;
    let fromProject = false;
    for (const host of this.deps.hosts()) {
      if (hostGroup(host) !== name) continue;
      delete host.group;
      if (host.tags[0] === name) host.tags = host.tags.slice(1);
      changed += 1;
      if (this.deps.projectHostNames().has(host.name)) fromProject = true;
    }
    this.deps.setGroups(this.deps.groups().filter((group) => group !== name));
    void this.deps.persistHosts();
    this.deps.syncHosts();
    this.deps.recomputeTarget();
    this.announce(
      `Deleted group ${name} (${changed} host assignment${changed === 1 ? '' : 's'} cleared)${fromProject ? '; project hosts are session-only' : ''}.`,
      fromProject ? 'warn' : 'success',
    );
  }

  moveHostToGroup(hostName: string, groupName: string | null): void {
    const host = this.deps.hosts().find((entry) => entry.name === hostName);
    if (!host) return;
    const current = hostGroup(host);
    const target = groupName?.trim() || null;
    if ((target ?? UNGROUPED) === current) return;
    if (target) host.group = target;
    else delete host.group;
    // A host whose group comes from its first tag would otherwise stay in that
    // group after the explicit group is cleared.
    if (!target && host.tags[0] === current) host.tags = host.tags.slice(1);
    if (target && target !== UNGROUPED && !this.deps.groups().includes(target)) {
      this.deps.setGroups([...this.deps.groups(), target]);
    }
    void this.deps.persistHosts();
    this.deps.syncHosts();
    this.deps.recomputeTarget();
    const fromProject = this.deps.projectHostNames().has(hostName);
    this.announce(
      `Moved ${hostName} to ${target ?? UNGROUPED}${fromProject ? '; project hosts are session-only' : ''}.`,
      fromProject ? 'warn' : 'success',
    );
  }

  moveGroup(source: string, target: string | null): void {
    if (source === UNGROUPED) {
      this.deps.error(`"${UNGROUPED}" cannot be reordered.`);
      return;
    }
    const current = groupOrder(this.deps.hosts(), this.deps.groups()).filter(
      (group) => group !== UNGROUPED,
    );
    if (!current.includes(source)) return;
    const targetName = target?.trim() || null;
    const next = reorderGroup(current, source, targetName);
    if (next.join('\u0000') === current.join('\u0000')) return;
    const fromIndex = current.indexOf(source);
    const targetIndex = targetName ? current.indexOf(targetName) : -1;
    const placement =
      targetName && targetIndex >= 0
        ? targetIndex > fromIndex
          ? `after ${targetName}`
          : `before ${targetName}`
        : 'to the end';
    this.deps.setGroups(next);
    void this.deps.persistHosts();
    this.announce(`Moved group ${source} ${placement}.`, 'success');
  }

  shiftGroup(source: string, delta: -1 | 1): void {
    const order = groupOrder(this.deps.hosts(), this.deps.groups()).filter(
      (group) => group !== UNGROUPED,
    );
    const index = order.indexOf(source);
    if (index < 0) return;
    const neighbor = order[index + delta];
    if (neighbor) this.moveGroup(source, neighbor);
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
      this.announce(`Connecting ${name}…`);
      try {
        await manager.connect(name);
        if (manager.status(name) === 'connected') this.announce(`${name} connected.`, 'success');
        // Connection failures are reported once by the manager's status event.
      } catch (error) {
        if (!manager.error(name)) this.deps.error(`${name}: ${(error as Error).message}`);
      }
    }
  }

  async disconnectCommand(arg: string): Promise<void> {
    const hosts = this.deps.hosts();
    const names = arg === 'all' || !arg ? hosts.map((host) => host.name) : arg.split(/[\s,]+/).filter(Boolean);
    for (const name of names) await this.deps.manager().disconnect(name);
    this.announce(`Disconnected ${names.join(', ')}`, 'success');
  }

  async reconnectCommand(arg: string): Promise<void> {
    if (!arg) {
      this.deps.error('Use /hosts to reconnect a host.');
      return;
    }
    const manager = this.deps.manager();
    try {
      await manager.reconnect(arg);
      if (manager.status(arg) === 'connected') this.announce(`Reconnected ${arg}.`, 'success');
    } catch (error) {
      if (!manager.error(arg)) this.deps.error(`${arg}: ${(error as Error).message}`);
    }
  }

  async connectSelected(): Promise<void> {
    const name = this.deps.selectedHostName();
    if (!name) return;
    const manager = this.deps.manager();
    this.announce(`Connecting ${name}…`);
    try {
      await manager.connect(name);
      if (manager.status(name) === 'connected') this.announce(`${name} connected.`, 'success');
      // Connection failures are reported once by the manager's status event.
    } catch (error) {
      if (!manager.error(name)) this.deps.error(`${name}: ${(error as Error).message}`);
    }
  }

  async disconnectSelected(): Promise<void> {
    const name = this.deps.selectedHostName();
    if (!name) return;
    await this.deps.manager().disconnect(name);
    this.announce(`Disconnected ${name}.`, 'success');
  }

  async reconnectSelected(): Promise<void> {
    const name = this.deps.selectedHostName();
    if (!name) return;
    const manager = this.deps.manager();
    try {
      await manager.reconnect(name);
      if (manager.status(name) === 'connected') this.announce(`Reconnected ${name}.`, 'success');
    } catch (error) {
      if (!manager.error(name)) this.deps.error(`${name}: ${(error as Error).message}`);
    }
  }
}
