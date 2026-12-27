import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { PromptMention } from './types.js';
import { UserError } from '../util/errors.js';
import { isUsableName, tooManyEntries, type FileTree } from '../util/fileTree.js';

/** Directories that make a file picker slow and are rarely useful as context. */
const IGNORED_DIRECTORIES = new Set(['.git', '.opsh', 'node_modules', 'dist', 'build', '.cache']);
const MAX_LIST_ENTRIES = 2_000;
const MAX_TREE_ENTRIES = 10_000;
const MAX_TREE_DEPTH = 12;
const TREE_CACHE_MS = 5_000;

/** Prose punctuation that commonly follows an `@path` token. */
const TRAILING_MENTION_PUNCTUATION = /[,.;:!?)\]}>'"`]+$/;

export interface WorkspaceEntry {
  name: string;
  /** Path relative to the browsed directory, using `/` separators. */
  path: string;
  type: 'file' | 'directory';
  size?: number;
}

export interface WorkspaceFile {
  path: string;
  content: string;
  size: number;
  mode: number;
  mtimeMs?: number;
  truncated: boolean;
  hash: string;
}

export interface WorkspaceWriteResult {
  path: string;
  size: number;
  mode: number;
  backupPath?: string;
}

function within(base: string, target: string): boolean {
  const relative = path.relative(base, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** The text in `bytes`, or undefined when they are not UTF-8 text. */
function decodeText(bytes: Buffer): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * A local directory tree the agent may inspect. The launch root is the only
 * workspace; `active` exists for the `@` picker to browse a descendant without
 * changing that scope. Every operation canonicalizes through `realpath`, so a
 * workspace symlink cannot escape it.
 */
export class Workspace {
  readonly root: string;
  readonly active: string;
  private treeCache?: { at: number; entries: WorkspaceEntry[] };

  constructor(root: string, active: string = root) {
    this.root = path.resolve(root);
    this.active = path.resolve(active);
    if (!within(this.root, this.active)) {
      throw new UserError('opsh: workspace must stay inside the launch directory');
    }
  }

  /** Path relative to the browsed directory, using `/` separators. */
  relative(target: string): string {
    const relative = path.relative(this.active, path.resolve(target)).split(path.sep).join('/');
    return relative || '.';
  }

  /** Resolve a workspace-relative path and reject lexical escapes. */
  resolve(input: string): string {
    const target = path.resolve(this.active, input || '.');
    if (!within(this.active, target)) {
      throw new UserError(`opsh: path is outside the workspace: ${input}`);
    }
    return target;
  }

  /** Canonical directory for this workspace, with symlinks resolved. */
  private async realActive(): Promise<string> {
    try {
      return await fsp.realpath(this.active);
    } catch {
      throw new UserError(`opsh: workspace does not exist: ${this.active}`);
    }
  }

  async list(input = '', options: { includeFiles?: boolean } = {}): Promise<WorkspaceEntry[]> {
    const target = this.resolve(input);
    const base = await this.realActive();
    let real: string;
    try {
      real = await fsp.realpath(target);
    } catch {
      throw new UserError(`opsh: path does not exist: ${input || this.active}`);
    }
    if (!within(base, real)) throw new UserError(`opsh: path escapes the workspace: ${input}`);
    const stat = await fsp.stat(real);
    if (!stat.isDirectory()) throw new UserError(`opsh: not a directory: ${input}`);

    const entries: WorkspaceEntry[] = [];
    for (const entry of await fsp.readdir(real, { withFileTypes: true })) {
      if (entries.length >= MAX_LIST_ENTRIES) break;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory() && IGNORED_DIRECTORIES.has(entry.name)) continue;
      if (!entry.isDirectory() && !entry.isFile()) continue;
      if (!options.includeFiles && !entry.isDirectory()) continue;
      const full = path.join(real, entry.name);
      entries.push({
        name: entry.name,
        path: this.relative(full),
        type: entry.isDirectory() ? 'directory' : 'file',
        ...(entry.isFile() ? { size: (await fsp.stat(full)).size } : {}),
      });
    }
    return entries.sort((a, b) =>
      a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1,
    );
  }

  /**
   * Bounded recursive index for the `@` mention picker. The launch tree is
   * walked breadth-first, skipping symlinks and ignored directories. Results
   * are cached briefly so typing does not rescan on every keystroke.
   */
  listTreeSync(options: { fresh?: boolean } = {}): WorkspaceEntry[] {
    const now = Date.now();
    if (!options.fresh && this.treeCache && now - this.treeCache.at < TREE_CACHE_MS) {
      return this.treeCache.entries;
    }
    const entries: WorkspaceEntry[] = [];
    let base: string;
    try {
      base = fs.realpathSync(this.active);
    } catch {
      return [];
    }
    const pending: Array<{ dir: string; depth: number }> = [{ dir: base, depth: 0 }];
    const seen = new Set<string>([base]);
    for (let cursor = 0; cursor < pending.length && entries.length < MAX_TREE_ENTRIES; cursor += 1) {
      const current = pending[cursor]!;
      let children: fs.Dirent[];
      try {
        children = fs.readdirSync(current.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of children) {
        if (entries.length >= MAX_TREE_ENTRIES) break;
        if (entry.isSymbolicLink()) continue;
        if (entry.name.startsWith('.')) continue;
        if (entry.isDirectory() && IGNORED_DIRECTORIES.has(entry.name)) continue;
        if (!entry.isDirectory() && !entry.isFile()) continue;
        const full = path.join(current.dir, entry.name);
        const relative = path.relative(base, full).split(path.sep).join('/');
        entries.push({
          name: entry.name,
          path: relative,
          type: entry.isDirectory() ? 'directory' : 'file',
        });
        if (!entry.isDirectory() || current.depth >= MAX_TREE_DEPTH) continue;
        let real: string;
        try {
          real = fs.realpathSync(full);
        } catch {
          continue;
        }
        if (!within(base, real) || seen.has(real)) continue;
        seen.add(real);
        pending.push({ dir: full, depth: current.depth + 1 });
      }
    }
    this.treeCache = { at: now, entries };
    return entries;
  }

  /**
   * Resolve `@path` tokens in a prompt to existing workspace entries. Results
   * keep their first-appearance order and are deduplicated by relative path.
   */
  mentionsInPromptSync(prompt: string): PromptMention[] {
    let base: string;
    try {
      base = fs.realpathSync(this.active);
    } catch {
      return [];
    }
    const found = new Map<string, PromptMention>();
    for (const match of prompt.matchAll(/(^|\s)@([^\s]+)/g)) {
      const raw = match[2]!;
      const trimmed = raw.replace(TRAILING_MENTION_PUNCTUATION, '');
      const mention =
        this.mentionForToken(raw, base) ??
        (trimmed && trimmed !== raw ? this.mentionForToken(trimmed, base) : undefined);
      if (mention) found.set(mention.path, mention);
    }
    return [...found.values()];
  }

  private mentionForToken(token: string, base: string): PromptMention | undefined {
    let target: string;
    try {
      target = this.resolve(token);
    } catch {
      return undefined;
    }
    let real: string;
    let stat: fs.Stats;
    try {
      real = fs.realpathSync(target);
      if (!within(base, real)) return undefined;
      stat = fs.statSync(real);
    } catch {
      return undefined;
    }
    if (!stat.isFile() && !stat.isDirectory()) return undefined;
    const relative = path.relative(base, real).split(path.sep).join('/');
    if (!relative || relative.startsWith('..')) return undefined;
    return {
      path: relative,
      type: stat.isDirectory() ? 'directory' : 'file',
    };
  }

  async read(input: string, maxBytes: number, offset = 0): Promise<WorkspaceFile> {
    const target = this.resolve(input);
    const base = await this.realActive();
    const real = await fsp.realpath(target);
    if (!within(base, real)) throw new UserError(`opsh: path escapes the workspace: ${input}`);
    const stat = await fsp.stat(real);
    if (!stat.isFile()) throw new UserError(`opsh: not a regular file: ${input}`);
    const start = Math.max(0, Math.floor(offset));
    const handle = await fsp.open(real, 'r');
    try {
      const length = Math.min(Math.max(0, stat.size - start), Math.max(0, maxBytes));
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, start);
      const content = buffer.toString('utf8');
      return {
        path: this.relative(real),
        content,
        size: stat.size,
        mode: stat.mode & 0o777,
        ...(stat.mtimeMs ? { mtimeMs: stat.mtimeMs } : {}),
        truncated: start + length < stat.size,
        hash: hashText(content),
      };
    } finally {
      await handle.close();
    }
  }

  /** Read the whole file as UTF-8, rejecting binary-looking content. */
  async readText(input: string, maxBytes = 1_048_576): Promise<WorkspaceFile> {
    const file = await this.read(input, maxBytes);
    if (file.truncated) throw new UserError(`opsh: file is larger than ${maxBytes} bytes: ${input}`);
    if (file.content.includes('\u0000')) {
      throw new UserError(`opsh: binary files are not supported for local text tools: ${input}`);
    }
    return file;
  }

  /** Real path and metadata of a regular file inside the workspace. */
  private async regularFile(input: string): Promise<{ real: string; stat: fs.Stats }> {
    const base = await this.realActive();
    const real = await fsp.realpath(this.resolve(input));
    if (!within(base, real)) throw new UserError(`opsh: path escapes the workspace: ${input}`);
    const stat = await fsp.stat(real);
    if (!stat.isFile()) throw new UserError(`opsh: not a regular file: ${input}`);
    return { real, stat };
  }

  /** The bytes of a workspace file in order, in chunks of at most `chunkBytes`. */
  async *stream(input: string, chunkBytes: number): AsyncGenerator<Buffer> {
    const { real } = await this.regularFile(input);
    yield* fs.createReadStream(real, { highWaterMark: chunkBytes }) as AsyncIterable<Buffer>;
  }

  /** Size and SHA-256 of a file's bytes, and its content when it is a text of at most `textBytes`. */
  async inspect(
    input: string,
    limits: { maxBytes?: number; textBytes?: number } = {},
  ): Promise<{ size: number; hash: string; text?: string }> {
    const { stat } = await this.regularFile(input);
    const { maxBytes = Infinity, textBytes = 0 } = limits;
    if (stat.size > maxBytes) throw new UserError(`opsh: file is larger than ${maxBytes} bytes: ${input}`);
    const hash = createHash('sha256');
    const head: Buffer[] = [];
    let size = 0;
    for await (const chunk of this.stream(input, 1024 * 1024)) {
      size += chunk.length;
      if (size > maxBytes) throw new UserError(`opsh: file is larger than ${maxBytes} bytes: ${input}`);
      hash.update(chunk);
      if (size <= textBytes) head.push(chunk);
    }
    const text = size > 0 && size <= textBytes ? decodeText(Buffer.concat(head)) : undefined;
    return { size, hash: hash.digest('hex'), ...(text !== undefined ? { text } : {}) };
  }

  /** Whether the path is a directory inside the workspace. A missing path is not. */
  async isDirectory(input: string): Promise<boolean> {
    const base = await this.realActive();
    try {
      const real = await fsp.realpath(this.resolve(input));
      return within(base, real) && (await fsp.stat(real)).isDirectory();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  /** Everything below a directory. Links are not followed. */
  async tree(input: string, maxEntries: number): Promise<FileTree<{ size: number }>> {
    const base = await this.realActive();
    const root = await fsp.realpath(this.resolve(input));
    if (!within(base, root)) throw new UserError(`opsh: path escapes the workspace: ${input}`);
    const tree: FileTree<{ size: number }> = { directories: [], files: [], skipped: 0 };
    let entries = 0;
    const read = async (directory: string): Promise<void> => {
      const found = await fsp.readdir(path.join(root, directory), { withFileTypes: true });
      for (const entry of found.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (++entries > maxEntries) throw tooManyEntries(input, maxEntries);
        const name = directory ? `${directory}/${entry.name}` : entry.name;
        if (!isUsableName(entry.name)) tree.skipped++;
        else if (entry.isDirectory()) {
          tree.directories.push(name);
          await read(name);
        } else if (entry.isFile()) {
          const stat = await fsp.lstat(path.join(root, name));
          tree.files.push({
            path: name,
            size: stat.size,
            executable: process.platform !== 'win32' && (stat.mode & 0o100) !== 0,
          });
        } else tree.skipped++;
      }
    };
    await read('');
    return tree;
  }

  /**
   * Fill a file from a stream. `fill` writes to a temporary file, which only
   * replaces the target when `fill` succeeds and the target is still what
   * `expected` describes. A replaced file keeps its mode and stays available as
   * `.opsh.bak`; `newMode` applies to a new file.
   */
  async receive(
    input: string,
    expected: { exists: boolean; hash?: string },
    fill: (write: (chunk: Buffer) => Promise<void>) => Promise<void>,
    newMode = 0o644,
  ): Promise<{ path: string; size: number; hash: string; backupPath?: string }> {
    const { target, parent, previous } = await this.writeTarget(input);
    const mode = previous ? previous.mode & 0o777 : newMode;
    const temp = path.join(parent, `.opsh-${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
    const hash = createHash('sha256');
    let size = 0;
    try {
      const handle = await fsp.open(temp, 'wx', mode);
      try {
        await fill(async (chunk) => {
          hash.update(chunk);
          size += chunk.length;
          await handle.writeFile(chunk);
        });
      } finally {
        await handle.close();
      }
      await fsp.chmod(temp, mode).catch(() => {});
      const now = await this.writeTarget(input);
      const unchanged =
        now.parent === parent &&
        Boolean(now.previous) === expected.exists &&
        (!now.previous || (await this.inspect(input)).hash === expected.hash);
      if (!unchanged) throw new UserError(`opsh: ${input} changed during the transfer`);
      const backupPath = `${target}.opsh.bak`;
      if (now.previous) {
        await fsp.copyFile(target, backupPath);
        await fsp.chmod(backupPath, now.previous.mode & 0o777).catch(() => {});
      }
      await fsp.rename(temp, target);
      return {
        path: this.relative(target),
        size,
        hash: hash.digest('hex'),
        ...(now.previous ? { backupPath: this.relative(backupPath) } : {}),
      };
    } finally {
      await fsp.unlink(temp).catch(() => {});
    }
  }

  /** Where a write lands: contained, in an existing directory, and never over a link or special file. */
  private async writeTarget(
    input: string,
  ): Promise<{ target: string; parent: string; previous: fs.Stats | undefined }> {
    const target = this.resolve(input);
    const base = await this.realActive();
    const parent = path.dirname(target);
    let realParent: string;
    try {
      realParent = await fsp.realpath(parent);
    } catch {
      throw new UserError(
        `opsh: cannot write ${input}: parent directory ${path.dirname(input)} does not exist or is inaccessible`,
      );
    }
    if (!within(base, realParent)) throw new UserError(`opsh: path escapes the workspace: ${input}`);
    let previous: fs.Stats | undefined;
    try {
      previous = await fsp.lstat(target);
    } catch {
      // A new file is allowed.
    }
    if (previous?.isSymbolicLink()) {
      throw new UserError(`opsh: refusing to replace symbolic link: ${input}`);
    }
    if (previous && !previous.isFile()) {
      throw new UserError(`opsh: not a regular file: ${input}`);
    }
    return { target, parent: realParent, previous };
  }

  async writeAtomic(
    input: string,
    content: string,
    options: {
      mode?: number;
      backup?: boolean;
      /** Verify the file still matches what the operator approved. */
      expected?: { exists: boolean; hash: string };
    } = {},
  ): Promise<WorkspaceWriteResult> {
    const { target, parent: realParent, previous } = await this.writeTarget(input);
    if (options.expected) {
      if (Boolean(previous) !== options.expected.exists) {
        throw new UserError(`opsh: ${input} changed during approval`);
      }
      if (previous) {
        const current = await this.read(input, 1_048_576);
        if (current.hash !== options.expected.hash) {
          throw new UserError(`opsh: ${input} changed during approval`);
        }
      }
    }
    const mode = options.mode ?? (previous ? previous.mode & 0o777 : 0o644);
    const backupMode = previous ? previous.mode & 0o777 : mode;
    const token = `${process.pid}.${randomBytes(4).toString('hex')}`;
    const temp = path.join(realParent, `.opsh-${token}.tmp`);
    const backupPath = `${target}.opsh.bak`;
    let backup: string | undefined;
    try {
      if (previous && options.backup !== false) {
        await fsp.copyFile(target, backupPath);
        await fsp.chmod(backupPath, backupMode).catch(() => {});
        backup = backupPath;
      }
      await fsp.writeFile(temp, content, { mode });
      await fsp.chmod(temp, mode).catch(() => {});
      await fsp.rename(temp, target);
      return {
        path: this.relative(target),
        size: Buffer.byteLength(content, 'utf8'),
        mode,
        ...(backup ? { backupPath: this.relative(backup) } : {}),
      };
    } finally {
      await fsp.unlink(temp).catch(() => {});
    }
  }

  /**
   * Remove a workspace entry by moving it into `.opsh/trash`, so a mistaken
   * deletion is recoverable. Directories need an explicit recursive flag.
   */
  async remove(
    input: string,
    options: { recursive?: boolean } = {},
  ): Promise<{
    path: string;
    type: 'file' | 'directory';
    size: number;
    trashPath: string;
  }> {
    const target = this.resolve(input);
    const base = await this.realActive();
    let stat: fs.Stats;
    try {
      stat = await fsp.lstat(target);
    } catch {
      throw new UserError(`opsh: path does not exist: ${input}`);
    }
    if (stat.isSymbolicLink()) {
      throw new UserError(`opsh: refusing to delete symbolic link: ${input}`);
    }
    if (!stat.isFile() && !stat.isDirectory()) {
      throw new UserError(`opsh: not a regular file or directory: ${input}`);
    }
    const real = await fsp.realpath(target);
    if (!within(base, real)) throw new UserError(`opsh: path escapes the workspace: ${input}`);
    if (real === base) throw new UserError('opsh: refusing to delete the workspace root');
    const trashRoot = path.join(base, '.opsh', 'trash');
    if (real === path.join(base, '.opsh') || real === trashRoot) {
      throw new UserError('opsh: refusing to delete the workspace trash directory');
    }
    if (stat.isDirectory() && options.recursive !== true) {
      throw new UserError(`opsh: directory requires recursive: true: ${input}`);
    }
    const opshDir = path.join(base, '.opsh');
    try {
      const opshStat = await fsp.lstat(opshDir);
      if (opshStat.isSymbolicLink()) {
        throw new UserError('opsh: refusing to use a symbolic link for the workspace trash directory');
      }
      if (!opshStat.isDirectory()) {
        throw new UserError('opsh: the workspace .opsh entry is not a directory');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await fsp.mkdir(trashRoot, { recursive: true });
    const realTrash = await fsp.realpath(trashRoot);
    if (!within(base, realTrash)) {
      throw new UserError('opsh: the workspace trash directory escapes the workspace');
    }
    const trashPath = path.join(
      trashRoot,
      `${Date.now()}-${randomBytes(4).toString('hex')}-${path.basename(target) || 'entry'}`,
    );
    await fsp.rename(target, trashPath);
    return {
      path: this.relative(target),
      type: stat.isDirectory() ? 'directory' : 'file',
      size: stat.size,
      trashPath: path.relative(this.root, trashPath).split(path.sep).join('/'),
    };
  }

  /** Create a workspace directory, optionally with missing parents. */
  async mkdir(input: string, options: { recursive?: boolean } = {}): Promise<{ path: string }> {
    const target = this.resolve(input);
    const base = await this.realActive();
    const recursive = options.recursive !== false;
    let existing: fs.Stats | undefined;
    try {
      existing = await fsp.lstat(target);
    } catch {
      // A new directory is allowed.
    }
    if (existing?.isSymbolicLink()) {
      throw new UserError(`opsh: refusing to create over symbolic link: ${input}`);
    }
    if (existing && !existing.isDirectory()) {
      throw new UserError(`opsh: not a directory: ${input}`);
    }
    if (existing?.isDirectory()) {
      const real = await fsp.realpath(target);
      if (!within(base, real)) throw new UserError(`opsh: path escapes the workspace: ${input}`);
      return { path: this.relative(target) };
    }

    // Canonicalize the nearest existing ancestor so a symlinked parent cannot
    // make `mkdir -p` escape the workspace.
    let ancestor = path.dirname(target);
    for (;;) {
      try {
        const real = await fsp.realpath(ancestor);
        if (!within(base, real)) throw new UserError(`opsh: path escapes the workspace: ${input}`);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        const parent = path.dirname(ancestor);
        if (parent === ancestor) throw new UserError(`opsh: path does not exist: ${input}`);
        ancestor = parent;
      }
    }
    await fsp.mkdir(target, { recursive });
    const real = await fsp.realpath(target);
    if (!within(base, real)) {
      await fsp.rm(target, { recursive: true, force: true }).catch(() => undefined);
      throw new UserError(`opsh: path escapes the workspace: ${input}`);
    }
    return { path: this.relative(target) };
  }

  /** Move or rename one workspace entry. Existing destinations are refused. */
  async move(
    from: string,
    to: string,
    options: { overwrite?: boolean } = {},
  ): Promise<{ from: string; to: string; type: 'file' | 'directory' }> {
    const source = this.resolve(from);
    const destination = this.resolve(to);
    const base = await this.realActive();
    const realSource = await fsp.realpath(source);
    if (!within(base, realSource)) throw new UserError(`opsh: path escapes the workspace: ${from}`);
    if (realSource === base) throw new UserError('opsh: refusing to move the workspace root');
    const sourceStat = await fsp.lstat(source);
    if (sourceStat.isSymbolicLink()) {
      throw new UserError(`opsh: refusing to move symbolic link: ${from}`);
    }
    if (!sourceStat.isFile() && !sourceStat.isDirectory()) {
      throw new UserError(`opsh: not a regular file or directory: ${from}`);
    }
    const parent = path.dirname(destination);
    const realParent = await fsp.realpath(parent).catch(() => {
      throw new UserError(
        `opsh: cannot move ${from}: parent directory ${path.dirname(to)} does not exist or is inaccessible`,
      );
    });
    if (!within(base, realParent)) throw new UserError(`opsh: path escapes the workspace: ${to}`);
    let destinationStat: fs.Stats | undefined;
    try {
      destinationStat = await fsp.lstat(destination);
    } catch {
      // A new destination is allowed.
    }
    if (destinationStat?.isSymbolicLink()) {
      throw new UserError(`opsh: refusing to replace symbolic link: ${to}`);
    }
    if (destinationStat && options.overwrite !== true) {
      throw new UserError(`opsh: destination already exists: ${to}`);
    }
    await fsp.rename(source, destination);
    return {
      from: this.relative(source),
      to: this.relative(destination),
      type: sourceStat.isDirectory() ? 'directory' : 'file',
    };
  }
}
