import process from 'node:process';
import {
  ensureInitialConfigFiles,
  loadConfig,
  loadHostsFile,
  saveHostsFile,
} from '../../config/loader.js';
import { importSshConfig } from '../../config/sshConfig.js';
import { isHostKeyAlias } from '../../config/hostKeyAlias.js';
import { hostsPath } from '../../util/paths.js';
import { fail } from '../../startup.js';
import type { AuthMethod, HostConfig, HostPlatform, TargetPlatform, TargetShell } from '../../config/types.js';
import {
  isVendorPlatform,
  normalizeHostTarget,
  parseCommandAllowlist,
  validateHostTarget,
} from '../../core/hostTarget.js';
import { defaultShellForHost, profileLabel, resolveTargetProfile } from '../../core/profile.js';
import { ConnectionManager } from '../../ssh/manager.js';
import { AuditLog } from '../../safety/audit.js';
import { Redactor } from '../../safety/redaction.js';
import { loadHostInventory, nonInteractivePrompts } from '../services.js';
import { parseArgs } from '../args.js';

export async function cmdHosts(args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  switch (sub) {
    case 'import':
      return cmdHostsImport(rest);
    case 'add':
      return cmdHostsAdd(rest);
    case 'detect':
      return cmdHostsDetect(rest);
    case 'remove':
    case 'rm':
      return cmdHostsRemove(rest);
    case 'list':
    case undefined:
      return cmdHostsList();
    default:
      fail(`opsh: unknown hosts subcommand "${sub}". See "opsh --help".`);
  }
}

/** Keep the passphrase variable, which SSH config cannot express, while the key is the same. */
function updatedAuth(existing: AuthMethod, imported: AuthMethod): AuthMethod {
  const sameKey = existing.type === 'key' && imported.type === 'key' && existing.keyPath === imported.keyPath;
  return sameKey ? existing : imported;
}

export async function cmdHostsImport(args: string[]): Promise<void> {
  await ensureInitialConfigFiles();
  const update = args.includes('--update');
  const imported = await importSshConfig();
  const file = await loadHostsFile();
  const byName = new Map(file.hosts.map((host) => [host.name, host]));
  let added = 0;
  let updated = 0;
  for (const host of imported.hosts) {
    const existing = byName.get(host.name);
    if (existing && !update) continue;
    if (existing) updated++;
    else added++;
    if (!existing) {
      byName.set(host.name, { ...host, platform: 'auto' });
      continue;
    }
    // SSH config only describes the connection. Tags, group, platform, shell,
    // and everything else set in opsh stay, because targets depend on them.
    const { proxyJump: _jump, proxyCommand: _command, hostKeyAlias: _alias, ...kept } = existing;
    const { address, port, user, proxyJump, proxyCommand, hostKeyAlias } = host;
    byName.set(host.name, {
      ...kept,
      address,
      port,
      user,
      auth: updatedAuth(existing.auth, host.auth),
      ...(proxyJump ? { proxyJump } : {}),
      ...(proxyCommand ? { proxyCommand } : {}),
      ...(hostKeyAlias ? { hostKeyAlias } : {}),
    });
  }
  const hosts = [...byName.values()];
  await saveHostsFile(hosts, file.groups ?? []);
  process.stdout.write(
    `opsh: imported ${imported.hosts.length} concrete host(s) from ~/.ssh/config (${added} added, ${updated} updated, ${hosts.length} total).\n`,
  );
  if (imported.skipped.length) process.stdout.write(`opsh: skipped wildcard entries: ${imported.skipped.join(', ')}\n`);
  for (const warning of imported.warnings) process.stderr.write(`opsh: warning: ${warning}\n`);
  process.stdout.write(`opsh: wrote ${hostsPath()}\n`);
}
export async function cmdHostsAdd(args: string[]): Promise<void> {
  await ensureInitialConfigFiles();
  const { flags } = parseArgs(args);
  const name = flags.get('name');
  const address = flags.get('address');
  const user = flags.get('user');
  if (typeof name !== 'string' || typeof address !== 'string' || typeof user !== 'string') {
    fail('opsh: hosts add requires --name, --address, and --user. See "opsh --help".');
  }
  const portText = flags.get('port');
  const port = typeof portText === 'string' ? Number(portText) : 22;
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`opsh: invalid port "${String(portText)}"`);
  let auth: AuthMethod = { type: 'agent' };
  const key = flags.get('key');
  if (typeof key === 'string') auth = { type: 'key', keyPath: key };
  else if (flags.has('password')) auth = { type: 'password' };
  else if (flags.has('keyboard-interactive')) auth = { type: 'keyboard-interactive' };
  else if (flags.has('agent')) auth = { type: 'agent' };

  const text = (flag: string): string | undefined => {
    const value = flags.get(flag);
    return typeof value === 'string' ? value : undefined;
  };
  const proxyJump = text('proxy-jump');
  const proxyCommand = text('proxy-command');
  const hostKeyAlias = text('host-key-alias');
  if (proxyJump && proxyCommand) fail('opsh: use either --proxy-jump or --proxy-command, not both.');
  if (hostKeyAlias && !isHostKeyAlias(hostKeyAlias)) fail('opsh: --host-key-alias must be a plain name, without spaces or wildcards.');

  const file = await loadHostsFile();
  const index = file.hosts.findIndex((entry) => entry.name === name);
  const existing = index >= 0 ? file.hosts[index] : undefined;

  const platformFlag = flags.get('platform');
  const platformExplicit = typeof platformFlag === 'string';
  const currentPlatform = existing ? (existing.platform ?? 'linux') : 'auto';
  const platformText = platformExplicit ? String(platformFlag) : currentPlatform;
  const platform = platformText as HostPlatform;

  const shellFlag = flags.get('shell');
  const shellExplicit = typeof shellFlag === 'string';
  const platformChanged = platform !== currentPlatform;
  const defaultShell = defaultShellForHost(platform);
  const shellText = shellExplicit
    ? String(shellFlag)
    : platformChanged
      ? (defaultShell ?? '')
      : (existing?.shell ?? defaultShell ?? '');
  const shell = shellText ? (shellText as TargetShell) : undefined;
  const validationError = validateHostTarget(platformText, shell);
  if (validationError) fail(`opsh: ${validationError}`);

  const allowFlag = flags.get('allow-command');
  const allowCommands =
    typeof allowFlag === 'string'
      ? parseCommandAllowlist(allowFlag)
      : (existing?.commandAllowlist ?? []);
  if (typeof allowFlag === 'string' && allowCommands.length > 0 && !isVendorPlatform(platform)) {
    fail('opsh: --allow-command requires an ios, junos, or generic platform.');
  }
  const host: HostConfig = {
    name,
    address,
    port,
    user,
    auth,
    tags: String(flags.get('tags') ?? '')
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
    ...(typeof flags.get('group') === 'string' ? { group: String(flags.get('group')) } : {}),
    ...(proxyJump ? { proxyJump } : {}),
    ...(proxyCommand ? { proxyCommand } : {}),
    ...(hostKeyAlias ? { hostKeyAlias } : {}),
    ...normalizeHostTarget({ platform, shell, commandAllowlist: allowCommands }),
  };
  if (index >= 0) file.hosts[index] = host;
  else file.hosts.push(host);
  await saveHostsFile(file.hosts, file.groups ?? []);
  process.stdout.write(`opsh: ${index >= 0 ? 'updated' : 'added'} host ${name} in ${hostsPath()}\n`);
}

/** Detect a host's platform with fixed, read-only probes; operator-initiated. */
export async function cmdHostsDetect(args: string[]): Promise<void> {
  await ensureInitialConfigFiles();
  const write = args.includes('--write');
  const name = args.find((arg) => !arg.startsWith('-'));
  if (!name) fail('opsh: usage: opsh hosts detect <name> [--write]');
  const loaded = await loadConfig({ initialize: false });
  const { user, hosts } = await loadHostInventory();
  const host = hosts.find((entry) => entry.name === name);
  if (!host) fail(`opsh: no host named "${name}" in ${hostsPath()}`);
  const manager = new ConnectionManager({
    hosts,
    app: loaded.config.app,
    ssh: loaded.config.ssh,
    prompts: nonInteractivePrompts(),
  });
  const started = Date.now();
  let platform: TargetPlatform | undefined;
  try {
    await manager.connect(name);
    platform = await manager.probePlatform(name, 5_000);
  } catch (error) {
    fail(`opsh: could not probe ${name}: ${(error as Error).message}`);
  } finally {
    await manager.shutdown();
  }

  if (!platform) {
    process.stdout.write(
      `opsh: could not detect the platform of ${name}. Set platform and shell in ${hostsPath()} manually.\n`,
    );
  } else {
    const profile = resolveTargetProfile({ platform });
    if (write) {
      const index = user.hosts.findIndex((entry) => entry.name === name);
      if (index < 0) {
        process.stdout.write(
          `opsh: ${name} is defined in the project config, not ${hostsPath()}. Edit that file to set platform: ${platform}.\n`,
        );
      } else {
        user.hosts[index] = { ...user.hosts[index]!, platform };
        await saveHostsFile(user.hosts, user.groups ?? []);
        process.stdout.write(
          `opsh: ${name} is ${profileLabel(profile)}; wrote platform: ${platform} to ${hostsPath()}.\n`,
        );
      }
    } else {
      process.stdout.write(
        `opsh: ${name} looks like ${profileLabel(profile)}. Set in ${hostsPath()}:\n  platform: ${platform}\n  shell: ${profile.shell}\n`,
      );
    }
  }

  try {
    const audit = new AuditLog(
      loaded.config.audit,
      new Redactor(loaded.config.app.redactionPatterns),
    );
    await audit.append({
      ts: new Date().toISOString(),
      taskId: `host-probe-${Date.now()}`,
      host: name,
      command: 'opsh hosts detect (fixed read-only probe)',
      risk: 'read-only',
      approvalSource: 'user',
      exitCode: platform ? 0 : 1,
      durationMs: Date.now() - started,
      timedOut: false,
      userPrompt: 'host platform probe',
      cwd: process.cwd(),
      action: 'target',
      scope: 'remote',
      decision: 'allow',
      rule: 'platform.probe',
      ...(platform ? { platform } : {}),
      capabilities: ['read'],
    });
  } catch {
    // Host detection must not fail because the audit log is unavailable.
  }
}

export async function cmdHostsRemove(args: string[]): Promise<void> {
  await ensureInitialConfigFiles();
  const name = args[0];
  if (!name) fail('opsh: usage: opsh hosts remove <name>');
  const file = await loadHostsFile();
  const next = file.hosts.filter((host) => host.name !== name);
  if (next.length === file.hosts.length) fail(`opsh: no host named "${name}" in ${hostsPath()}`);
  await saveHostsFile(next, file.groups ?? []);
  process.stdout.write(`opsh: removed host ${name}\n`);
}

export async function cmdHostsList(): Promise<void> {
  await ensureInitialConfigFiles();
  const loaded = await loadConfig({ initialize: false });
  const { hosts } = await loadHostInventory();
  if (hosts.length === 0) {
    process.stdout.write(`opsh: no hosts configured in ${hostsPath()}. Run "opsh hosts import".\n`);
    return;
  }
  for (const host of hosts) {
    const auth = host.auth.type;
    const profile = profileLabel(resolveTargetProfile(host));
    process.stdout.write(
      `${host.name.padEnd(18)} ${`${host.user}@${host.address}:${host.port}`.padEnd(36)} ${auth.padEnd(20)} platform=${profile.padEnd(18)} tags=${host.tags.join(',') || '-'} group=${host.group ?? '-'}${
        host.proxyJump ? ` jump=${host.proxyJump}` : ''
      }${host.proxyCommand ? ` proxy=${JSON.stringify(host.proxyCommand)}` : ''}${host.hostKeyAlias ? ` key-alias=${host.hostKeyAlias}` : ''}\n`,
    );
  }
  if (loaded.projectFile) process.stdout.write(`opsh: project overrides active from ${loaded.projectFile}\n`);
}
