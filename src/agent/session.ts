import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_SESSION_TITLE,
  MAX_SESSION_BYTES,
  MAX_TITLE_CHARS,
  newSessionId,
  newTurnId,
  isSessionId,
  SESSION_VERSION,
  sessionEntrySchema,
  sessionFileSchema,
  storedSessionSchema,
  titleFromPrompt,
  type ContextTurn,
  type SessionEntry,
  type SessionFile,
  type SessionHeaderEntry,
  type SessionSummary,
  type SessionUi,
  type StoredSession,
} from '../schema/session.js';
import { sessionsDir } from '../util/paths.js';

export {
  DEFAULT_SESSION_TITLE,
  hasSessionContent,
  isSessionId,
  MAX_SESSION_BYTES,
  MAX_TITLE_CHARS,
  mergeContextSnapshot,
  newSessionId,
  newTurnId,
  parseConversationContext,
  SESSION_VERSION,
  sessionEntrySchema,
  sessionFileSchema,
  storedSessionSchema,
  titleFromPrompt,
  type ContextTurn,
  type ConversationContextSnapshot,
  type SessionEntry,
  type SessionFile,
  type SessionHeaderEntry,
  type SessionMeta,
  type SessionSummary,
  type SessionUi,
  type StoredSession,
} from '../schema/session.js';

interface LogCache {
  header: boolean;
  turnHashes: Map<string, string>;
  turnOrder: string[];
  summary: string;
  leafId?: string;
  pendingHash?: string;
  uiHash?: string;
}

function hashValue(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/**
 * Give every turn a stable id and a linear parent when it has none. A future
 * session tree can supply explicit parent ids; this remains a no-op for them.
 */
function normalizeTurns(turns: ContextTurn[]): void {
  const seen = new Set<string>();
  let parentId: string | null = null;
  for (const turn of turns) {
    if (!turn.id || seen.has(turn.id)) turn.id = newTurnId();
    seen.add(turn.id);
    if (turn.parentId === undefined) turn.parentId = parentId;
    parentId = turn.id;
  }
}

function cacheFor(file: SessionFile): LogCache {
  const turnHashes = new Map<string, string>();
  const turnOrder: string[] = [];
  for (const turn of file.context.turns) {
    if (!turn.id) continue;
    turnHashes.set(turn.id, hashValue(turn));
    turnOrder.push(turn.id);
  }
  return {
    header: true,
    turnHashes,
    turnOrder,
    summary: file.context.summary,
    ...(file.context.leafId ? { leafId: file.context.leafId } : {}),
    ...(file.pendingTurn ? { pendingHash: hashValue(file.pendingTurn) } : {}),
    ...(file.ui ? { uiHash: hashValue(file.ui) } : {}),
  };
}

function entriesFor(file: SessionFile): SessionEntry[] {
  const { meta } = file;
  const entries: SessionEntry[] = [
    {
      kind: 'session',
      version: SESSION_VERSION,
      id: meta.id,
      createdAt: meta.createdAt,
      title: meta.title,
      ...(meta.titleSource ? { titleSource: meta.titleSource } : {}),
    },
  ];
  for (const turn of file.context.turns) entries.push({ kind: 'turn', turn });
  if (file.context.summary) entries.push({ kind: 'summary', summary: file.context.summary });
  if (file.context.leafId) entries.push({ kind: 'leaf', leafId: file.context.leafId });
  if (file.pendingTurn) entries.push({ kind: 'pending', turn: file.pendingTurn });
  if (file.ui) entries.push({ kind: 'ui', ui: file.ui });
  entries.push({
    kind: 'meta',
    title: meta.title,
    ...(meta.titleSource ? { titleSource: meta.titleSource } : {}),
    updatedAt: meta.updatedAt,
  });
  return entries;
}

function emptyCache(): LogCache {
  return { header: false, turnHashes: new Map(), turnOrder: [], summary: '' };
}

interface ParsedLog {
  file: SessionFile;
  cache: LogCache;
}

function fileFromLegacy(record: StoredSession): SessionFile {
  normalizeTurns(record.context.turns);
  const leafId =
    record.context.leafId && record.context.turns.some((turn) => turn.id === record.context.leafId)
      ? record.context.leafId
      : record.context.turns.at(-1)?.id;
  const file: SessionFile = {
    version: SESSION_VERSION,
    meta: record.meta,
    context: {
      summary: record.context.summary,
      turns: record.context.turns,
      ...(leafId ? { leafId } : {}),
    },
    ...(record.pendingTurn ? { pendingTurn: record.pendingTurn } : {}),
    ...(record.ui ? { ui: record.ui } : {}),
  };
  return file;
}

function parseLog(text: string, withCache = true): ParsedLog | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  // A v1 file (or a test that writes JSON at the v2 path) is still accepted.
  // A JSONL log also starts with `{`, so only treat it as a legacy document
  // when the whole file parses as one JSON object.
  if (trimmed.startsWith('{')) {
    try {
      const json = JSON.parse(trimmed) as unknown;
      const parsed = storedSessionSchema.safeParse(json);
      if (parsed.success) {
        return { file: fileFromLegacy(parsed.data), cache: emptyCache() };
      }
    } catch {
      // Not a single JSON document; parse it as a log below.
    }
  }

  let header: SessionHeaderEntry | undefined;
  let summary = '';
  let pending: ContextTurn | null | undefined;
  let leafId: string | undefined;
  let ui: SessionUi | undefined;
  let meta: { title: string; titleSource?: 'auto' | 'manual'; updatedAt: string } | undefined;
  const turns: ContextTurn[] = [];

  for (const line of trimmed.split('\n')) {
    if (!line.trim()) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line) as unknown;
    } catch {
      continue;
    }
    const parsed = sessionEntrySchema.safeParse(raw);
    if (!parsed.success) continue;
    const entry = parsed.data;
    if (entry.kind === 'session') {
      header = entry;
      continue;
    }
    if (!header) continue;
    if (entry.kind === 'turn') {
      const index = entry.turn.id
        ? turns.findIndex((turn) => turn.id === entry.turn.id)
        : -1;
      if (index >= 0) turns[index] = entry.turn;
      else turns.push(entry.turn);
    } else if (entry.kind === 'summary') {
      summary = entry.summary;
    } else if (entry.kind === 'pending') {
      pending = entry.turn;
    } else if (entry.kind === 'leaf') {
      leafId = entry.leafId;
    } else if (entry.kind === 'ui') {
      ui = entry.ui ?? undefined;
    } else {
      meta = entry;
    }
  }

  if (!header) return undefined;
  normalizeTurns(turns);
  if (!leafId || !turns.some((turn) => turn.id === leafId)) {
    leafId = turns.at(-1)?.id;
  }
  const file: SessionFile = {
    version: SESSION_VERSION,
    meta: {
      id: header.id,
      title: meta?.title ?? header.title,
      ...((meta?.titleSource ?? header.titleSource)
        ? { titleSource: (meta?.titleSource ?? header.titleSource)! }
        : {}),
      createdAt: header.createdAt,
      updatedAt: meta?.updatedAt ?? header.createdAt,
    },
    context: { summary, turns, ...(leafId ? { leafId } : {}) },
    ...(pending ? { pendingTurn: pending } : {}),
    ...(ui ? { ui } : {}),
  };
  return { file, cache: withCache ? cacheFor(file) : emptyCache() };
}

/**
 * One append-only JSON Lines file per session under the data directory. The
 * in-memory `SessionFile` projection keeps the rest of the app unchanged while
 * turns gain stable ids and a parent pointer for a future session tree.
 *
 * Saves append only changed turns, summary, pending turn, UI state, and meta;
 * the file is rewritten only when the turn order changes or it grows past the
 * size cap. A v1 JSON file is migrated lazily on the next save.
 */
export class SessionStore {
  private writeChain: Promise<void> = Promise.resolve();
  private readonly caches = new Map<string, LogCache>();

  constructor(private readonly dir = sessionsDir()) {}

  create(title = DEFAULT_SESSION_TITLE): SessionFile {
    const now = new Date().toISOString();
    const normalized = titleFromPrompt(title, MAX_TITLE_CHARS);
    return {
      version: SESSION_VERSION,
      meta: {
        id: newSessionId(),
        title: normalized,
        ...(normalized === DEFAULT_SESSION_TITLE ? {} : { titleSource: 'manual' as const }),
        createdAt: now,
        updatedAt: now,
      },
      context: { summary: '', turns: [] },
    };
  }

  async save(session: SessionFile): Promise<void> {
    if (!isSessionId(session.meta.id)) throw new Error(`invalid session id "${session.meta.id}"`);
    normalizeTurns(session.context.turns);
    if (session.context.turns.length === 0) {
      delete session.context.leafId;
    } else if (
      !session.context.leafId ||
      !session.context.turns.some((turn) => turn.id === session.context.leafId)
    ) {
      session.context.leafId = session.context.turns.at(-1)?.id;
    }
    session.meta.title = titleFromPrompt(session.meta.title, MAX_TITLE_CHARS);
    session.meta.updatedAt = new Date().toISOString();
    const record = sessionFileSchema.parse(session);
    // Serialize writes so two saves cannot interleave or leave an older
    // payload after a newer one.
    const write = this.writeChain.then(() => this.saveOne(record));
    this.writeChain = write.catch(() => {});
    await write;
  }

  async load(id: string): Promise<SessionFile | undefined> {
    if (!isSessionId(id)) return undefined;
    const parsed = await this.read(id);
    if (!parsed) return undefined;
    this.caches.set(id, parsed.cache);
    return this.finish(parsed.file);
  }

  private finish(file: SessionFile): SessionFile {
    file.meta.title = titleFromPrompt(file.meta.title, MAX_TITLE_CHARS);
    // Session files written before title sources existed kept either the
    // default marker or an operator-chosen name. Never overwrite the latter.
    if (file.meta.titleSource === undefined && file.meta.title !== DEFAULT_SESSION_TITLE) {
      file.meta.titleSource = 'manual';
    }
    return file;
  }

  async list(): Promise<SessionSummary[]> {
    let files: string[];
    try {
      files = await fs.readdir(this.dir);
    } catch {
      return [];
    }
    const ids = new Set<string>();
    for (const file of files) {
      if (file.startsWith('.')) continue;
      if (file.endsWith('.jsonl')) ids.add(file.slice(0, -'.jsonl'.length));
      else if (file.endsWith('.json')) ids.add(file.slice(0, -'.json'.length));
    }
    const sessions = await Promise.all(
      [...ids]
        .filter((id) => isSessionId(id))
        .map(async (id) => {
          const parsed = await this.read(id, false);
          return parsed ? this.finish(parsed.file) : undefined;
        }),
    );
    return sessions
      .filter((session): session is SessionFile => session !== undefined)
      .map((session) => ({
        ...session.meta,
        turns: session.context.turns.length,
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async latest(): Promise<SessionFile | undefined> {
    const [summary] = await this.list();
    return summary ? this.load(summary.id) : undefined;
  }

  /** Wait for queued saves and removals, for example before process exit. */
  async flush(): Promise<void> {
    await this.writeChain;
  }

  async remove(id: string): Promise<boolean> {
    if (!isSessionId(id)) return false;
    const remove = this.writeChain.then(async () => {
      let removed = false;
      for (const file of [this.pathFor(id), this.legacyPathFor(id), `${this.legacyPathFor(id)}.v1.bak`]) {
        try {
          await fs.unlink(file);
          removed = true;
        } catch {
          // Already absent.
        }
      }
      this.caches.delete(id);
      return removed;
    });
    this.writeChain = remove.then(
      () => {},
      () => {},
    );
    return remove;
  }

  pathFor(id: string): string {
    if (!isSessionId(id)) throw new Error(`invalid session id "${id}"`);
    return path.join(this.dir, `${id}.jsonl`);
  }

  private legacyPathFor(id: string): string {
    if (!isSessionId(id)) throw new Error(`invalid session id "${id}"`);
    return path.join(this.dir, `${id}.json`);
  }

  private async read(id: string, withCache = true): Promise<ParsedLog | undefined> {
    for (const file of [this.pathFor(id), this.legacyPathFor(id)]) {
      try {
        const stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > MAX_SESSION_BYTES) continue;
        const parsed = parseLog(await fs.readFile(file, 'utf8'), withCache);
        if (parsed) return parsed;
      } catch {
        // Try the next location.
      }
    }
    return undefined;
  }

  private async saveOne(record: SessionFile): Promise<void> {
    const id = record.meta.id;
    const file = this.pathFor(id);
    const cache = this.caches.get(id);
    let legacyPresent = false;
    try {
      legacyPresent = (await fs.stat(this.legacyPathFor(id))).isFile();
    } catch {
      // No legacy file.
    }

    if (!cache || !cache.header || legacyPresent) {
      await this.writeFull(record);
      return;
    }

    const entries: SessionEntry[] = [];
    const currentIds = record.context.turns.map((turn) => turn.id!);
    // Appending turns is the common case. Rewrite only when a previously
    // persisted turn disappears or the order changes; a future tree can add
    // branches without disturbing this prefix check.
    const keepsPrefix = cache.turnOrder.every(
      (turnId, index) => currentIds[index] === turnId,
    );
    if (!keepsPrefix || currentIds.length < cache.turnOrder.length) {
      await this.writeFull(record);
      return;
    }

    for (const turn of record.context.turns) {
      const turnId = turn.id!;
      const hash = hashValue(turn);
      if (cache.turnHashes.get(turnId) === hash) continue;
      entries.push({ kind: 'turn', turn });
    }
    if (record.context.summary !== cache.summary) {
      entries.push({ kind: 'summary', summary: record.context.summary });
    }
    if (record.context.leafId && record.context.leafId !== cache.leafId) {
      entries.push({ kind: 'leaf', leafId: record.context.leafId });
    }
    const pendingHash = record.pendingTurn ? hashValue(record.pendingTurn) : undefined;
    if (pendingHash !== cache.pendingHash) {
      entries.push({ kind: 'pending', turn: record.pendingTurn ?? null });
    }
    const uiHash = record.ui ? hashValue(record.ui) : undefined;
    if (uiHash !== cache.uiHash) {
      entries.push({ kind: 'ui', ui: record.ui ?? null });
    }
    entries.push({
      kind: 'meta',
      title: record.meta.title,
      ...(record.meta.titleSource ? { titleSource: record.meta.titleSource } : {}),
      updatedAt: record.meta.updatedAt,
    });

    let size = 0;
    try {
      size = (await fs.stat(file)).size;
    } catch {
      await this.writeFull(record);
      return;
    }
    const payload = `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`;
    const bytes = Buffer.byteLength(payload, 'utf8');
    if (size + bytes > MAX_SESSION_BYTES) {
      await this.writeFull(record);
      return;
    }
    await fs.appendFile(file, payload, { mode: 0o600 });
    this.caches.set(id, cacheFor(record));
  }

  private async writeFull(record: SessionFile): Promise<void> {
    const payload = `${entriesFor(record)
      .map((entry) => JSON.stringify(entry))
      .join('\n')}\n`;
    if (Buffer.byteLength(payload, 'utf8') > MAX_SESSION_BYTES) {
      throw new Error('session is too large to save');
    }
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    const id = record.meta.id;
    const file = this.pathFor(id);
    const tmp = path.join(
      this.dir,
      `.${id}.${process.pid}.${Date.now()}.${randomBytes(3).toString('hex')}.tmp`,
    );
    try {
      await fs.writeFile(tmp, payload, { mode: 0o600 });
      await fs.rename(tmp, file);
    } catch (error) {
      await fs.unlink(tmp).catch(() => {});
      throw error;
    }
    const legacy = this.legacyPathFor(id);
    try {
      await fs.rename(legacy, `${legacy}.v1.bak`);
    } catch {
      // No legacy file, or it could not be moved; the JSONL is authoritative.
    }
    this.caches.set(id, cacheFor(record));
  }
}
