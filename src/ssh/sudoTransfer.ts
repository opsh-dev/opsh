import { createHash, randomBytes } from 'node:crypto';
import type { Client as SshClient } from 'ssh2';
import type { SudoAccess } from '../core/types.js';
import { COMMON, READY, startAsRoot, type RootScript } from './sudoFiles.js';
import {
  TransferGuard,
  type ApprovedUpload,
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
info() { stat -c '%s %Y' "$1" 2>/dev/null || stat -f '%z %m' "$1"; }
`;

const STAT_SCRIPT = `${TRANSFER_COMMON}
k=$(kind "$1")
[ "$k" = file ] || { echo "$k"; exit 0; }
i=$(info "$1") || exit 1
echo "file $i"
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
 * Arguments: target, token, size, SHA-256, and the mode of a new file. The
 * script and opsh take turns, so a cancel before "go" changes nothing:
 *
 *   token ->, <- send, content ->, <- stored, go ->, <- ok | replaced
 *
 * The clone keeps the mode, owner, ACL, and security label of a replaced file.
 */
const UPLOAD_SCRIPT = `${TRANSFER_COMMON}
target=$1 token=$2 size=$3 hash=$4 mode=$5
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
found=
while IFS= read -r line; do
  if [ "$line" = "$token" ]; then found=1; break; fi
done
[ -n "$found" ] || exit 1
before=$(state)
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
      return new Error(`${path} is not a regular file`);
    case 'backup':
      return new Error(`refusing to replace non-regular backup ${path}.opsh.bak`);
    case 'changed':
      return new Error(`${path} changed during the upload`);
    case 'incomplete':
      return new Error(`${path} was not replaced: the host did not store the whole file`);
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
    return this.run(STAT_SCRIPT, [path], async (dialog) => parseStat(await dialog.line(), path));
  }

  upload(
    path: string,
    source: AsyncIterable<Buffer>,
    file: ApprovedUpload,
  ): Promise<{ backupPath?: string }> {
    const token = randomBytes(8).toString('hex');
    return this.run(UPLOAD_SCRIPT, [path, token, String(file.size), file.hash, '644'], async (dialog, guard) => {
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

  /** Every script ends with its transfer. */
  close(): void {}
}
