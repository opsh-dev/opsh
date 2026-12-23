import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { persistedMessageSchema, type LLMMessage } from './llm.js';
import {
  approvalModeSchema,
  effortSettingSchema,
  promptMentionSchema,
  riskLevelSchema,
  taskStatusSchema,
} from './primitives.js';

export const SESSION_VERSION = 2;
export const DEFAULT_SESSION_TITLE = 'New session';
export const SESSION_ID = /^ses_[A-Za-z0-9_-]{8,80}$/;
export const MAX_SESSION_BYTES = 8 * 1024 * 1024;
export const MAX_TITLE_CHARS = 100;
export const MAX_TURNS = 100;
export const MAX_STORED_ACTIONS = 200;
export const MAX_STORED_STEPS = 200;
export const DISPLAY_OUTPUT_CHARS = 65_536;
export const SUMMARY_CHAR_LIMIT = 8_000;

export const contextHostResultSchema = z.object({
  host: z.string().max(200),
  status: z.string().max(40),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().nonnegative(),
  stdout: z.string().max(DISPLAY_OUTPUT_CHARS).optional(),
  stderr: z.string().max(DISPLAY_OUTPUT_CHARS).optional(),
  skippedReason: z.string().max(20_000).optional(),
  error: z.string().max(20_000).optional(),
  diff: z.string().max(20_000).optional(),
  outputId: z.string().max(200).optional(),
  runId: z.string().max(200).optional(),
  background: z.boolean().optional(),
  truncated: z.boolean().optional(),
  originalBytes: z.number().int().nonnegative().optional(),
});

export const contextActionSchema = z.object({
  id: z.string().max(200).optional(),
  tool: z.string().max(200),
  ok: z.boolean().optional(),
  summary: z.string().max(200_000),
  label: z.string().max(2_000).optional(),
  risk: riskLevelSchema.optional(),
  detail: z.string().max(2_000).optional(),
  hosts: z.array(z.string().max(200)).max(1_000).optional(),
  command: z.string().max(2_000).optional(),
  sudo: z.boolean().optional(),
  timeout: z.number().int().positive().optional(),
  outcomes: z.array(z.string().max(20_000)).max(200),
  output: z.string().max(200_000).optional(),
  results: z.array(contextHostResultSchema).max(200).optional(),
});

export const contextStepSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('thinking'),
    text: z.string().max(20_000),
    durationMs: z.number().nonnegative().optional(),
  }),
  z.object({ kind: z.literal('assistant'), text: z.string().max(20_000) }),
  z.object({ kind: z.literal('tool'), action: z.number().int().nonnegative() }),
]);

export const contextTurnSchema = z.object({
  id: z.string().max(200).optional(),
  parentId: z.string().max(200).nullable().optional(),
  label: z.string().max(60).optional(),
  prompt: z.string().max(200_000),
  mentions: z.array(promptMentionSchema).max(200).optional(),
  mode: approvalModeSchema.optional(),
  targetExpression: z.string().max(2_000).optional(),
  targetHosts: z.array(z.string().max(200)).max(1_000).optional(),
  steps: z.array(contextStepSchema).max(MAX_STORED_STEPS).optional(),
  thinking: z.string().max(20_000).optional(),
  plan: z.string().max(200_000).optional(),
  planStatus: z.string().max(40).optional(),
  summary: z.string().max(200_000),
  status: taskStatusSchema,
  actions: z.array(contextActionSchema).max(MAX_STORED_ACTIONS),
  messages: z.array(persistedMessageSchema).max(400).optional(),
  startedAt: z.string().max(64).optional(),
  /** Time spent waiting for the operator, excluded from the turn time. */
  waitedMs: z.number().nonnegative().optional(),
  at: z.string().max(64),
});

export const conversationContextSchema = z.object({
  summary: z.string().max(64_000),
  turns: z.array(contextTurnSchema).max(MAX_TURNS),
  leafId: z.string().max(200).optional(),
});

export const sessionUiSchema = z.object({
  targetExpression: z.string().max(2_000).optional(),
  targetHosts: z.array(z.string().max(200)).max(1_000).optional(),
  approvalMode: approvalModeSchema.optional(),
  modelId: z.string().max(200).optional(),
  effort: effortSettingSchema.optional(),
  contextTokens: z.number().int().nonnegative().optional(),
  contextWindow: z.number().int().nonnegative().optional(),
});

export const sessionMetaSchema = z.object({
  id: z.string().regex(SESSION_ID),
  title: z.string().max(MAX_TITLE_CHARS),
  titleSource: z.enum(['auto', 'manual']).optional(),
  createdAt: z.string().max(64),
  updatedAt: z.string().max(64),
});

export const sessionFileSchema = z.object({
  version: z.literal(SESSION_VERSION),
  meta: sessionMetaSchema,
  context: conversationContextSchema,
  pendingTurn: contextTurnSchema.optional(),
  ui: sessionUiSchema.optional(),
});

export const storedSessionSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  meta: sessionMetaSchema,
  context: conversationContextSchema,
  pendingTurn: contextTurnSchema.optional(),
  ui: sessionUiSchema.optional(),
});

export const sessionHeaderEntrySchema = z
  .object({
    kind: z.literal('session'),
    version: z.literal(SESSION_VERSION),
    id: z.string().regex(SESSION_ID),
    createdAt: z.string().max(64),
    title: z.string().max(MAX_TITLE_CHARS),
    titleSource: z.enum(['auto', 'manual']).optional(),
  })
  .strict();

export const sessionEntrySchema = z.discriminatedUnion('kind', [
  sessionHeaderEntrySchema,
  z.object({ kind: z.literal('turn'), turn: contextTurnSchema }).strict(),
  z.object({ kind: z.literal('summary'), summary: z.string().max(64_000) }).strict(),
  z.object({ kind: z.literal('pending'), turn: contextTurnSchema.nullable() }).strict(),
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

export type ContextHostResult = z.infer<typeof contextHostResultSchema>;
export type ContextAction = z.infer<typeof contextActionSchema>;
export type ContextStep = z.infer<typeof contextStepSchema>;
export type ContextTurn = z.infer<typeof contextTurnSchema>;
export type ConversationContextSnapshot = z.infer<typeof conversationContextSchema>;
export type SessionMeta = z.infer<typeof sessionMetaSchema>;
export type SessionUi = z.infer<typeof sessionUiSchema>;
export type SessionFile = z.infer<typeof sessionFileSchema>;
export type SessionSummary = SessionMeta & { turns: number };
export type StoredSession = z.infer<typeof storedSessionSchema>;
export type SessionHeaderEntry = z.infer<typeof sessionHeaderEntrySchema>;
export type SessionEntry = z.infer<typeof sessionEntrySchema>;

export interface ContextView {
  summary: string;
  turns: ContextTurn[];
  messages: LLMMessage[];
  estimatedTokens: number;
  leafId?: string;
}

/** Validate a conversation snapshot received from outside the process. */
export function parseConversationContext(raw: unknown): ConversationContextSnapshot {
  return conversationContextSchema.parse(raw);
}

export function newTurnId(): string {
  return `turn_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
}

/**
 * Return the root-to-leaf path for a turn id. A missing or unknown leaf falls
 * back to the flat history so v1 sessions and partially pruned logs still load.
 */
export function branchTurns(
  turns: readonly ContextTurn[],
  leafId?: string,
): ContextTurn[] {
  if (!leafId || turns.length === 0) return [...turns];
  const byId = new Map<string, ContextTurn>();
  for (const turn of turns) if (turn.id) byId.set(turn.id, turn);
  if (!byId.has(leafId)) return [...turns];
  const path: ContextTurn[] = [];
  const seen = new Set<string>();
  let current = byId.get(leafId);
  while (current && current.id && !seen.has(current.id)) {
    seen.add(current.id);
    path.push(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return path.reverse();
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
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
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
