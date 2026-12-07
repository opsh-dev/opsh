import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { ApprovalMode } from '../config/types.js';
import { EFFORT_SETTINGS, type EffortSetting } from '../llm/effort.js';
import type { ContextTurn, ConversationContextSnapshot } from './context.js';
import { sessionsDir } from '../util/paths.js';

export const SESSION_VERSION = 1;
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

const turnSchema = z.object({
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
        summary: z.string().max(200_000),
        label: z.string().max(2_000).optional(),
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
              stdout: z.string().max(20_000).optional(),
              stderr: z.string().max(20_000).optional(),
              skippedReason: z.string().max(20_000).optional(),
              error: z.string().max(20_000).optional(),
              diff: z.string().max(20_000).optional(),
            }),
          )
          .max(200)
          .optional(),
      }),
    )
    .max(200),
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

const sessionSchema = z.object({
  version: z.literal(SESSION_VERSION),
  meta: z.object({
    id: z.string().regex(SESSION_ID),
    title: z.string().max(MAX_TITLE_CHARS),
    titleSource: z.enum(['auto', 'manual']).optional(),
    createdAt: z.string().max(64),
    updatedAt: z.string().max(64),
  }),
  context: z.object({
    summary: z.string().max(64_000),
    turns: z.array(turnSchema).max(MAX_TURNS),
  }),
  pendingTurn: turnSchema.optional(),
  ui: sessionUiSchema.optional(),
});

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

export function hasSessionContent(session: SessionFile): boolean {
  return session.context.turns.length > 0 || session.context.summary.trim().length > 0;
}

/**
 * One JSON file per session under the data directory. Writes are atomic,
 * redacted content is supplied by the caller, and files are mode 0600.
 */
export class SessionStore {
  private writeChain: Promise<void> = Promise.resolve();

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
    const record = sessionSchema.parse({
      ...session,
      meta: {
        ...session.meta,
        updatedAt: new Date().toISOString(),
      },
    });
    record.meta.title = titleFromPrompt(record.meta.title, MAX_TITLE_CHARS);
    session.meta.updatedAt = record.meta.updatedAt;
    session.meta.title = record.meta.title;
    const payload = `${JSON.stringify(record, null, 2)}\n`;
    if (Buffer.byteLength(payload, 'utf8') > MAX_SESSION_BYTES) {
      throw new Error('session is too large to save');
    }
    // Serialize writes so two saves cannot use the same temporary file or
    // leave an older payload after a newer one.
    const write = this.writeChain.then(() => this.write(record.meta.id, payload));
    this.writeChain = write.catch(() => {});
    await write;
  }

  async load(id: string): Promise<SessionFile | undefined> {
    if (!isSessionId(id)) return undefined;
    const file = this.pathFor(id);
    try {
      const stat = await fs.stat(file);
      if (!stat.isFile() || stat.size > MAX_SESSION_BYTES) return undefined;
      const parsed = sessionSchema.safeParse(JSON.parse(await fs.readFile(file, 'utf8')) as unknown);
      if (!parsed.success) return undefined;
      parsed.data.meta.title = titleFromPrompt(parsed.data.meta.title, MAX_TITLE_CHARS);
      // Session files written before title sources existed kept either the
      // default marker or an operator-chosen name. Never overwrite the latter.
      if (parsed.data.meta.titleSource === undefined && parsed.data.meta.title !== DEFAULT_SESSION_TITLE) {
        parsed.data.meta.titleSource = 'manual';
      }
      return parsed.data;
    } catch {
      return undefined;
    }
  }

  async list(): Promise<SessionSummary[]> {
    let files: string[];
    try {
      files = await fs.readdir(this.dir);
    } catch {
      return [];
    }
    const sessions = await Promise.all(
      files
        .filter((file) => file.endsWith('.json') && !file.startsWith('.'))
        .map(async (file) => this.load(file.slice(0, -'.json'.length))),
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
      try {
        await fs.unlink(this.pathFor(id));
        return true;
      } catch {
        return false;
      }
    });
    this.writeChain = remove.then(
      () => {},
      () => {},
    );
    return remove;
  }

  pathFor(id: string): string {
    if (!isSessionId(id)) throw new Error(`invalid session id "${id}"`);
    return path.join(this.dir, `${id}.json`);
  }

  private async write(id: string, payload: string): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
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
  }
}
