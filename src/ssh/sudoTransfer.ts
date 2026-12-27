import { createHash, randomBytes } from 'node:crypto';
import type { Client as SshClient } from 'ssh2';
import type { SudoAccess } from '../core/types.js';
import { isUsableName, tooManyEntries, type FileTree } from '../util/fileTree.js';
import { COMMON, READY, startAsRoot, type RootScript } from './sudoFiles.js';
import {
  TransferGuard,
  type ApprovedUpload,
  type PathKind,
  type RemoteFileStat,
  type TransferLimits,
  type TransferSession,
} from './transfer.js';

/**
 * Transfers as root. Like the text files in `sudoFiles.ts`, content travels over
 * the stdin or stdout of a fixed script and paths are quoted arguments, so
 * nothing is staged where another user of the host could read or change it.
 */

const MAX_LINE_BYTES = 8 * 1024;

const TRANSFER_COMMON = `${COMMON}
info() { stat -c '%s %Y %a' "$1" 2>/dev/null || stat -f '%z %m %Lp' "$1"; }
node() {
  if [ ! -L "$1" ] && [ -d "$1" ]; then echo directory; else kind "$1"; fi
}
token() {
  while IFS= read -r line; do
    [ "$line" != "$1" ] || return 0
  done
  exit 1
}
`;

const STAT_SCRIPT = `${TRANSFER_COMMON}
k=$(node "$1")
[ "$k" = file ] || { echo "$k"; exit 0; }
i=$(info "$1") || exit 1
echo "file $i"
`;

/**
 * Arguments: directory and the number of entries to print. A name with a line
 * break prints broken lines, which the reader drops because they fit no
 * directory listed before them.
 */
const LIST_SCRIPT = `${TRANSFER_COMMON}
k=$(node "$1")
[ "$k" = directory ] || { echo "$k"; exit 0; }
cd "$1" || exit 1
echo list
{ find . -print || echo '!'; } | head -n "$2" | while IFS= read -r p; do
  if [ "$p" = '!' ]; then echo unreadable
  elif [ -L "$p" ]; then echo "link $p"
  elif [ -d "$p" ]; then echo "directory $p"
  elif [ -f "$p" ]; then echo "file $(info "$p") $p"
  else echo "other $p"
  fi
done
echo end
`;

/** Arguments: token. Reads one path per line up to a line with a dot, and prints what each one is. */
const KINDS_SCRIPT = `${TRANSFER_COMMON}
token "$1"
while IFS= read -r p && [ "$p" != . ]; do node "$p"; done
`;

/** Arguments: token. Reads paths in the same way and creates each directory. */
const MKDIR_SCRIPT = `${TRANSFER_COMMON}
token "$1"
umask 022
while IFS= read -r p && [ "$p" != . ]; do mkdir "$p" || exit 1; done
echo ok
`;

/** Arguments: path and approved size. Prints a status line, the content, and the state afterwards. */
const DOWNLOAD_SCRIPT = `${TRANSFER_COMMON}
k=$(kind "$1")
[ "$k" = file ] || { echo "$k"; exit 0; }
i=$(info "$1") || exit 1
[ "\${i%% *}" -ge "$2" ] || { echo shorter; exit 0; }
echo data
[ "$2" -eq 0 ] || head -c "$2" "$1" || exit 1
echo
echo "$(kind "$1") $(info "$1")"
`;

/**
 * Arguments: target, token, size, SHA-256, the mode of a new file, and whether
 * the file must be `missing` or `present`, or `any`. The
 * script and opsh take turns, so a cancel before "go" changes nothing:
 *
 *   token ->, <- send, content ->, <- stored, go ->, <- ok | replaced
 *
 * The clone keeps the mode, owner, ACL, and security label of a replaced file.
 */
const UPLOAD_SCRIPT = `${TRANSFER_COMMON}
target=$1 token=$2 size=$3 hash=$4 mode=$5 expected=$6
tmp="$target.opsh.$token.tmp" old="$target.opsh.$token.old" backup="$target.opsh.bak"
trap 'rm -f "$tmp" "$old"' EXIT
trap 'exit 1' HUP INT TERM PIPE
sha() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256
  else sha256 -q
  fi | cut -c1-64
}
state() {
  k=$(kind "$target")
  [ "$k" != file ] || k="file $(stat -c '%i %Y %s %a %u %g' "$target" 2>/dev/null ||
    stat -f '%i %m %z %Lp %u %g' "$target")"
  echo "$k"
}
token "$token"
before=$(state)
case "$expected $before" in
  'missing file '*) echo created; exit 0;;
  'present missing') echo removed; exit 0;;
esac
case "$before" in
  link|other) echo "$before"; exit 0;;
  missing)
    umask 077
    ( set -C; : >"$tmp" ) || exit 1
    ;;
  *)
    case "$(kind "$backup")" in link|other) echo backup; exit 0;; esac
    cp -a --attributes-only "$target" "$tmp" 2>/dev/null ||
      { rm -f "$tmp"; cp -a "$target" "$tmp"; } || exit 1
    ;;
esac
echo send
sum=$(head -c "$size" | tee "$tmp" | sha)
[ "$(( $(wc -c <"$tmp") ))" -eq "$size" ] && [ "$sum" = "$hash" ] || { echo incomplete; exit 0; }
[ "$before" != missing ] || chmod "$mode" "$tmp" || exit 1
[ "$(uname)" != Linux ] || sync "$tmp" 2>/dev/null || :
[ "$before" = missing ] || ln "$target" "$old" 2>/dev/null || cp -a "$target" "$old" || exit 1
echo stored
IFS= read -r line && [ "$line" = go ] || exit 1
[ "$(state)" = "$before" ] || { echo changed; exit 0; }
if [ "$before" = missing ]; then
  mv -f "$tmp" "$target" || exit 1
  echo ok
else
  mv -f "$old" "$backup" && mv -f "$tmp" "$target" || exit 1
  echo replaced
fi
`;

/** One running script, read and written in turns. */
class Dialog {
  private buffered: Buffer = Buffer.alloc(0);
  private readonly output: AsyncIterator<Buffer>;
  private readonly exited: Promise<void>;
  private readonly closed: Promise<void>;

  private constructor(private readonly script: RootScript) {
    const { channel } = script;
    this.exited = new Promise((resolve) => channel.once('exit', () => resolve()).once('close', () => resolve()));
    this.closed = new Promise((resolve) => channel.once('close', () => resolve()));
    channel.on('error', () => {});
    this.output = channel[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  }

  /** Start a script and wait until it runs, so sudo has read the password before anything else is sent. */
  static async open(script: RootScript, guard: TransferGuard): Promise<Dialog> {
    const dialog = new Dialog(script);
    while ((await dialog.line()) !== READY) guard.check();
    return dialog;
  }

  private async fill(): Promise<void> {
    const next = await this.output.next();
    if (next.done) {
      await this.closed;
      throw this.script.failure();
    }
    this.buffered = this.buffered.length === 0 ? next.value : Buffer.concat([this.buffered, next.value]);
  }

  async line(): Promise<string> {
    for (;;) {
      const end = this.buffered.indexOf(10);
      if (end >= 0) {
        const line = this.buffered.subarray(0, end).toString('utf8');
        this.buffered = this.buffered.subarray(end + 1);
        return line;
      }
      if (this.buffered.length > MAX_LINE_BYTES) throw new Error('unexpected output from sudo');
      await this.fill();
    }
  }

  /** The next `size` bytes, as they arrive. */
  async *bytes(size: number): AsyncGenerator<Buffer> {
    for (let left = size; left > 0; ) {
      if (this.buffered.length === 0) await this.fill();
      const chunk = this.buffered.subarray(0, left);
      this.buffered = this.buffered.subarray(chunk.length);
      left -= chunk.length;
      yield chunk;
    }
  }

  /** Resolves when the connection accepted the data, or fails when the script is gone. */
  async write(data: Buffer | string): Promise<void> {
    const sent = new Promise<boolean>((resolve) => this.script.channel.write(data, () => resolve(true)));
    if (await Promise.race([sent, this.exited.then(() => false)])) return;
    throw this.script.failure();
  }

  close(): void {
    this.script.channel.close();
  }
}

function statusError(status: string, path: string): Error {
  switch (status) {
    case 'missing':
      return new Error(`No such file: ${path}`);
    case 'link':
      return new Error(`refusing to follow or replace symbolic link ${path} with sudo`);
    case 'other':
    case 'directory':
      return new Error(`${path} is not a regular file`);
    case 'backup':
      return new Error(`refusing to replace non-regular backup ${path}.opsh.bak`);
    case 'changed':
      return new Error(`${path} changed during the upload`);
    case 'incomplete':
      return new Error(`${path} was not replaced: the host did not store the whole file`);
    case 'created':
    case 'removed':
      return new Error(`${path} was ${status} during approval`);
    case 'shorter':
      return new Error(`${path} became shorter during approval`);
    default:
      return new Error('unexpected output from sudo');
  }
}

function parseStat(line: string, path: string): RemoteFileStat {
  const [status, size, mtime] = line.split(' ');
  if (status !== 'file') throw statusError(status!, path);
  return { size: Number(size), mtimeMs: Number(mtime) * 1000 };
}

/** Transfers as root. */
export class SudoTransfers implements TransferSession {
  /** Each file is a channel of its own, and sshd allows 10 per connection by default. */
  readonly filesAtOnce = 4;

  constructor(
    private readonly client: SshClient,
    private readonly host: string,
    private readonly sudo: SudoAccess,
    private readonly limits: TransferLimits,
  ) {}

  /** Run one script and end it with the work, whatever happens. */
  private async run<T>(
    script: string,
    args: readonly string[],
    work: (dialog: Dialog, guard: TransferGuard) => Promise<T>,
  ): Promise<T> {
    const guard = new TransferGuard(this.limits);
    let ended = false;
    let root: RootScript | undefined;
    try {
      return await guard.run(
        (async () => {
          root = await startAsRoot(this.client, script, args, { host: this.host, sudo: this.sudo });
          // The channel can open after a cancel or stall.
          if (ended) root.channel.close();
          return work(await Dialog.open(root, guard), guard);
        })(),
      );
    } finally {
      ended = true;
      root?.channel.close();
    }
  }

  stat(path: string): Promise<RemoteFileStat> {
    return this.run(STAT_SCRIPT, [path], async (dialog) => {
      const line = await dialog.line();
      return line === 'directory' ? { size: 0, mtimeMs: 0, directory: true } : parseStat(line, path);
    });
  }

  upload(
    path: string,
    source: AsyncIterable<Buffer>,
    file: ApprovedUpload,
  ): Promise<{ backupPath?: string }> {
    const token = randomBytes(8).toString('hex');
    const expected = file.replaces === undefined ? 'any' : file.replaces ? 'present' : 'missing';
    const args = [path, token, String(file.size), file.hash, (file.mode ?? 0o644).toString(8), expected];
    return this.run(UPLOAD_SCRIPT, args, async (dialog, guard) => {
      const expect = async (...accepted: string[]): Promise<string> => {
        const status = await dialog.line();
        if (!accepted.includes(status)) throw statusError(status, path);
        guard.progress();
        return status;
      };
      await dialog.write(`${token}\n`);
      await expect('send');
      const hash = createHash('sha256');
      let size = 0;
      for await (const chunk of source) {
        guard.check();
        size += chunk.length;
        if (size > file.size) break;
        hash.update(chunk);
        await dialog.write(chunk);
        guard.progress();
        file.onProgress?.(chunk.length);
      }
      if (size !== file.size || hash.digest('hex') !== file.hash) {
        throw new Error('the local file changed after it was approved');
      }
      await expect('stored');
      guard.commit();
      await dialog.write('go\n');
      const replaced = (await expect('ok', 'replaced')) === 'replaced';
      return replaced ? { backupPath: `${path}.opsh.bak` } : {};
    });
  }

  download(
    path: string,
    approved: RemoteFileStat,
    write: (chunk: Buffer) => Promise<void>,
    onProgress?: (bytes: number) => void,
  ): Promise<{ changed: boolean }> {
    return this.run(DOWNLOAD_SCRIPT, [path, String(approved.size)], async (dialog, guard) => {
      const status = await dialog.line();
      if (status !== 'data') throw statusError(status, path);
      for await (const chunk of dialog.bytes(approved.size)) {
        await write(chunk);
        guard.check();
        guard.progress();
        onProgress?.(chunk.length);
      }
      // A file that shrank while it was read leaves the closing lines out of place.
      if ((await dialog.line()) !== '') throw new Error(`${path} changed while it was read`);
      const after = parseStat(await dialog.line(), path);
      return { changed: after.size !== approved.size || after.mtimeMs !== approved.mtimeMs };
    });
  }

  list(path: string, maxEntries: number): Promise<FileTree<RemoteFileStat>> {
    // One line more for the directory itself, and one to notice that there is more.
    // Every line counts, so odd names cannot hide that the list was cut.
    return this.run(LIST_SCRIPT, [path, String(maxEntries + 2)], async (dialog, guard) => {
      const status = await dialog.line();
      if (status !== 'list') throw statusError(status, path);
      const tree: FileTree<RemoteFileStat> = { directories: [], files: [], skipped: 0 };
      const directories = new Set(['']);
      const seen = new Set<string>();
      let entries = 0;
      if ((await dialog.line()) !== 'directory .') throw statusError('', path);
      for (let line = await dialog.line(); line !== 'end'; line = await dialog.line()) {
        guard.check();
        guard.progress();
        if (line === 'unreadable') throw new Error(`${path} could not be read completely`);
        if (++entries > maxEntries) throw tooManyEntries(path, maxEntries);
        const match = /^(?:(directory|link|other)|file (\d+) (\d+) (\d+)) \.\/(.+)$/.exec(line);
        const names = match?.[5]!.split('/') ?? [];
        const parent = names.slice(0, -1).join('/');
        const kind = match && (match[1] ?? 'file');
        if (
          (kind !== 'file' && kind !== 'directory') ||
          !names.every(isUsableName) ||
          !directories.has(parent) ||
          seen.has(names.join('/'))
        ) {
          tree.skipped++;
          continue;
        }
        const name = names.join('/');
        seen.add(name);
        if (kind === 'directory') {
          directories.add(name);
          tree.directories.push(name);
        } else {
          tree.files.push({
            path: name,
            size: Number(match![2]),
            mtimeMs: Number(match![3]) * 1000,
            executable: (Number.parseInt(match![4]!, 8) & 0o100) !== 0,
          });
        }
      }
      return tree;
    });
  }

  /** Send paths to a script that reads one per line. */
  private async sendPaths(dialog: Dialog, token: string, paths: readonly string[]): Promise<void> {
    if (paths.some((path) => !path.startsWith('/') || path.includes('\n'))) {
      throw new Error('paths must be absolute and must not contain line breaks');
    }
    await dialog.write([token, ...paths, '.', ''].join('\n'));
  }

  kinds(paths: readonly string[]): Promise<PathKind[]> {
    const token = randomBytes(8).toString('hex');
    return this.run(KINDS_SCRIPT, [token], async (dialog, guard) => {
      await this.sendPaths(dialog, token, paths);
      const kinds: PathKind[] = [];
      while (kinds.length < paths.length) {
        kinds.push((await dialog.line()) as PathKind);
        guard.progress();
      }
      return kinds;
    });
  }

  async makeDirectories(paths: readonly string[]): Promise<void> {
    const token = randomBytes(8).toString('hex');
    await this.run(MKDIR_SCRIPT, [token], async (dialog) => {
      await this.sendPaths(dialog, token, paths);
      if ((await dialog.line()) !== 'ok') throw new Error('unexpected output from sudo');
    });
  }

  /** Every script ends with its transfer. */
  close(): void {}
}
