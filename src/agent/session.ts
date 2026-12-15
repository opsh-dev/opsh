import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { ApprovalMode } from '../config/types.js';
import { EFFORT_SETTINGS, type EffortSetting } from '../llm/effort.js';
import { newTurnId, type ContextTurn, type ConversationContextSnapshot } from './context.js';
import { sessionsDir } from '../util/paths.js';

export const SESSION_VERSION = 2;
export const DEFAULT_SESSION_TITLE = 'New session';
const SESSION_ID = /^ses_[A-Za-z0-9_-]{8,80}$/;
const MAX_SESSION_BYTES = 8 * 1024 * 1024;
const MAX_TITLE_CHARS = 100;
const MAX_TURNS = 100;

export interface SessionMeta {
  id: string;
  title: string;
  /** How the title was chosen. Missing means an untitled new session. */
  titleSource?: 'auto' | 'manual';
  createdAt: string;
  updatedAt: string;
}

/** UI state that is safe and useful to restore; the transcript is rebuilt from context. */
export interface SessionUi {
  targetExpression?: string;
  targetHosts?: string[];
  approvalMode?: ApprovalMode;
  modelId?: string;
  effort?: EffortSetting;
  /** Latest prompt-context tokens for this session. */
  contextTokens?: number;
  /** Model context window used for the percentage. */
  contextWindow?: number;
}

export interface SessionFile {
  version: typeof SESSION_VERSION;
  meta: SessionMeta;
  context: ConversationContextSnapshot;
  /** In-progress turn checkpointed during a task. */
  pendingTurn?: ContextTurn;
  ui?: SessionUi;
}

export interface SessionSummary extends SessionMeta {
  turns: number;
}

const stepSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('thinking'),
    text: z.string().max(20_000),
    durationMs: z.number().nonnegative().optional(),
  }),
  z.object({ kind: z.literal('assistant'), text: z.string().max(20_000) }),
  z.object({ kind: z.literal('tool'), action: z.number().int().nonnegative() }),
]);

const messageBlockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().max(200_000) }).strict(),
  z
    .object({
      type: z.literal('tool_use'),
      id: z.string().max(200),
      name: z.string().max(200),
      input: z.record(z.string(), z.unknown()),
      thought_signature: z.string().max(100_000).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('tool_result'),
      tool_use_id: z.string().max(200),
      tool_name: z.string().max(200).optional(),
      content: z.string().max(200_000),
      is_error: z.boolean().optional(),
    })
    .strict(),
]);

const messageSchema = z
  .object({
    role: z.enum(['user', 'assistant']),
    content: z.array(messageBlockSchema).max(400),
  })
  .strict();

const turnSchema = z.object({
  id: z.string().max(200).optional(),
  parentId: z.string().max(200).nullable().optional(),
  label: z.string().max(60).optional(),
  prompt: z.string().max(200_000),
  mentions: z
    .array(
      z.object({
        path: z.string().max(4_000),
        type: z.enum(['file', 'directory']),
      }),
    )
    .max(200)
    .optional(),
  mode: z.enum(['plan', 'build']).optional(),
  targetExpression: z.string().max(2_000).optional(),
  targetHosts: z.array(z.string().max(200)).max(1_000).optional(),
  steps: z.array(stepSchema).max(200).optional(),
  thinking: z.string().max(20_000).optional(),
  plan: z.string().max(200_000).optional(),
  planStatus: z.string().max(40).optional(),
  summary: z.string().max(200_000),
  status: z.enum(['running', 'completed', 'cancelled', 'failed']),
  actions: z
    .array(
      z.object({
        id: z.string().max(200).optional(),
        tool: z.string().max(200),
        ok: z.boolean().optional(),
        summary: z.string().max(200_000),
        label: z.string().max(2_000).optional(),
        risk: z.enum(['read-only', 'modifying', 'destructive']).optional(),
        detail: z.string().max(2_000).optional(),
        hosts: z.array(z.string().max(200)).max(1_000).optional(),
        command: z.string().max(2_000).optional(),
        outcomes: z.array(z.string().max(20_000)).max(200),
        output: z.string().max(200_000).optional(),
        results: z
          .array(
            z.object({
              host: z.string().max(200),
              status: z.string().max(40),
              exitCode: z.number().int().nullable(),
              durationMs: z.number().nonnegative(),
              stdout: z.string().max(65_536).optional(),
              stderr: z.string().max(65_536).optional(),
              skippedReason: z.string().max(20_000).optional(),
              error: z.string().max(20_000).optional(),
              diff: z.string().max(20_000).optional(),
              outputId: z.string().max(200).optional(),
              runId: z.string().max(200).optional(),
              background: z.boolean().optional(),
              truncated: z.boolean().optional(),
              originalBytes: z.number().int().nonnegative().optional(),
            }),
          )
          .max(200)
          .optional(),
      }),
    )
    .max(200),
  messages: z.array(messageSchema).max(400).optional(),
  startedAt: z.string().max(64).optional(),
  at: z.string().max(64),
});

const sessionUiSchema = z.object({
  targetExpression: z.string().max(2_000).optional(),
  targetHosts: z.array(z.string().max(200)).max(1_000).optional(),
  approvalMode: z.enum(['plan', 'build']).optional(),
  modelId: z.string().max(200).optional(),
  effort: z.enum(EFFORT_SETTINGS).optional(),
  contextTokens: z.number().int().nonnegative().optional(),
  contextWindow: z.number().int().nonnegative().optional(),
});

const metaSchema = z.object({
  id: z.string().regex(SESSION_ID),
  title: z.string().max(MAX_TITLE_CHARS),
  titleSource: z.enum(['auto', 'manual']).optional(),
  createdAt: z.string().max(64),
  updatedAt: z.string().max(64),
});

const contextSchema = z.object({
  summary: z.string().max(64_000),
  turns: z.array(turnSchema).max(MAX_TURNS),
  leafId: z.string().max(200).optional(),
});

/**
 * Validate a conversation snapshot received from outside the process, such as
 * a daemon client. Throws a `ZodError` when it does not match the session file
 * schema.
 */
export function parseConversationContext(raw: unknown): ConversationContextSnapshot {
  return contextSchema.parse(raw) as ConversationContextSnapshot;
}

const sessionShape = {
  meta: metaSchema,
  context: contextSchema,
  pendingTurn: turnSchema.optional(),
  ui: sessionUiSchema.optional(),
};

const sessionSchema = z.object({
  version: z.literal(SESSION_VERSION),
  ...sessionShape,
});

const storedSessionSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  ...sessionShape,
});

type SessionHeaderEntry = {
  kind: 'session';
  version: typeof SESSION_VERSION;
  id: string;
  createdAt: string;
  title: string;
  titleSource?: 'auto' | 'manual';
};

type SessionEntry =
  | SessionHeaderEntry
  | { kind: 'turn'; turn: ContextTurn }
  | { kind: 'summary'; summary: string }
  | { kind: 'pending'; turn: ContextTurn | null }
  | { kind: 'leaf'; leafId: string }
  | { kind: 'ui'; ui: SessionUi | null }
  | { kind: 'meta'; title: string; titleSource?: 'auto' | 'manual'; updatedAt: string };

const headerEntrySchema = z
  .object({
    kind: z.literal('session'),
    version: z.literal(SESSION_VERSION),
    id: z.string().regex(SESSION_ID),
    createdAt: z.string().max(64),
    title: z.string().max(MAX_TITLE_CHARS),
    titleSource: z.enum(['auto', 'manual']).optional(),
  })
  .strict();

const entrySchema = z.discriminatedUnion('kind', [
  headerEntrySchema,
  z.object({ kind: z.literal('turn'), turn: turnSchema }).strict(),
  z.object({ kind: z.literal('summary'), summary: z.string().max(64_000) }).strict(),
  z.object({ kind: z.literal('pending'), turn: turnSchema.nullable() }).strict(),
  z.object({ kind: z.literal('leaf'), leafId: z.string().max(200) }).strict(),
  z.object({ kind: z.literal('ui'), ui: sessionUiSchema.nullable() }).strict(),
  z
    .object({
      kind: z.literal('meta'),
      title: z.string().max(MAX_TITLE_CHARS),
      titleSource: z.enum(['auto', 'manual']).optional(),
      updatedAt: z.string().max(64),
    })
    .strict(),
]);

interface LogCache {
  header: boolean;
  turnHashes: Map<string, string>;
  turnOrder: string[];
  summary: string;
  leafId?: string;
  pendingHash?: string;
  uiHash?: string;
}

export function newSessionId(): string {
  return `ses_${Date.now().toString(36)}_${randomBytes(5).toString('hex')}`;
}

export function isSessionId(value: string): boolean {
  return SESSION_ID.test(value);
}

/** One line, no control characters, bounded. Used for automatic titles. */
export function titleFromPrompt(prompt: string, maxChars = 72): string {
  const clean = prompt
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return DEFAULT_SESSION_TITLE;
  const limit = Math.min(MAX_TITLE_CHARS, Math.max(1, maxChars));
  return clean.length > limit ? `${clean.slice(0, Math.max(0, limit - 1))}…` : clean;
}

/**
 * Fold a runtime context snapshot into a stored session context. Turns with an
 * id replace the stored copy; id-less turns from older snapshots are matched by
 * content so a second save cannot append them twice. The stored branch leaf
 * survives when the snapshot's leaf is unknown. Shared by the TUI and the
 * daemon, which persists runs that finish while no client is attached.
 */
export function mergeContextSnapshot(
  stored: ConversationContextSnapshot,
  next: ConversationContextSnapshot,
): ConversationContextSnapshot {
  const turns = [...stored.turns];
  const index = new Map<string, number>();
  const signature = (turn: ContextTurn): string =>
    `${turn.prompt}\u0000${turn.at}\u0000${turn.status}`;
  const bySignature = new Map<string, number>();
  turns.forEach((turn, position) => {
    if (turn.id) index.set(turn.id, position);
    else bySignature.set(signature(turn), position);
  });
  for (const turn of next.turns) {
    if (turn.id) {
      const position = index.get(turn.id);
      if (position === undefined) {
        index.set(turn.id, turns.length);
        turns.push(turn);
      } else {
        turns[position] = turn;
      }
      continue;
    }
    // Legacy/test snapshots may not have ids yet. Match by content and keep
    // the id already assigned to the stored turn so a second save cannot
    // append the same turn again.
    const position = bySignature.get(signature(turn));
    if (position === undefined) {
      bySignature.set(signature(turn), turns.length);
      turns.push(turn);
    } else {
      const kept = turns[position]!;
      turns[position] = { ...turn, id: kept.id, parentId: kept.parentId };
    }
  }
  const storedLeaf = stored.leafId;
  const leafId =
    next.leafId && turns.some((turn) => turn.id === next.leafId)
      ? next.leafId
      : storedLeaf && turns.some((turn) => turn.id === storedLeaf)
        ? storedLeaf
        : turns.at(-1)?.id;
  return {
    summary: next.summary,
    turns: turns.slice(-MAX_TURNS),
    ...(leafId ? { leafId } : {}),
  };
}

export function hasSessionContent(session: SessionFile): boolean {
  return session.context.turns.length > 0 || session.context.summary.trim().length > 0;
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

function fileFromLegacy(record: z.infer<typeof storedSessionSchema>): SessionFile {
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
    const parsed = entrySchema.safeParse(raw);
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
    const record = sessionSchema.parse(session);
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
