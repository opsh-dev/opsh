import { randomBytes } from 'node:crypto';
import type { Client as SshClient, ClientChannel } from 'ssh2';
import type { SudoAccess } from '../core/types.js';

/**
 * File access through sudo. SFTP always runs as the login user, so a file only
 * root may change is read and replaced by a fixed `sh` script instead. Paths
 * travel as quoted arguments and content over stdin, never as script text.
 */

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * The start of a sudo command line. Without a password, `-n` makes sudo fail
 * instead of asking. With one, `-k` makes sudo ignore a cached login, which
 * would leave the password unread on the command's stdin.
 */
export function sudoPrefix(access: SudoAccess, prompt = ''): string {
  return access.password === undefined ? 'sudo -n' : `sudo -k -S -p ${shellQuote(prompt)}`;
}

/** Printed by every script before anything else, so shell startup output is skipped. */
export const READY = '__OPSH_READY__';
/** Printed by sudo each time it wants a password; a second one means the first was wrong. */
const ASK = '__OPSH_ASK__';
const MAX_STDERR_BYTES = 4_096;

/** `meta` prints mode, uid, gid, and size; mode is decimal and keeps only the permission bits. */
export const COMMON = `
LC_ALL=C; export LC_ALL
echo ${READY}
meta() {
  m=$(stat -c '%a %u %g %s' "$1" 2>/dev/null || stat -f '%Lp %u %g %z' "$1") || return 1
  echo "$(( 0\${m%% *} & 0777 )) \${m#* }"
}
kind() {
  if [ -L "$1" ]; then echo link
  elif [ -f "$1" ]; then echo file
  elif [ -e "$1" ]; then echo other
  else echo missing
  fi
}
`;

const READ_SCRIPT = `${COMMON}
k=$(kind "$1")
[ "$k" = file ] || { echo "$k"; exit 0; }
m=$(meta "$1") || exit 1
echo "file $m"
[ "\${m##* }" -gt "$2" ] || cat "$1"
`;

/**
 * Arguments: target, token, new size, new mode or empty, expected SHA-256 or
 * `-` for a new file, expected "mode uid gid size". Prints one status word.
 *
 * `cp -a` clones the current file first, so the replacement keeps its mode,
 * owner, ACL, and security label; only the content is rewritten.
 */
const WRITE_SCRIPT = `${COMMON}
target=$1 token=$2 size=$3 mode=$4 hash=$5 expected=$6
tmp="$target.opsh.$token.tmp" old="$target.opsh.$token.old" backup="$target.opsh.bak"
trap 'rm -f "$tmp" "$old"' EXIT
trap 'exit 1' HUP INT TERM
sha() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256
  else sha256 -q
  fi <"$1" | cut -c1-64
}
check() {
  k=$(kind "$target")
  case "$k" in link|other) echo "$k"; exit 0;; esac
  if [ "$hash" = - ]; then
    [ "$k" = missing ] || { echo changed; exit 0; }
  else
    [ "$k" = file ] && [ "$(meta "$target")" = "$expected" ] && [ "$(sha "$target")" = "$hash" ] ||
      { echo changed; exit 0; }
  fi
}
found=
while IFS= read -r line; do
  if [ "$line" = "$token" ]; then found=1; break; fi
done
[ -n "$found" ] || { echo incomplete; exit 0; }
check
if [ "$hash" = - ]; then
  umask 077
  ( set -C; cat >"$tmp" ) || exit 1
else
  cp -a "$target" "$tmp" || exit 1
  cat >"$tmp" || exit 1
fi
[ "$(( $(wc -c <"$tmp") ))" -eq "$size" ] || { echo incomplete; exit 0; }
[ -z "$mode" ] || chmod "$mode" "$tmp" || exit 1
if [ "$hash" != - ]; then
  case "$(kind "$backup")" in link|other) echo backup; exit 0;; esac
  cp -a "$target" "$old" && mv -f "$old" "$backup" || exit 1
fi
[ "$(uname)" != Linux ] || sync "$tmp" 2>/dev/null || :
check
mv -f "$tmp" "$target" || exit 1
echo ok
`;

interface ScriptOptions {
  /** Host name used in errors. */
  host: string;
  sudo: SudoAccess;
  timeoutMs: number;
  /** Sent once the script runs, so sudo never reads it as a password. */
  stdin?: Buffer;
  /** Refuse output beyond this size. */
  maxStdoutBytes: number;
}

/** A fixed script running as root. */
export interface RootScript {
  channel: ClientChannel;
  exitCode(): number | null;
  /** Why the script ended without doing its work. */
  failure(): Error;
}

/** Start a fixed script as root and answer sudo's password prompt. The script prints `READY` first. */
export function startAsRoot(
  client: SshClient,
  script: string,
  args: readonly string[],
  options: { host: string; sudo: SudoAccess },
): Promise<RootScript> {
  const { host, sudo } = options;
  const command = `${sudoPrefix(sudo, ASK)} sh -c ${[script, 'opsh', ...args].map(shellQuote).join(' ')}`;
  return new Promise((resolve, reject) => {
    client.exec(command, (error, channel) => {
      if (error) {
        reject(error);
        return;
      }
      let stderr = '';
      let exitCode: number | null = null;
      channel.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < MAX_STDERR_BYTES) stderr += chunk.toString('utf8');
        // End the input instead of letting sudo wait, so one wrong password is one failed login.
        if (stderr.split(ASK).length > 2 && !channel.writableEnded) channel.end();
      });
      channel.on('exit', (code: number | null) => {
        exitCode = code;
      });
      if (sudo.password !== undefined) channel.write(`${sudo.password}\n`);
      resolve({
        channel,
        exitCode: () => exitCode,
        failure: () => {
          const detail = stderr.replaceAll(ASK, '').trim() || `exit status ${exitCode ?? 'unknown'}`;
          return new Error(`opsh: sudo failed on ${host}: ${detail}`);
        },
      });
    });
  });
}

/** Run a fixed script as root and return the bytes it printed after the ready line. */
async function runScript(
  client: SshClient,
  script: string,
  args: readonly string[],
  options: ScriptOptions,
): Promise<Buffer> {
  const { host } = options;
  const { channel, exitCode, failure } = await startAsRoot(client, script, args, options);
  return new Promise((resolve, reject) => {
    const marker = Buffer.from(`${READY}\n`);
    let stdout = Buffer.alloc(0);
    let ready = false;
    let failed = false;
    const fail = (reason: Error): void => {
      failed = true;
      channel.close();
      clearTimeout(timer);
      reject(reason);
    };
    const timer = setTimeout(
      () => fail(new Error(`opsh: file access with sudo timed out on ${host}`)),
      options.timeoutMs,
    );
    channel.on('data', (chunk: Buffer) => {
      stdout = Buffer.concat([stdout, chunk]);
      if (!ready) {
        const at = stdout.indexOf(marker);
        if (at >= 0) {
          ready = true;
          stdout = stdout.subarray(at + marker.length);
          channel.end(options.stdin);
        }
      }
      if (stdout.length > options.maxStdoutBytes) {
        fail(new Error(`opsh: unexpected output from sudo on ${host}`));
      }
    });
    channel.on('error', fail);
    channel.on('close', () => {
      clearTimeout(timer);
      if (failed) return;
      if (ready && exitCode() === 0) resolve(stdout);
      else reject(failure());
    });
  });
}

export interface SudoFile {
  content: string;
  size: number;
  mode: number;
  uid: number;
  gid: number;
}

/** Read a whole text file as root, or return undefined when it does not exist. */
export async function readFileWithSudo(
  client: SshClient,
  path: string,
  options: { host: string; sudo: SudoAccess; maxBytes: number; timeoutMs: number },
): Promise<SudoFile | undefined> {
  const { host, sudo, maxBytes, timeoutMs } = options;
  const output = await runScript(client, READ_SCRIPT, [path, String(maxBytes)], {
    host,
    sudo,
    timeoutMs,
    maxStdoutBytes: maxBytes + 1_024,
  });
  const end = output.indexOf(10);
  const [status, mode, uid, gid, size] = output.subarray(0, end).toString('utf8').split(' ');
  if (status === 'missing') return undefined;
  if (status === 'link') throw new Error(`opsh: refusing to replace symbolic link ${path} on ${host}`);
  if (status !== 'file') throw new Error(`opsh: ${path} on ${host} is not a regular file`);
  if (Number(size) > maxBytes) {
    throw new Error(`existing file is larger than the ${maxBytes}-byte write limit; refusing to overwrite truncated content`);
  }
  const bytes = output.subarray(end + 1);
  if (bytes.length !== Number(size)) throw new Error(`opsh: ${path} changed on ${host} while it was read`);
  const content = bytes.toString('utf8');
  if (!Buffer.from(content, 'utf8').equals(bytes) || content.includes('\0')) {
    throw new Error(`opsh: ${path} on ${host} is not UTF-8 text`);
  }
  return { content, size: bytes.length, mode: Number(mode), uid: Number(uid), gid: Number(gid) };
}

/** Replace a file as root, only while it still matches the version the operator approved. */
export async function writeFileWithSudo(
  client: SshClient,
  path: string,
  content: string,
  options: {
    host: string;
    sudo: SudoAccess;
    mode: number;
    expected: { exists: boolean; size: number; mode: number; uid?: number; gid?: number; hash: string };
    timeoutMs: number;
  },
): Promise<{ backupPath?: string }> {
  const { host, sudo, mode, expected, timeoutMs } = options;
  const token = randomBytes(8).toString('hex');
  const data = Buffer.from(content, 'utf8');
  // An unchanged mode is left alone, so special bits such as setgid survive.
  const newMode = expected.exists && mode === expected.mode ? '' : mode.toString(8);
  const output = await runScript(
    client,
    WRITE_SCRIPT,
    [
      path,
      token,
      String(data.length),
      newMode,
      expected.exists ? expected.hash : '-',
      `${expected.mode} ${expected.uid} ${expected.gid} ${expected.size}`,
    ],
    { host, sudo, timeoutMs, stdin: Buffer.concat([Buffer.from(`${token}\n`), data]), maxStdoutBytes: 1_024 },
  );
  const status = output.toString('utf8').trim();
  switch (status) {
    case 'ok':
      return expected.exists ? { backupPath: `${path}.opsh.bak` } : {};
    case 'changed':
      throw new Error(`opsh: ${path} changed on ${host} during approval`);
    case 'link':
      throw new Error(`opsh: refusing to replace symbolic link ${path} on ${host}`);
    case 'other':
      throw new Error(`opsh: ${path} on ${host} is not a regular file`);
    case 'backup':
      throw new Error(`opsh: refusing to replace non-regular backup ${path}.opsh.bak on ${host}`);
    default:
      throw new Error(`opsh: ${path} was not written on ${host}: the transfer was incomplete`);
  }
}
