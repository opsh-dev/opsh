import process from 'node:process';
import {
  ensureInitialConfigFiles,
  loadConfig,
  loadHostsFile,
  loadProjectHosts,
  mergeHosts,
  saveHostsFile,
} from '../../config/loader.js';
import { importSshConfig } from '../../config/sshConfig.js';
import { hostsPath } from '../../util/paths.js';
import { fail } from '../../startup.js';
import type { AuthMethod, HostConfig } from '../../config/types.js';
import { parseFlags } from '../args.js';

export async function cmdHostsImport(args: string[]): Promise<void> {
  await ensureInitialConfigFiles();
  const update = args.includes('--update');
  const imported = await importSshConfig();
  const file = await loadHostsFile();
  const byName = new Map(file.hosts.map((host) => [host.name, host]));
  let added = 0;
  let updated = 0;
  for (const host of imported.hosts) {
    if (byName.has(host.name) && !update) continue;
    if (byName.has(host.name)) updated++;
    else added++;
    byName.set(host.name, host);
  }
  const hosts = [...byName.values()];
  await saveHostsFile(hosts, file.groups ?? []);
  process.stdout.write(
    `opsh: imported ${imported.hosts.length} concrete host(s) from ~/.ssh/config (${added} added, ${updated} updated, ${hosts.length} total).\n`,
  );
  if (imported.skipped.length) process.stdout.write(`opsh: skipped wildcard entries: ${imported.skipped.join(', ')}\n`);
  process.stdout.write(`opsh: wrote ${hostsPath()}\n`);
}
export async function cmdHostsAdd(args: string[]): Promise<void> {
  await ensureInitialConfigFiles();
  const flags = parseFlags(args);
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

  const file = await loadHostsFile();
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
    ...(typeof flags.get('proxy-jump') === 'string' ? { proxyJump: String(flags.get('proxy-jump')) } : {}),
  };
  const index = file.hosts.findIndex((entry) => entry.name === name);
  if (index >= 0) file.hosts[index] = host;
  else file.hosts.push(host);
  await saveHostsFile(file.hosts, file.groups ?? []);
  process.stdout.write(`opsh: ${index >= 0 ? 'updated' : 'added'} host ${name} in ${hostsPath()}\n`);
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
  const user = await loadHostsFile();
  const hosts = mergeHosts(user.hosts, await loadProjectHosts());
  if (hosts.length === 0) {
    process.stdout.write(`opsh: no hosts configured in ${hostsPath()}. Run "opsh hosts import".\n`);
    return;
  }
  for (const host of hosts) {
    const auth = host.auth.type;
    process.stdout.write(
      `${host.name.padEnd(18)} ${`${host.user}@${host.address}:${host.port}`.padEnd(36)} ${auth.padEnd(20)} tags=${host.tags.join(',') || '-'} group=${host.group ?? '-'}${
        host.proxyJump ? ` jump=${host.proxyJump}` : ''
      }\n`,
    );
  }
  if (loaded.projectFile) process.stdout.write(`opsh: project overrides active from ${loaded.projectFile}\n`);
}
