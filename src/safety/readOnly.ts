import type { TargetPlatform } from '../config/types.js';
import { hidesSubstitution, isInertVariable, parseShell, ShellSyntaxError, UNKNOWN, type Word } from './shell.js';

/**
 * Argument-aware list of read-only commands. Everything here is an allowlist:
 * an unlisted command, subcommand, or option means "not proven read-only", and
 * the operator is asked.
 */

type Check = (args: Word[], depth: number) => boolean;

const MAX_WRAPPERS = 8;

// --- argument predicates -------------------------------------------------

const texts = (args: Word[]): string[] => args.map((arg) => arg.text);

/** No argument can write, whatever its value. */
const any: Check = () => true;

/** Every argument is known exactly. */
const literal =
  (test: (args: string[]) => boolean): Check =>
  (args) =>
    args.every((arg) => arg.literal) && test(texts(args));

/** Values may be unknown, but every option is visible. */
const visible =
  (test: (args: string[]) => boolean): Check =>
  (args) =>
    args.every(
      (arg) =>
        !arg.mayBeOption && (arg.literal || !arg.text.startsWith('-') || /^--[\w-]+=/.test(arg.text)),
    ) && test(texts(args));

/** For network clients: no argument may carry data read on the host. */
const network =
  (test: (args: string[]) => boolean): Check =>
  (args, depth) =>
    args.every((arg) => arg.known) && visible(test)(args, depth);

const isOption = (arg: string): boolean => arg.length > 1 && arg.startsWith('-');

const operands = (args: string[]): string[] => args.filter((arg) => !isOption(arg));

const each =
  (pattern: RegExp) =>
  (args: string[]): boolean =>
    args.every((arg) => pattern.test(arg));

/** Every option matches; operands are free. */
const options =
  (pattern: RegExp) =>
  (args: string[]): boolean =>
    args.every((arg) => !isOption(arg) || pattern.test(arg));

/** No denied short option (even in a cluster) or long option (even abbreviated). */
const without =
  (short: string, long: string[] = []) =>
  (args: string[]): boolean =>
    args.every((arg) => {
      if (arg.startsWith('--')) {
        const name = arg.slice(2).split('=')[0]!;
        return name === '' || !long.some((denied) => denied.startsWith(name));
      }
      return !isOption(arg) || ![...short].some((letter) => arg.includes(letter));
    });

/** The first words after `skip` options match one of the space-separated verbs. */
const verbs =
  (list: string[], skip: RegExp = /^$/, rest: (args: string[]) => boolean = () => true) =>
  (args: string[]): boolean => {
    let start = 0;
    while (start < args.length && skip.test(args[start]!)) start++;
    const tail = args.slice(start);
    return list.some((verb) => verb.split(' ').every((part, index) => tail[index] === part)) && rest(tail);
  };

const anyOf =
  (...tests: ((args: string[]) => boolean)[]) =>
  (args: string[]): boolean =>
    tests.some((test) => test(args));

const allOf =
  (...tests: ((args: string[]) => boolean)[]) =>
  (args: string[]): boolean =>
    tests.every((test) => test(args));

const empty = (args: string[]): boolean => args.length === 0;
const exactly =
  (...allowed: string[]) =>
  (args: string[]): boolean =>
    args.length === 1 && allowed.includes(args[0]!);

// --- commands with their own small languages ------------------------------

/** awk may compare with `>` in a pattern or an `if`, but not redirect or pipe. */
function awkProgram(program: string): boolean {
  if (/\b(system|getline)\b|@/.test(program)) return false;
  const body = program
    .slice(program.includes('{') ? program.indexOf('{') : program.length)
    // A condition with no quotes or slashes cannot contain a redirection.
    .replace(/\bif\s*\([^(){}"';\n/#]*\)/g, '')
    .replace(/\|\|/g, '');
  return !/[>|]/.test(body);
}

const awk: Check = (args) => {
  let index = 0;
  while (args[index] && isOption(args[index]!.text)) {
    const option = args[index]!;
    if (!option.literal) return false;
    if (option.text === '-F' || option.text === '-v') {
      if (!args[index + 1] || args[index + 1]!.mayBeOption) return false;
      index += 2;
    } else if (/^-F./.test(option.text) || /^-v\w+=/.test(option.text)) index++;
    else return false;
  }
  const program = args[index];
  if (!program?.literal || !awkProgram(program.text)) return false;
  return args.slice(index + 1).every((arg) => !arg.mayBeOption && !isOption(arg.text));
};

/**
 * Text up to a delimiter. A bracket expression may not contain the delimiter
 * or start with `]`, so every sed finds the same end. Each alternative starts
 * with a different character, so matching cannot backtrack.
 */
const sedText = (delimiter: string): string =>
  String.raw`(?:[^${delimiter}\\\n[]|\\.|\[\^?[^\]^${delimiter}\n][^\]${delimiter}\n]*\])*`;
const SED_ADDRESS = String.raw`(?:\+?\d+|\$|/${sedText('/')}/)`;
const SED_SUBSTITUTE = ['/', '|', '#', ',']
  .map((delimiter) => String.raw`s[${delimiter}]${sedText(delimiter)}[${delimiter}]${sedText(delimiter)}[${delimiter}]`)
  .join('|');
const SED_COMMAND = String.raw`(?:${SED_ADDRESS}(?:,${SED_ADDRESS})? *)?(?:! *)?(?:[pdq=]|(?:${SED_SUBSTITUTE})[gpI0-9]*) *`;
const SED_SCRIPT = new RegExp(String.raw`^ *${SED_COMMAND}(?:[;\n] *${SED_COMMAND})*(?:; *)?$`);

/** sed without -i, limited to commands that cannot write files or run programs. */
const sed: Check = (args) => {
  if (args.some((arg) => arg.mayBeOption || (isOption(arg.text) && !arg.literal))) return false;
  const scripts: Word[] = [];
  const operandWords: Word[] = [];
  for (let index = 0; index < args.length; index++) {
    const text = args[index]!.text;
    if (!isOption(text)) operandWords.push(args[index]!);
    else if (/^-[nErsuz]*e$/.test(text)) {
      const script = args[++index];
      if (!script) return false;
      scripts.push(script);
    } else if (!/^-[nErsuz]+$/.test(text)) return false;
  }
  if (scripts.length === 0 && operandWords[0]) scripts.push(operandWords[0]);
  return scripts.length > 0 && scripts.every((script) => script.literal && SED_SCRIPT.test(script.text));
};

const SQL_CALLS = new Set(
  (
    'count sum min max avg now version database schema user current_user current_database current_schema ' +
    'round coalesce concat group_concat string_agg length lower upper substring left right date date_trunc age extract ' +
    'to_char cast ifnull nullif if distinct pg_size_pretty pg_database_size pg_total_relation_size pg_relation_size ' +
    'pg_table_size pg_indexes_size pg_is_in_recovery pg_postmaster_start_time inet_server_addr ' +
    'select from where and or not in as on any all exists over by using join values having case when then else'
  ).split(' '),
);

/** Every statement reads, and calls only functions known to have no side effects. */
function readOnlySql(sql: string): boolean {
  if (/^\\(l|d[a-zA-Z]*|conninfo)[+S]*(\s+[\w.*]+)?\s*$/.test(sql)) return true;
  const body = sql.trim().replace(/\\G$/, '');
  if (body.length > 2_000 || /\\|\/\*|--|#|[^\x00-\x7f]/.test(body)) return false;
  const statements = body.split(';').map((statement) => statement.trim()).filter(Boolean);
  return (
    statements.length > 0 &&
    statements.every((statement) => {
      if (/^show\s/i.test(statement)) return /^[\w\s.'%*=-]+$/.test(statement);
      if (!/^(select|describe|desc|explain)\s/i.test(statement)) return false;
      if (/\b(into|insert|update|delete|replace|merge|drop|alter|create|truncate|grant|revoke|call|do|set|lock|share|kill|copy|execute|vacuum|handler)\b/i.test(statement)) {
        return false;
      }
      return [...statement.matchAll(/([\w"`'\])$.]*)\s*\(/g)].every(
        (match) => match[1] === '' || SQL_CALLS.has(match[1]!.toLowerCase()),
      );
    })
  );
}

const sqlClient = (flag: 'e' | 'c', flags: string, values: string, long: RegExp): Check => {
  const statementFlag = new RegExp(`^-[${flags}]*${flag}$`);
  const otherFlag = new RegExp(`^(-[${flags}]+|-[${values}].*)$`);
  return literal((args) => {
    const statements: string[] = [];
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]!;
      const inline = /^--(?:execute|command)=([\s\S]*)$/.exec(arg)?.[1];
      if (inline !== undefined) statements.push(inline);
      else if (statementFlag.test(arg)) {
        // Not skipped: the statement is also checked as an option below.
        const statement = args[index + 1];
        if (statement === undefined) return false;
        statements.push(statement);
      } else if (isOption(arg) && !otherFlag.test(arg) && !long.test(arg)) return false;
    }
    return statements.length > 0 && statements.every(readOnlySql);
  });
};

const LOOPBACK_URL = /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?]\S*)?$/;
const HTTP_URL = /^(https?:\/\/)?[\w.-]+(:\d+)?([/?]\S*)?$/;

/** GET on the host itself, or a HEAD request; output only to stdout or /dev/null. */
const curl: Check = literal((args) => {
  let head = false;
  const urls: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (/^--(head|silent|fail|insecure|show-error|location|include|verbose|compressed)$/.test(arg)) {
      head ||= arg === '--head';
      continue;
    }
    if (/^--(max-time|connect-timeout)$/.test(arg)) {
      if (!/^[\d.]+$/.test(args[++index] ?? '')) return false;
      continue;
    }
    if (isOption(arg)) {
      const match = /^-([sSfkLvIi46]*)([mowH]?)$/.exec(arg);
      if (!match) return false;
      head ||= match[1]!.includes('I');
      if (!match[2]) continue;
      const value = args[++index];
      if (value === undefined) return false;
      if (match[2] === 'm' && !/^[\d.]+$/.test(value)) return false;
      if (match[2] === 'o' && value !== '/dev/null') return false;
      if (match[2] === 'w' && (value.includes('%output') || value.startsWith('@'))) return false;
      if (match[2] === 'H' && !/^[\w-]+:/.test(value)) return false;
      continue;
    }
    urls.push(arg);
  }
  return urls.length > 0 && urls.every((url) => (head ? HTTP_URL : LOOPBACK_URL).test(url));
});

const date = visible((args) => {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '-d' || arg === '-r' || arg === '-ud') index++;
    else if (!/^(\+|-u$|-R$|-I[a-z]*$|--(utc|universal|rfc-email)$|--(rfc-3339|iso-8601|date|reference)(=|$))/.test(arg)) {
      return false;
    }
  }
  return true;
});

const find: Check = (args, depth) => {
  if (!visible((list) => !list.some((arg) => /^-(delete|ok|okdir|fprint.*|fls)$/.test(arg)))(args, depth)) return false;
  for (let index = 0; index < args.length; index++) {
    if (args[index]!.text !== '-exec' && args[index]!.text !== '-execdir') continue;
    // find ends a command at `;`, or at a `+` that directly follows `{}`.
    const end = args.findIndex(
      (arg, at) => at > index && (arg.text === ';' || (arg.text === '+' && args[at - 1]!.text === '{}')),
    );
    if (end < 0) return false;
    if (!isReadOnlyCommand(substituted(args.slice(index + 1, end), '{}'), depth + 1)) return false;
    index = end;
  }
  return true;
};

/** Words in which a placeholder is replaced with unknown input. */
function substituted(words: Word[], placeholder: string): Word[] {
  return words.map((word) => (word.text.includes(placeholder) ? INPUT_WORD : word));
}

const INPUT_WORD: Word = { text: UNKNOWN, literal: false, known: false, mayBeOption: true, plain: false };

const xargs: Check = (args, depth) => {
  let index = 0;
  let placeholder: string | undefined;
  while (args[index] && isOption(args[index]!.text)) {
    const option = args[index]!;
    if (!option.literal) return false;
    if (/^-[r0t]+$/.test(option.text) || /^-[nPL]\d+$/.test(option.text)) index++;
    else if (/^-[nPL]$/.test(option.text) && /^\d+$/.test(args[index + 1]?.text ?? '')) index += 2;
    else if (/^-I./.test(option.text)) {
      placeholder = option.text.slice(2);
      index++;
    } else if (option.text === '-I' && args[index + 1]?.literal) {
      placeholder = args[index + 1]!.text;
      index += 2;
    } else return false;
  }
  const command = args.slice(index);
  if (placeholder === '') return false;
  if (command.length === 0) return true;
  // Input arrives as unknown trailing arguments, or in place of the placeholder.
  const words = placeholder ? substituted(command, placeholder) : [...command, INPUT_WORD];
  return isReadOnlyCommand(words, depth + 1);
};

const timeout: Check = (args, depth) => {
  let index = 0;
  while (args[index]?.literal && isOption(args[index]!.text)) {
    const text = args[index]!.text;
    if (/^(--foreground|--preserve-status|--kill-after=\w+|--signal=\w+)$/.test(text)) index++;
    else if (/^-[ks]$/.test(text) && /^\w+$/.test(args[index + 1]?.text ?? '')) index += 2;
    else return false;
  }
  if (!args[index]?.literal || !/^[\d.]+[smhd]?$/.test(args[index]!.text)) return false;
  return isReadOnlyCommand(args.slice(index + 1), depth + 1);
};

const env: Check = (args, depth) => {
  let index = 0;
  while (args[index]?.assignment && isInertAssignment(args[index]!.assignment!)) index++;
  return index === args.length || isReadOnlyCommand(args.slice(index), depth + 1);
};

const command: Check = (args, depth) => {
  const first = args[0];
  if (!first?.literal) return false;
  if (first.text === '-v' || first.text === '-V') return true;
  return !['read', 'export', 'set', 'cd'].includes(first.text) && isReadOnlyCommand(args, depth + 1);
};

const sudo: Check = (args, depth) => {
  const words = args[0]?.literal && args[0].text === '-n' ? args.slice(1) : args;
  return words[0]?.text !== 'sudo' && isReadOnlyCommand(words, depth + 1);
};

/** Conditions, minus the forms in which bash evaluates an operand as code. */
const condition: Check = (args) =>
  args.every((arg) => !hidesSubstitution(arg.text) && !/^-[vR]$/.test(arg.text)) &&
  // With no visible operator, an unquoted value could supply `-v` itself.
  (args.some((arg) => arg.literal && arg.text !== ']') || !args.some((arg) => arg.mayBeOption));

const bashCondition: Check = (args, depth) =>
  condition(args, depth) && !args.some((arg) => /^-(eq|ne|lt|le|gt|ge)$/.test(arg.text));

/** Operand counts matter because a second operand is an output file. */
const oneInput = (valueFlags: string): Check =>
  literal((args) => {
    let count = 0;
    for (let index = 0; index < args.length; index++) {
      if (new RegExp(`^-[${valueFlags}]$`).test(args[index]!)) index++;
      else if (!isOption(args[index]!)) count++;
    }
    return count <= 1;
  });

const IP_OPTION = /^-(4|6|0|br|brief|s|stats|statistics|o|oneline|j|json|p|pretty|d|details|c|color|h|human|N)$/;
const ip = visible((args) => {
  let start = 0;
  while (start < args.length && IP_OPTION.test(args[start]!)) start++;
  const [object, verb] = args.slice(start);
  // `ip link s` means `set`, so short forms of `show` stop at `sh`.
  return (
    object !== undefined &&
    /^[a-z_0-9]+$/.test(object) &&
    (verb === undefined || /^(sh|sho|show|l|li|lis|list|ls|lst|get)$/.test(verb)) &&
    !args.includes('flush')
  );
});

/** Options that cannot consume the verb that follows them. */
const SYSTEMCTL_OPTION =
  /^(--(no-pager|failed|all|user|system|quiet|full|plain|no-legend|recursive|show-types)|--(type|state|property|lines|output|no-pager)=.*|-[alqr]+)$/;
const systemctl = visible(
  allOf(
    without('HM', ['host', 'machine', 'root', 'image']),
    anyOf(
      each(SYSTEMCTL_OPTION),
      verbs(
        'status is-active is-enabled is-failed is-system-running list-units list-unit-files list-timers list-sockets list-jobs list-dependencies list-automounts list-paths show cat help get-default show-environment'.split(' '),
        SYSTEMCTL_OPTION,
      ),
    ),
  ),
);

const CONTAINER_VERBS = 'ps images logs inspect stats version info history top port diff'.split(' ');
const CONTAINER_OBJECTS = 'container image network volume system context node service stack plugin'
  .split(' ')
  .flatMap((object) => 'ls list ps inspect logs top stats df info port diff history'.split(' ').map((verb) => `${object} ${verb}`));
const COMPOSE_VERBS = 'ps logs images top ls version'.split(' ');
const container: Check = visible((args) => {
  if (args[0] !== 'compose') return verbs([...CONTAINER_VERBS, ...CONTAINER_OBJECTS])(args);
  return verbs(COMPOSE_VERBS)(skipValues(args.slice(1), /^(-f|-p|--file|--project-name|--project-directory)$/));
});

/** Drop leading `flag value` and `--flag=value` pairs. */
function skipValues(args: string[], flag: RegExp): string[] {
  let start = 0;
  while (start < args.length) {
    if (flag.test(args[start]!) && args[start + 1] !== undefined && !isOption(args[start + 1]!)) start += 2;
    else if (flag.test(args[start]!.split('=')[0]!) && args[start]!.includes('=')) start++;
    else break;
  }
  return args.slice(start);
}

const kubectl = visible((args) =>
  allOf(
    without('', ['kubeconfig', 'profile', 'profile-output', 'cache-dir', 'log-dir', 'log-file', 'server', 'token']),
    (rest) => !rest.some((arg) => /^-s/.test(arg)),
    anyOf(
      verbs(
        'get describe logs top explain version api-resources api-versions'
          .split(' ')
          .concat('config view', 'config get-contexts', 'config current-context', 'auth can-i', 'rollout status', 'rollout history'),
      ),
      (rest) => rest.length === 1 && rest[0] === 'cluster-info',
    ),
  )(skipValues(args, /^(-n|--namespace|--context)$/)),
);

/** Repository reads. `-c` and the denied options can name a program or an output file. */
const git = visible((args) => {
  let start = 0;
  while (args[start] === '-C' || args[start] === '--no-pager') start += args[start] === '-C' ? 2 : 1;
  const [verb, ...rest] = args.slice(start);
  if (verb === 'branch') return each(/^(-a|-r|-v|-vv|--all|--remotes|--show-current)$/)(rest);
  if (verb === 'remote') return rest.length === 0 || exactly('-v')(rest);
  if (verb === 'stash') return exactly('list')(rest);
  if (verb === 'tag') return each(/^(-l|--list|--sort=-?[\w:]+)$/)(rest);
  return (
    /^(status|log|show|diff|rev-parse|describe|ls-files|shortlog|blame)$/.test(verb ?? '') &&
    without('', ['output', 'ext-diff', 'textconv', 'show-signature'])(rest)
  );
});

/** Release listings. `get` and `show` are left out because values often hold secrets. */
const helm = literal((args) =>
  allOf(verbs(['list', 'ls', 'status', 'history', 'version']), options(/^(-[nAaoq]|--(namespace|output|all|all-namespaces|short)(=[\w-]+)?)$/))(
    skipValues(args, /^(-n|--namespace)$/),
  ),
);

const tar = literal(
  (args) =>
    /^-?[vzjJfa]*t[vzjJfa]*$/.test(args[0] ?? '') &&
    args.slice(1).every((arg) => !isOption(arg) && !arg.includes(':')),
);

const iptables = literal(
  (args) =>
    args.some((arg) => /^(-[nvx]*[LS][nvx]*|--list|--list-rules)$/.test(arg)) &&
    options(/^(-[LSnvxw]+|-t|--list|--list-rules|--line-numbers|--numeric|--verbose|--table)$/)(args) &&
    !args.includes('!'),
);

const openssl = network((args) => {
  if (args[0] === 'version') return true;
  if (args[0] === 'x509') {
    return options(/^-(in|inform|noout|text|dates|subject|issuer|enddate|startdate|serial|fingerprint|checkend|ext|sha256)$/)(args);
  }
  // s_client sends its stdin to the peer, so it may only reach the host itself.
  return (
    args[0] === 's_client' &&
    /^(localhost|127\.0\.0\.1):\d+$/.test(args[args.indexOf('-connect') + 1] ?? '') &&
    args.filter((arg) => arg === '-connect').length === 1 &&
    options(/^-(connect|servername|showcerts|brief|alpn|tls1_[23])$/)(args)
  );
});

const VERSION_ONLY =
  'python python3 node npm go php ruby perl gcc bash terraform ansible redis-server postgres mysqld'.split(' ');

// --- the command table ----------------------------------------------------

const COMMANDS = new Map<string, Check>();
function define(names: string, check: Check): void {
  for (const name of names.split(' ')) COMMANDS.set(name, check);
}

define(
  'ls dir pwd whoami id uname uptime cal which type stat readlink realpath basename dirname echo true false : ' +
    'nproc arch getconf lscpu lsblk lsusb lspci lsmod modinfo free df du findmnt vmstat iostat mpstat ps pstree pgrep pidof ' +
    'pmap netstat lastb w who users groups printenv tty runlevel locale getenforce sestatus getfacl lsattr namei ' +
    'cat tac nl head tail wc cut tr column cmp comm diff strings grep egrep fgrep zgrep zcat bzcat xzcat jq od hexdump ' +
    'seq sleep rev fold paste expr base64 sha256sum sha1sum sha512sum md5sum cksum sum cd',
  any,
);
define('exit break continue', literal(each(/^\d+$/)));
define('test [', condition);
define('[[', bashCondition);
define('printf', (args) => args[0] !== undefined && !args[0].mayBeOption && !args[0].text.startsWith('-v'));
define('set', literal((args) => args.length > 0 && each(/^([-+][euxo]+|pipefail)$/)(args)));
define('export', literal((args) => args.every((arg) => {
  const match = /^([A-Za-z_]\w*)=(.*)$/s.exec(arg);
  return match !== null && isInertAssignment({ name: match[1]!, value: match[2]! });
})));
define('read', literal((args) => args.length > 0 && args.every((arg) => arg === '-r' || isInertVariable(arg))));
define('ulimit', literal((args) => args.length === 0 || (args.length === 1 && /^-[HS]?[a-zA-Z]$/.test(args[0]!))));

define('command', command);
define('env', env);
define('sudo', sudo);
define('timeout', timeout);
define('xargs', xargs);
define('find', find);
define('awk gawk mawk', awk);
define('sed', sed);
define('date', date);
define('ip', ip);
define('curl', curl);

define('hostname', literal(each(/^(-[aAdfiIsy]+|--(fqdn|short|domain|ip-address|all-ip-addresses|long|alias))$/)));
define('file', visible(without('C', ['compile'])));
define('mount', literal((args) => /^(-l)?( ?-t [\w,.]+)?$/.test(args.join(' '))));
define('sar', visible(without('o')));
define('top', literal((args) => args.some((arg) => /^-[a-zA-Z]*b/.test(arg))));
define('ss', visible(without('KD', ['kill', 'diag'])));
define('lsof', visible(without('D')));
define('last', any);
define('lastlog', visible(without('CS', ['clear', 'set'])));
define('getent', network(() => true));
define('dmesg', literal((args) => options(/^(-[THxkurtLPe]+|-[lf]|--(level|facility|since|until|time-format|color)=.*|--(ctime|human|decode|nopager|kernel|userspace))$/)(args)));
define('journalctl', visible(without('', ['vacuum-size', 'vacuum-time', 'vacuum-files', 'rotate', 'flush', 'sync', 'relinquish-var', 'smart-relinquish-var', 'setup-keys', 'update-catalog', 'cursor-file'])));
define('sort', visible(without('o', ['output', 'compress-program'])));
define('uniq', oneInput('fsw'));
define('xxd', oneInput('lscg'));
define('tree', visible(without('oR', ['output'])));
define('yq', visible(without('is', ['inplace', 'in-place', 'split-exp', 'split-exp-file', 'enable-system-operator', 'security-enable-system-operator'])));
define('less more', visible((args) => options(/^-[NSRFXEMin]+$/)(args) && !args.some((arg) => arg.startsWith('+'))));
define('ping', network(without('f')));
define('dig', network(without('fk')));
define('host traceroute tracepath pg_isready', network(() => true));
// Without a name, nslookup reads queries from stdin.
define('nslookup', network((args) => operands(args).length > 0 && !args.includes('-')));
define('nc', network((args) => /^-[vnuw46]*z[vnu46]*w?$/.test(args[0] ?? '') && options(/^-[zvnuw46]+$/)(args)));
define('wget', network((args) => args.includes('--spider') && options(/^(--spider|-q|-S|--server-response|--quiet|--timeout=\d+|--tries=\d+|-[Tt]\d*)$/)(args)));
define('ifconfig', literal((args) => args.length === 0 || (args.length === 1 && /^(-a|-s|[\w.:@-]+)$/.test(args[0]!))));
define('route', literal(each(/^-[neFCv46]+$/)));
define('arp', literal(options(/^-[anev]+$/)));
define('ethtool', literal((args) => args.length === 1 && !isOption(args[0]!)));
define('nvidia-smi', literal(anyOf(empty, exactly('-L', '-q'))));

define('systemctl', systemctl);
define('service', visible(anyOf(exactly('--status-all'), (args) => args.length === 2 && args[1] === 'status' && !isOption(args[0]!))));
define('timedatectl', literal(anyOf(empty, verbs(['status', 'show', 'list-timezones', 'timesync-status'], /^--no-pager$/, options(/^--(no-pager|value|property=.*)$/)))));
define('hostnamectl', literal(anyOf(empty, exactly('status'))));
define('localectl', literal(anyOf(empty, exactly('status'))));
define('loginctl', literal(anyOf(empty, verbs(['list-sessions', 'list-users', 'list-seats', 'session-status', 'show-session', 'user-status', 'show-user'], /^--no-(pager|legend)$/, without('HM', ['host', 'machine'])))));
define('resolvectl', network(anyOf(empty, verbs(['status', 'query', 'statistics', 'dns', 'domain'], /^--no-pager$/, (args) => args[0] === 'query' || args[0] === 'status' || args.length === 1))));
define('networkctl', literal(anyOf(empty, verbs(['list', 'status'], /^--no-pager$/))));
define('systemd-analyze', literal(anyOf(empty, exactly('time', 'blame', 'critical-chain'))));
define('systemd-detect-virt sensors atq lsns lslocks', literal(empty));
define('chronyc', literal((args) => /^(-n )?(tracking|sources|sourcestats|activity)( -v)?$/.test(args.join(' '))));
define('ntpq', literal(exactly('-p', '-pn', '-np')));
define('sysctl', literal((args) => args.length > 0 && options(/^(-[aAnNe]+|--(all|values|names|pattern))$/)(args) && operands(args).every((arg) => !arg.includes('=')) && !args.includes('-')));

define('git', git);
define('helm', helm);
define('docker podman', container);
define('kubectl', kubectl);
define('mysql mariadb', sqlClient('e', 'NBstAqEr', 'uhPDp', /^--(user|host|port|database|password|batch|skip-column-names|table|silent)(=.*)?$/));
define('psql', sqlClient('c', 'AtqxXw', 'UhpdP', /^--(username|host|port|dbname|tuples-only|no-align|csv|no-psqlrc|expanded|quiet)(=.*)?$/));
define('redis-cli', literal((args) => /^(ping|info( \w+)?|dbsize|lastsave|role)$/i.test(args.join(' '))));

define('crontab', literal((args) => /^(-u [\w.-]+ )?-l( -u [\w.-]+)?$/.test(args.join(' '))));
define('iptables ip6tables', iptables);
define('iptables-save ip6tables-save', literal((args) => /^(-c)?( ?-t \w+)?$/.test(args.join(' '))));
define('nft', literal((args) => !args.some((arg) => /[;{}\n]/.test(arg)) && verbs(['list'], /^-[ansj]+$/)(args) && options(/^-[ansj]+$/)(args)));
define('ufw', literal((args) => /^(status( verbose| numbered)?|version|show [a-z-]+)$/.test(args.join(' '))));
define('firewall-cmd', literal((args) => args.length > 0 && each(/^--(state|version|permanent|zone=[\w-]+|(list|get|query|info)-[\w=:/.-]+)$/)(args)));
define('fail2ban-client', literal((args) => args[0] === 'status' && args.length <= 2));
define('tar', tar);
define('unzip', literal((args) => /^-(l|v|Z|Z1)$/.test(args[0] ?? '') && !args.slice(1).some(isOption)));

define('dpkg', visible((args) => /^(-[lLsSpV]|--(list|listfiles|status|search|print-avail|get-selections|audit|verify|print-architecture))$/.test(args[0] ?? '') && !args.slice(1).some(isOption)));
define('dpkg-query', visible((args) => options(/^(-[lLsSpW]|--(list|listfiles|status|search|show)|(-f|--showformat).*)$/)(args)));
define('apt', visible(allOf(verbs(['list', 'show', 'search', 'policy', 'depends', 'rdepends']), options(/^(--(installed|upgrad(e)?able|all-versions|names-only|full)|-[anq]+)$/))));
define('apt-get', literal((args) =>
  args.some((arg) => /^(-s|--simulate|--dry-run)$/.test(arg)) &&
  options(/^(-s|-y|-V|-q+|--simulate|--dry-run|--no-install-recommends)$/)(args) &&
  /^(upgrade|dist-upgrade|install)$/.test(operands(args)[0] ?? ''),
));
define('apt-cache', visible(allOf(verbs(['policy', 'show', 'search', 'depends', 'rdepends', 'madison', 'showpkg', 'stats', 'pkgnames']), options(/^(--(names-only|full|installed)|-[anq]+)$/))));
define('apt-mark', literal((args) => /^(showhold|showmanual|showauto)$/.test(args[0] ?? '') && args.length === 1));
define('rpm', visible((args) => /^(-q[aicdlfRsv]*|--query)$/.test(args[0] ?? '') && options(/^(-[qaicdlfRsv]+|--(query|all|info|list|last|changelog|whatprovides|requires|provides))$/)(args)));
define('dnf yum', literal(allOf(
  anyOf(verbs(['list', 'info', 'repolist', 'check-update', 'search', 'provides', 'repoquery', 'updateinfo'], /^-[qvC]+$/), (args) => /^history( list)?$/.test(args.join(' '))),
  options(/^(-[qvC]+|--(installed|available|updates|upgrades|enabled|all|security|quiet|cacheonly))$/),
)));
define('pacman', visible((args) => /^-Q/.test(args[0] ?? '') && options(/^-Q[a-z]*$/)(args)));
define('snap', literal((args) => /^(list|info|version|services|changes|connections)$/.test(args[0] ?? '')));
define('pip pip3', literal(allOf(verbs(['list', 'show', 'freeze', 'check']), options(/^--(outdated|user|format=\w+)$/))));

define('nginx', literal(exactly('-t', '-T', '-v', '-V')));
define('apachectl apache2ctl httpd', literal(exactly('-t', '-S', '-v', '-V', '-M', 'configtest')));
define('sshd', literal(exactly('-t', '-T')));
define('zpool', literal(allOf(verbs(['status', 'list', 'get', 'iostat']), without('c'))));
define('zfs', literal(verbs(['list', 'get'])));
define('lvs vgs pvs lvdisplay vgdisplay pvdisplay', visible(without('', ['config', 'commandprofile', 'profile'])));
define('mdadm', literal((args) => /^(--detail|-D|--examine|-E)$/.test(args[0] ?? '') && args.slice(1).every((arg) => arg === '--scan' || !isOption(arg))));
define('smartctl', literal((args) => args.length > 0 && options(/^(-[aAHixcd]|--(all|attributes|health|info|xall|scan|capabilities))$/)(args)));
define('nvme', literal(verbs(['list', 'smart-log', 'list-subsys', 'error-log'])));
define('fdisk', literal((args) => args[0] === '-l' && !args.slice(1).some(isOption)));
define('swapon', literal((args) => args.length > 0 && each(/^(--show(=[\w,]+)?|-s|--summary|--noheadings|--bytes)$/)(args)));
define('blkid', literal((args) => options(/^(-[osp]|-[os]\w+)$/)(args)));
define('dmidecode', literal(without('', ['dump-bin'])));
define('aa-status apparmor_status', literal(each(/^--(enabled|profiled|enforced|complaining|verbose|json|pretty-json)$/)));
define('haproxy', literal((args) => /^(-vv?|-c( -f [^\s-]\S*)+)$/.test(args.join(' '))));
define('postconf', literal(each(/^(-[ndh]+|[a-z][a-z0-9_]*)$/)));
define('certbot', literal(exactly('certificates')));
define('ceph', literal((args) => /^(-s|status|health( detail)?|df|versions|osd (tree|df|stat)|mon stat|pg stat)$/.test(args.join(' '))));
define('supervisorctl', literal((args) => args[0] === 'status'));
define('openssl', openssl);

for (const name of VERSION_ONLY) define(name, literal(exactly('--version')));
define('java', literal(exactly('--version', '-version')));

// --- platform-specific read-only commands --------------------------------

/** Commands that only exist on Linux; treating them as read-only elsewhere is a false proof. */
const LINUX_ONLY = new Set(
  (
    'systemctl timedatectl hostnamectl localectl loginctl resolvectl networkctl systemd-analyze ' +
    'systemd-detect-virt sensors atq lsns lslocks dmesg journalctl getenforce sestatus getfacl ' +
    'lsattr dpkg dpkg-query apt apt-get aa-status apparmor_status apt-cache apt-mark rpm dnf yum pacman snap nvidia-smi dmidecode ' +
    'supervisorctl chronyc ntpq iptables ip6tables iptables-save ip6tables-save nft ufw ' +
    'firewall-cmd fail2ban-client sar iostat mpstat pidof pmap lsblk lscpu lsusb lspci lsmod ' +
    'modinfo free vmstat lastb runlevel namei ip ss ethtool nproc systemd-run'
  ).split(' '),
);

const ESXCLI_WRITE = /^(set|add|remove|create|destroy|update|install|upgrade|apply|start|stop|restart|rename|move|reset|clear|claim|release|mount|unmount|enable|disable)$/;

function esxcliReadOnly(args: string[]): boolean {
  if (args.length === 0) return true;
  if (args.some((arg) => ESXCLI_WRITE.test(arg))) return false;
  return args.some((arg) => /^(get|list|status|show)$/.test(arg));
}

const VIMCMD_READ =
  /^(vmsvc\/(getallvms|get\.summary|get\.filelayout|get\.config)|hostsvc\/(hostsummary|storageinfo|netinfo\.list|datastore\.list)|network\/(vswitch|portgroup)\/list)$/;

const DARWIN_COMMANDS = new Map<string, Check>([
  ['sw_vers', literal((args) => args.every((arg) => /^-(productName|productVersion|buildVersion|productVersionExtra)$/.test(arg)))],
  ['vm_stat', literal(empty)],
  ['system_profiler', visible(() => true)],
  ['pkgutil', literal((args) => /^(--pkgs|--files|--pkg-info|--pkg-info-plist|--pkg-groups)( .+)?$/.test(args.join(' ')))],
  ['diskutil', literal((args) => /^(list|info)( .+)?$/.test(args.join(' ')))],
  ['launchctl', literal((args) => /^(list|print)( .+)?$/.test(args.join(' ')))],
  ['scutil', literal((args) => /^--(get|dnsinfo|dns|proxy)( .+)?$/.test(args.join(' ')))],
  ['mdls', visible(() => true)],
  ['mdfind', visible(() => true)],
  ['plutil', literal((args) => /^-p( .+)?$/.test(args.join(' ')))],
  ['csrutil', literal(exactly('status'))],
  ['spctl', literal(exactly('--status'))],
  ['softwareupdate', literal(exactly('--list'))],
  ['networksetup', literal((args) => /^-get\w+( .+)?$/.test(args.join(' ')))],
  ['log', literal((args) => /^(show|stream)( .+)?$/.test(args.join(' ')))],
  ['shasum', literal((args) => args.length > 0 && !args.some((arg) => arg.startsWith('-')))],
]);

const ESXI_COMMANDS = new Map<string, Check>([
  ['esxcli', literal(esxcliReadOnly)],
  ['vim-cmd', literal((args) => args.length === 1 && VIMCMD_READ.test(args[0]!))],
]);

/** Platform used by nested checks (`find -exec`, `sudo`, `xargs`). */
let currentPlatform: TargetPlatform = 'linux';

// --- entry point -----------------------------------------------------------

function isInertAssignment({ name, value }: { name: string; value: string }): boolean {
  if (hidesSubstitution(value)) return false;
  if (/^(SYSTEMD_PAGER|PAGER)$/.test(name)) return value === '' || value === 'cat';
  return isInertVariable(name) || /^(LC_[A-Z]+|LANG|LANGUAGE|TZ|COLUMNS|LINES|NO_COLOR|SYSTEMD_COLORS)$/.test(name);
}

function isReadOnlyCommand(words: Word[], depth: number): boolean {
  const first = words[0];
  if (!first?.literal || depth > MAX_WRAPPERS) return false;
  const name = first.text.replace(/^\/(usr\/)?s?bin\//, '');
  const args = words.slice(1);
  if (currentPlatform !== 'linux' && LINUX_ONLY.has(name)) return false;
  const platformCommands =
    currentPlatform === 'darwin'
      ? DARWIN_COMMANDS
      : currentPlatform === 'esxi'
        ? ESXI_COMMANDS
        : undefined;
  const check = platformCommands?.get(name) ?? COMMANDS.get(name);
  if (!check) return false;
  return check(args, depth) || (args.length === 1 && args[0]!.literal && args[0]!.text === '--version');
}

/** Whether one parsed command is proven read-only. Assignments and redirections are the caller's concern. */
export function isReadOnlyWords(words: Word[], platform: TargetPlatform): boolean {
  const previousPlatform = currentPlatform;
  currentPlatform = platform;
  try {
    return isReadOnlyCommand(words, 0);
  } finally {
    currentPlatform = previousPlatform;
  }
}

/** Why a command line is not proven read-only, or undefined when it is. */
export function whyNotReadOnly(source: string, platform: TargetPlatform = 'linux'): string | undefined {
  const previousPlatform = currentPlatform;
  currentPlatform = platform;
  try {
    let parsed;
    try {
      parsed = parseShell(source);
    } catch (error) {
      if (error instanceof ShellSyntaxError) return `Shell syntax that opsh cannot analyze: ${error.message}`;
      throw error;
    }
    if (parsed.writes.length > 0) return `Writes to ${display(parsed.writes[0]!)}`;
    for (const { assignments, words } of parsed.commands) {
      const inert = assignments.every(
        (assignment) => isInertAssignment(assignment) || (assignment.name === 'IFS' && words[0]?.text === 'read'),
      );
      if (!inert) return `Sets a variable that can affect other commands: ${assignments.map(({ name }) => name).join(', ')}`;
      if (words.length > 0 && !isReadOnlyCommand(words, 0)) {
        return `Not recognized as read-only: ${display(words.map((word) => word.text).join(' '))}`;
      }
    }
    return undefined;
  } finally {
    currentPlatform = previousPlatform;
  }
}

function display(text: string): string {
  const line = text.replaceAll(UNKNOWN, '…').replace(/\s+/g, ' ');
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}
