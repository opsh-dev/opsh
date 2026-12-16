import type { TargetPlatform } from '../config/types.js';
import { classifyWritePath, normalizeRemotePath } from './paths.js';
import { isReadOnlyWords } from './readOnly.js';
import { parseShell, ShellSyntaxError, UNKNOWN, type Word } from './shell.js';

/**
 * What a parsed command line changes. The text patterns in the risk rules match
 * anywhere in the line; this looks at the command that actually runs, so
 * `r\m -rf /` is a removal and `cp /etc/x /tmp/x` is not a write to `/etc`.
 *
 * - `routine`: every command is read-only or a recognized change limited to
 *   named services, packages, containers, or literal paths.
 * - `modifying`: every command is recognized, but its effect is broader.
 * - `destructive`: some command can lose data, stop a service, or cut access.
 *
 * `undefined` means at least one command was not recognized and none is known
 * to be destructive. The caller must then rely on the text patterns and ask.
 */
export type EffectLevel = 'routine' | 'modifying' | 'destructive';

export interface CommandEffect {
  level: EffectLevel;
  ruleId: string;
  description: string;
  reason?: string;
  /**
   * For a routine effect, every change in the line as an action on a named
   * resource, such as `restart or reload service nginx`. The operator reads
   * these when allowing them for a task, and they are compared literally.
   */
  grants?: readonly string[];
}

const MAX_DEPTH = 8;

const destructive = (ruleId: string, description: string, reason: string): CommandEffect => ({
  level: 'destructive',
  ruleId,
  description,
  reason,
});
const routine = (ruleId: string, description: string, grants: string[]): CommandEffect => ({
  level: 'routine',
  ruleId,
  description,
  grants,
});
const modifying = (ruleId: string, description: string): CommandEffect => ({
  level: 'modifying',
  ruleId,
  description,
});

// --- words and paths -------------------------------------------------------

const isOption = (text: string): boolean => text.length > 1 && text.startsWith('-');
const operandsOf = (args: Word[]): Word[] => args.filter((arg) => !isOption(arg.text));
const hasOption = (args: string[], letters: RegExp, long: RegExp): boolean =>
  args.some((arg) => (arg.startsWith('--') ? long.test(arg) : isOption(arg) && letters.test(arg)));
const isRecursive = (args: string[]): boolean => hasOption(args, /[rR]/, /^--recursive$/);

/** An absolute path the command receives exactly as written. */
const isFixedPath = (word: Word): boolean => word.literal && word.text.startsWith('/');

const isTemporary = (word: Word): boolean =>
  isFixedPath(word) && /^\/(?:var\/)?tmp\/./.test(normalizeRemotePath(word.text));

/** `nginx.conf` copied beside itself as `nginx.conf.bak`. */
const isBackupOf = (source: Word, target: Word): boolean =>
  isFixedPath(source) &&
  isFixedPath(target) &&
  target.text.startsWith(source.text) &&
  /^(?:~|\.(?:bak|backup|old|orig|save)(?:[.-]?\d+)?)$/.test(target.text.slice(source.text.length));

/** Directories the whole host depends on. */
const SYSTEM_TREE =
  /^\/(?:[^/]*|(?:etc|boot|usr|bin|sbin|lib(?:32|64)?|dev|proc|sys)\/.*|var\/(?:lib|log|spool|db))$/;
/** Directories one application keeps its code or data in. */
const APPLICATION_TREE = /^\/(?:(?:home|srv|opt|var\/lib)\/[^/]+|var\/www)$/;

/** The absolute directory a word names, including `/var` for the glob `/var/*`. */
function treeOf(word: Word): string | undefined {
  const text = word.literal ? word.text : /^(\/[^*?[{\0]*)\*$/.exec(word.text)?.[1];
  return text?.startsWith('/') ? normalizeRemotePath(text) : undefined;
}

const namesTree = (word: Word, ...trees: RegExp[]): boolean => {
  const path = treeOf(word);
  return path !== undefined && trees.some((tree) => tree.test(path));
};

// --- commands --------------------------------------------------------------

interface Context {
  platform: TargetPlatform;
  depth: number;
  /** Run by `find` or `xargs` on paths that are not visible. */
  bulk: boolean;
}

type Effect = (args: Word[], context: Context) => CommandEffect | undefined;

const COMMANDS = new Map<string, Effect>();
function define(names: string, effect: Effect): void {
  for (const name of names.split(' ')) COMMANDS.set(name, effect);
}

/** A destructive effect when `test` matches the argument text; otherwise unrecognized. */
function destructiveWhen(
  test: (args: string[]) => boolean,
  ruleId: string,
  description: string,
  reason: string,
): Effect {
  return (args) => (test(args.map((arg) => arg.text)) ? destructive(ruleId, description, reason) : undefined);
}

/** Any argument is one of the words. Tool options may take values, so position is not checked. */
const mentions =
  (...words: string[]) =>
  (args: string[]): boolean =>
    args.some((arg) => words.includes(arg));

/** Two adjacent arguments, such as `volume rm`. */
const pair =
  (first: RegExp, second: RegExp) =>
  (args: string[]): boolean =>
    args.some((arg, index) => first.test(arg) && second.test(args[index + 1] ?? ''));

const criticalWrite = (path: string): CommandEffect =>
  destructive(
    'critical-write',
    'Write to a system path',
    `${path} is system configuration, a device, an account database, or an executable.`,
  );

// Files

define('rm', (args, context) => {
  const texts = args.map((arg) => arg.text);
  const paths = operandsOf(args);
  if (isRecursive(texts)) {
    return destructive('rm-recursive', 'Recursive file removal', 'Recursive removal can delete large amounts of data.');
  }
  if (context.bulk) return destructive('bulk-delete', 'Deletes every matched file', 'The files to delete are not listed in the command.');
  if (paths.length > 0 && paths.every(isTemporary) && texts.every((text) => !isOption(text) || /^-[fiv]+$/.test(text))) {
    return routine('temp-remove', 'Remove temporary files', ['remove named files in /tmp and /var/tmp']);
  }
  // Forced and critical removals elsewhere are covered by the text patterns.
  return undefined;
});
define('unlink', (_args, context) =>
  context.bulk
    ? destructive('bulk-delete', 'Deletes every matched file', 'The files to delete are not listed in the command.')
    : undefined,
);
define('truncate shred', () =>
  destructive('file-erase', 'Erases file contents', 'The previous contents cannot be recovered.'),
);

const changesTree: Effect = (args) =>
  isRecursive(args.map((arg) => arg.text)) && operandsOf(args).some((arg) => namesTree(arg, SYSTEM_TREE))
    ? destructive(
        'tree-permissions',
        'Recursive permission or ownership change on a system tree',
        'This can make the host unbootable or inaccessible and is hard to undo.',
      )
    : undefined;
define('chmod chown chgrp setfacl', changesTree);

define('mv', (args) =>
  operandsOf(args).slice(0, -1).some((arg) => namesTree(arg, SYSTEM_TREE, APPLICATION_TREE))
    ? destructive('tree-move', 'Moves a system or application tree', 'Services that use this directory will fail.')
    : undefined,
);

define('cp', (args, { platform }) => {
  const paths = operandsOf(args);
  const target = paths.at(-1);
  const known = args.every((arg) => !isOption(arg.text) || /^(?:-[aprRfvinuPLH]+|--(?:archive|preserve(?:=[\w,]+)?|recursive|verbose|force|no-clobber))$/.test(arg.text));
  if (!known || paths.length < 2 || !target || !paths.every(isFixedPath)) return undefined;
  if (paths.length === 2 && isBackupOf(paths[0]!, target)) {
    return routine('file-backup', 'Back up a file beside the original', [`back up ${paths[0]!.text} beside the original`]);
  }
  if (classifyWritePath(target.text, platform) === 'critical') return criticalWrite(target.text);
  const recursive = hasOption(args.map((arg) => arg.text), /[arR]/, /^--(?:archive|recursive)$/);
  return isTemporary(target) && !recursive
    ? routine('file-backup', 'Copy files to a temporary directory', ['copy named files to /tmp and /var/tmp'])
    : modifying('file-copy', 'Copy files');
});

const parentOf = (path: string): string => normalizeRemotePath(`${path}/..`);

const createsPath =
  (options: RegExp, ruleId: string, description: string, action: string): Effect =>
  (args, { platform }) => {
    const paths = operandsOf(args);
    return paths.length > 0 &&
      args.every((arg) => !isOption(arg.text) || options.test(arg.text)) &&
      paths.every((path) => isFixedPath(path) && classifyWritePath(path.text, platform) === 'normal')
      ? routine(
          ruleId,
          description,
          paths.map((path) => `${action} in ${parentOf(path.text)}`),
        )
      : undefined;
  };
define('mkdir', createsPath(/^(?:-[pv]+|--parents|--verbose)$/, 'directory-create', 'Create directories', 'create directories'));
define('touch', createsPath(/^-[acm]+$/, 'file-touch', 'Create a file or update its time', 'create files or update their time'));

define('tee', (args, { platform }) => {
  const target = operandsOf(args).find((arg) => classifyWritePath(arg.text, platform) === 'critical');
  return target ? criticalWrite(display(target.text)) : undefined;
});

define('find', (args, context) => {
  if (args.some((arg) => arg.text === '-delete')) {
    return destructive('bulk-delete', 'Deletes every matched file', 'The files to delete are not listed in the command.');
  }
  for (let index = 0; index < args.length; index++) {
    if (!/^-(?:exec|execdir|ok|okdir)$/.test(args[index]!.text)) continue;
    const tail = args.slice(index + 1);
    const end = tail.findIndex((arg) => arg.text === ';' || arg.text === '+');
    const effect = effectOf(end < 0 ? tail : tail.slice(0, end), { ...context, depth: context.depth + 1, bulk: true });
    if (effect?.level === 'destructive') return effect;
  }
  return undefined;
});

// Services and access

/** Restarting these with a bad configuration can end remote access. */
const ACCESS_UNIT =
  /^(?:sshd?|network(?:ing|d|manager)?|systemd-.*|dbus(?:-broker)?|firewalld|nftables|ip6?tables|netfilter-persistent|ufw|wg-quick.*|wireguard.*|openvpn.*|tailscaled|zerotier.*|polkit|sssd|init|frr|keepalived)$/i;
/** `.target` units change the state of the whole host. */
const UNIT = /^[\w@:-][\w@:.-]*$/;
const serviceChange = (verb: string, units: Word[], kind = 'service'): CommandEffect | undefined =>
  units.length > 0 && units.every((unit) => unit.literal && UNIT.test(unit.text) && !/\.(?:target|slice|scope|mount|swap|socket|device|path)$/.test(unit.text))
    ? units.some((unit) => ACCESS_UNIT.test(unit.text.replace(/\.service$/, '')))
      ? modifying('access-service', 'Restarts a service that remote access may depend on')
      : routine(
          'service-restart',
          'Start, restart, or reload named services',
          units.map(
            (unit) => `${verb === 'start' ? 'start' : 'restart or reload'} ${kind} ${unit.text.replace(/\.service$/, '')}`,
          ),
        )
    : undefined;

define('systemctl', (args) => {
  const [verb, ...units] = operandsOf(args);
  if (!verb) return undefined;
  if (
    /^(?:stop|disable|mask|kill|isolate|poweroff|reboot|halt|kexec|soft-reboot|suspend|hibernate|rescue|emergency|default|exit|switch-root)$/.test(verb.text) ||
    units.some((unit) => /^(?:poweroff|reboot|halt|shutdown|kexec|rescue|emergency)\.target$/.test(unit.text))
  ) {
    return destructive('service-stop', 'Stops a service or changes the host state', 'Stopping a service can cause an outage.');
  }
  if (!/^(?:start|restart|reload|reload-or-restart|try-restart)$/.test(verb.text)) return undefined;
  return args.every((arg) => !isOption(arg.text) || /^--(?:no-pager|quiet|no-block|user)$/.test(arg.text))
    ? serviceChange(verb.text, units, args.some((arg) => arg.text === '--user') ? 'user service' : 'service')
    : undefined;
});
define('service', (args) => {
  const [unit, verb, ...rest] = args;
  if (!unit || !verb?.literal || rest.length > 0) return undefined;
  if (verb.text === 'stop') return destructive('service-stop', 'Stops a service', 'Stopping a service can cause an outage.');
  return /^(?:start|restart|reload)$/.test(verb.text) ? serviceChange(verb.text, [unit]) : undefined;
});

const LOCKOUT = 'This can cut off remote access to the host.';
define('iptables ip6tables', destructiveWhen(
  (args) => hasOption(args, /[FX]/, /^--(?:flush|delete-chain)$/) || args.some((arg, index) => /^(?:-P|--policy)$/.test(arg) && /^(?:DROP|REJECT)$/.test(args[index + 2] ?? '')),
  'firewall-lockout', 'Firewall reset or default deny', LOCKOUT,
));
define('nft', destructiveWhen(mentions('flush', 'delete', 'destroy'), 'firewall-lockout', 'Firewall rule removal', LOCKOUT));
define('ufw', destructiveWhen(mentions('reset', 'disable', 'enable'), 'firewall-lockout', 'Firewall reset or state change', LOCKOUT));
define('firewall-cmd', destructiveWhen((args) => args.includes('--panic-on') || args.some((arg) => arg.startsWith('--remove')), 'firewall-lockout', 'Firewall rule removal', LOCKOUT));
define('ip', destructiveWhen(
  (args) => mentions('flush')(args) || args.includes('down') || pair(/^(?:a|addr|address|r|ro|route|l|link|rule)$/, /^(?:d|de|del|dele|delet|delete)$/)(args),
  'network-lockout', 'Removes network configuration', LOCKOUT,
));
define('ifconfig', destructiveWhen(mentions('down'), 'network-lockout', 'Disables a network interface', LOCKOUT));
define('ifdown', () => destructive('network-lockout', 'Disables a network interface', LOCKOUT));
define('nmcli', destructiveWhen(mentions('down', 'delete', 'del', 'disconnect', 'off'), 'network-lockout', 'Disables a network connection', LOCKOUT));

define('userdel groupdel deluser delgroup', () =>
  destructive('user-delete', 'Delete a user or group', 'Removing accounts can break access and ownership.'),
);
define('usermod', destructiveWhen(
  (args) => hasOption(args, /^-[a-zA-Z]*L/, /^--lock$/), 'account-lock', 'Locks an account', LOCKOUT,
));
define('passwd', destructiveWhen(
  (args) => hasOption(args, /[ld]/, /^--(?:lock|delete)$/), 'account-lock', 'Locks an account or removes its password', LOCKOUT,
));

define('kill', (args) =>
  // PID 1 is init, and -1 is every process; `-1` first is a signal number.
  args.some((arg) => arg.text === '1') || args.slice(1).some((arg) => arg.text === '-1')
    ? destructive('kill-all', 'Signals init or every process', 'This can take the host down.')
    : undefined,
);
define('shutdown reboot poweroff halt', () =>
  destructive('shutdown', 'Shutdown, reboot, or halt', 'This takes the host down.'),
);
define('crontab', destructiveWhen(
  (args) => hasOption(args, /r/, /^$/), 'crontab-remove', 'Removes the whole crontab', 'Every scheduled job of the user is deleted.',
));

// Storage and data

const DATA_LOSS = 'The data cannot be recovered without a backup.';
define('wipefs mke2fs mkswap blkdiscard', () => destructive('mkfs', 'Filesystem creation or wipe', DATA_LOSS));
define('zfs', destructiveWhen(mentions('destroy', 'rollback'), 'storage-destroy', 'Destroys or rolls back a dataset', DATA_LOSS));
define('zpool', destructiveWhen(mentions('destroy', 'labelclear', 'create'), 'storage-destroy', 'Destroys or overwrites a storage pool', DATA_LOSS));
define('lvremove vgremove pvremove lvreduce', () => destructive('storage-destroy', 'Removes or shrinks a logical volume', DATA_LOSS));
define('btrfs', destructiveWhen(pair(/^su/, /^d/), 'storage-destroy', 'Deletes a subvolume', DATA_LOSS));
define('mdadm', destructiveWhen((args) => args.some((arg) => /^(?:--zero-superblock|--create|-C|--stop|-S|--fail|-f|--remove|-r)$/.test(arg)), 'storage-destroy', 'Changes or erases a RAID array', DATA_LOSS));
define('cryptsetup', destructiveWhen(mentions('luksFormat', 'erase', 'luksErase', 'luksKillSlot', 'reencrypt'), 'storage-destroy', 'Erases an encrypted volume or its keys', DATA_LOSS));
define('dropdb dropuser', () => destructive('sql-destructive', 'Drops a database or role', DATA_LOSS));
define('mysqladmin', destructiveWhen(mentions('drop', 'shutdown'), 'sql-destructive', 'Drops a database or stops the server', DATA_LOSS));
define('redis-cli valkey-cli', destructiveWhen((args) => args.some((arg) => /^(?:flushall|flushdb|shutdown)$/i.test(arg)), 'datastore-flush', 'Deletes every key or stops the server', DATA_LOSS));
define('rsync', destructiveWhen((args) => args.some((arg) => /^--(?:del(?:ete.*)?|remove-source-files)$/.test(arg)), 'sync-delete', 'Synchronization that deletes files', DATA_LOSS));
define('git', destructiveWhen(
  (args) => (args.includes('clean') && hasOption(args, /f/, /^--force$/)) || (args.includes('reset') && args.includes('--hard')),
  'git-discard', 'Discards uncommitted work', DATA_LOSS,
));

// Containers, orchestration, and cloud

const container: Effect = (args) => {
  const texts = args.map((arg) => arg.text);
  if (
    mentions('prune')(texts) ||
    pair(/^(?:volume|stack|service|swarm)$/, /^(?:rm|remove|leave|down)$/)(texts) ||
    (texts.includes('down') && hasOption(texts, /v/, /^--volumes$/))
  ) {
    return destructive('container-data', 'Removes volumes, stacks, or unused container data', DATA_LOSS);
  }
  const [verb, ...names] = args;
  return /^(?:start|restart)$/.test(verb?.text ?? '') &&
    names.length > 0 &&
    names.every((name) => name.literal && /^\w[\w.-]*$/.test(name.text))
    ? routine(
        'container-restart',
        'Start or restart named containers',
        names.map((name) => `start or restart container ${name.text}`),
      )
    : undefined;
};
define('docker podman', container);
define('docker-compose podman-compose', (args, context) => {
  const effect = container(args, context);
  return effect?.level === 'destructive' ? effect : undefined;
});
define('kubectl oc', destructiveWhen(mentions('delete', 'drain'), 'workload-delete', 'Deletes or evicts cluster workloads', 'Workloads and their data may be lost.'));
define('helm', destructiveWhen(mentions('uninstall', 'delete', 'del', 'un'), 'workload-delete', 'Uninstalls a release', 'Workloads and their data may be lost.'));
define('terraform tofu', destructiveWhen((args) => args.some((arg) => /^(?:destroy|--?destroy)$/.test(arg)), 'infrastructure-destroy', 'Destroys managed infrastructure', DATA_LOSS));
define('aws', destructiveWhen((args) => pair(/^s3$/, /^r[mb]$/)(args) || args.some((arg) => /^(?:delete|terminate|deregister)-/.test(arg)), 'infrastructure-destroy', 'Deletes cloud resources', DATA_LOSS));
define('gcloud az doctl', destructiveWhen(mentions('delete', 'purge'), 'infrastructure-destroy', 'Deletes cloud resources', DATA_LOSS));

// Packages

const APT_PACKAGE = /^[a-z0-9][a-z0-9.+]*(?:-[a-z0-9.+]+)*$/;
define('apt apt-get', (args) => {
  const [verb, ...packages] = operandsOf(args);
  const texts = args.map((arg) => arg.text);
  if (/^(?:remove|purge|autoremove|autopurge)$/.test(verb?.text ?? '')) {
    return destructive('package-remove', 'Package removal', 'Removing packages may break services.');
  }
  const known = args.every((arg) => arg.literal && (!isOption(arg.text) || /^(?:-y|-q+|--yes|--quiet|--no-install-recommends)$/.test(arg.text)));
  if (!known || texts[0] === undefined) return undefined;
  if (verb?.text === 'update' && packages.length === 0) return routine('package-refresh', 'Refresh package lists', ['refresh package lists']);
  // A trailing `-` removes the package instead, and a path installs a local file.
  return verb?.text === 'install' && packages.length > 0 && packages.every((name) => APT_PACKAGE.test(name.text))
    ? routine('package-install', 'Install named packages', packages.map((name) => `install package ${name.text}`))
    : undefined;
});
define('dnf yum', (args) => {
  const [verb, ...packages] = operandsOf(args);
  if (/^(?:remove|erase|autoremove)$/.test(verb?.text ?? '')) {
    return destructive('package-remove', 'Package removal', 'Removing packages may break services.');
  }
  return verb?.text === 'install' &&
    packages.length > 0 &&
    args.every((arg) => arg.literal && (!isOption(arg.text) || /^(?:-[yq]+|--assumeyes|--quiet)$/.test(arg.text))) &&
    packages.every((name) => /^[A-Za-z0-9][\w.+]*(?:-[\w.+]+)*$/.test(name.text) && !name.text.endsWith('.rpm'))
    ? routine('package-install', 'Install named packages', packages.map((name) => `install package ${name.text}`))
    : undefined;
});

// Nested shells

const uninspectable = destructive(
  'uninspected-script',
  'Runs a script opsh cannot inspect',
  'The script comes from standard input or command output, so its contents are unknown.',
);
define('sh bash dash zsh ksh', (args, context) => {
  const flag = args.findIndex((arg) => /^-[a-z]*c$/.test(arg.text));
  if (flag >= 0) return nested(args[flag + 1], context);
  return args.every((arg) => isOption(arg.text)) || args.some((arg) => arg.text === '-s') ? uninspectable : undefined;
});
define('eval', (args, context) => (args.length === 1 ? nested(args[0], context) : undefined));

/** Nested code can only raise the risk; it is never a reason to trust the line. */
function nested(script: Word | undefined, context: Context): CommandEffect | undefined {
  if (!script) return undefined;
  if (script.text === UNKNOWN) return uninspectable;
  if (!script.literal) return undefined;
  const effect = assess(script.text, { ...context, depth: context.depth + 1 });
  return effect?.level === 'destructive' ? effect : undefined;
}

// --- wrappers --------------------------------------------------------------

/** Commands that run another command, with their options that take a separate value. */
const WRAPPERS = new Map<string, RegExp>([
  ['sudo', /^-[ugpCThRDrt]$/],
  ['doas', /^-[uC]$/],
  ['env', /^-[uCS]$/],
  ['nohup', /^$/],
  ['setsid', /^$/],
  ['exec', /^-a$/],
  ['command', /^$/],
  ['nice', /^-n$/],
  ['ionice', /^-[cnp]$/],
  ['stdbuf', /^-[ioe]$/],
  ['timeout', /^-[ks]$/],
  ['xargs', /^-[nPLIdEsa]$/],
]);

const commandName = (word: Word): string => word.text.replace(/^\/(?:usr\/(?:local\/)?)?s?bin\//, '');

function effectOf(words: Word[], context: Context): CommandEffect | undefined {
  const first = words[0];
  if (!first?.literal || context.depth > MAX_DEPTH) return undefined;
  const name = commandName(first);
  const args = words.slice(1);
  const valueOption = WRAPPERS.get(name);
  if (!valueOption) {
    if (/^mkfs(?:\.\w+)?$/.test(name)) return destructive('mkfs', 'Filesystem creation', DATA_LOSS);
    return COMMANDS.get(name)?.(args, context);
  }
  let start = 0;
  while (args[start] && isOption(args[start]!.text)) start += valueOption.test(args[start]!.text) ? 2 : 1;
  while ((name === 'env' || name === 'sudo') && args[start]?.assignment) start++;
  if (name === 'timeout') start++;
  const effect = effectOf(args.slice(start), {
    ...context,
    depth: context.depth + 1,
    bulk: context.bulk || name === 'xargs',
  });
  // Only plain `sudo` keeps the meaning of the command it runs; other wrappers may still raise the risk.
  const transparent = name === 'sudo' && (start === 0 || (start === 1 && args[0]!.text === '-n'));
  return transparent || effect?.level === 'destructive' ? effect : undefined;
}

// --- entry point -----------------------------------------------------------

const RANK: Record<EffectLevel, number> = { routine: 1, modifying: 2, destructive: 3 };

function assess(source: string, context: Context): CommandEffect | undefined {
  let parsed;
  try {
    parsed = parseShell(source);
  } catch (error) {
    if (error instanceof ShellSyntaxError) return undefined;
    throw error;
  }
  const { platform } = context;
  let recognized = true;
  let worst: CommandEffect | undefined;
  const grants = new Set<string>();
  for (const { assignments, words } of parsed.commands) {
    const inert = assignments.every(({ name, value }) => name === 'DEBIAN_FRONTEND' && value === 'noninteractive');
    if (inert && (words.length === 0 || isReadOnlyWords(words, platform))) continue;
    const effect = effectOf(words, context);
    if (!effect || !inert) recognized = false;
    for (const grant of effect?.grants ?? []) grants.add(grant);
    if (effect && (!worst || RANK[effect.level] > RANK[worst.level])) worst = effect;
  }
  for (const target of parsed.writes) {
    if (classifyWritePath(target, platform) === 'critical') worst = criticalWrite(display(target));
    else recognized = false;
  }
  if (worst?.level === 'routine' && recognized) return { ...worst, grants: [...grants] };
  return worst?.level === 'destructive' || recognized ? worst : undefined;
}

function display(text: string): string {
  return text.replaceAll(UNKNOWN, '…');
}

/** The strongest recognized effect of a command line, or undefined when something in it is not recognized. */
export function commandEffect(source: string, platform: TargetPlatform = 'linux'): CommandEffect | undefined {
  return assess(source, { platform, depth: 0, bulk: false });
}
