import path from 'node:path';
import { z } from 'zod';
import { rolloutSchema } from '../agent/rollout.js';
import { parseConversationContext } from '../schema/session.js';
import {
  approvalModeSchema,
  effortSettingSchema,
  promptMentionSchema,
} from '../schema/primitives.js';
import type {
  ClientIdentity,
  Method,
  Params,
} from './types.js';

/**
 * Validation for everything a client sends. The daemon trusts nothing a
 * client claims beyond what these schemas admit; the engine then applies its
 * own target, workspace, and policy checks as it does for the TUI.
 */

const MAX_TEXT = 200_000;
const MAX_HOSTS = 10_000;

const name = z.string().min(1).max(256);
/** Variable values reach shell commands through quoting; refuse NUL and newlines outright. */
const lineText = z.string().max(4_096).refine((value) => !/[\u0000\r\n]/.test(value), {
  message: 'must not contain a newline or NUL',
});
const absolutePath = z
  .string()
  .min(1)
  .max(4_096)
  .refine((value) => path.isAbsolute(value), { message: 'must be an absolute path' });

const clientIdentity = z
  .object({
    id: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
    kind: z.enum(['tui', 'exec', 'cli']),
    pid: z.number().int().nonnegative(),
    version: z.string().max(64),
  })
  .strict();

/** Header names a client sends with every request and SSE subscription. */
export const CLIENT_HEADERS = {
  id: 'x-opsh-client-id',
  kind: 'x-opsh-client-kind',
  pid: 'x-opsh-client-pid',
  version: 'x-opsh-client-version',
} as const;

/**
 * Parse the identity headers. A request without them is not a client this
 * daemon can route prompts or events to, so it is refused.
 */
export function parseClientIdentity(headers: Record<string, string | string[] | undefined>): ClientIdentity {
  const one = (value: string | string[] | undefined): string | undefined =>
    Array.isArray(value) ? value[0] : value;
  const parsed = clientIdentity.safeParse({
    id: one(headers[CLIENT_HEADERS.id]),
    kind: one(headers[CLIENT_HEADERS.kind]),
    pid: Number(one(headers[CLIENT_HEADERS.pid])),
    version: one(headers[CLIENT_HEADERS.version]),
  });
  if (!parsed.success) throw new Error('invalid client identity headers');
  return parsed.data;
}

const contextSchema = z.unknown().transform((value, ctx) => {
  try {
    return parseConversationContext(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'invalid conversation context' });
    return z.NEVER;
  }
});

const approvalsSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('interactive') }).strict(),
  z
    .object({
      kind: z.literal('headless'),
      allowModifying: z.boolean(),
      allowDestructive: z.boolean(),
      allowPlan: z.boolean(),
      allowSensitiveRead: z.boolean(),
    })
    .strict(),
]);

const baseRun = {
  sessionId: z.string().max(128).optional(),
  persistSession: z.boolean().optional(),
  cwd: absolutePath,
  targetExpression: z.string().max(4_096),
  targetHosts: z.array(name).max(MAX_HOSTS),
  mode: approvalModeSchema,
  modelId: z.string().max(256).optional(),
  effort: effortSettingSchema.optional(),
  contextWindow: z.number().int().positive().max(100_000_000).optional(),
  context: contextSchema.optional(),
  approvals: approvalsSchema,
};

/**
 * The runbook body is re-parsed with the runbook loader's own schema by the
 * daemon; here it only has to be a plain object of bounded size.
 */
const runbookVariableSchema = z
  .object({
    default: z.string().optional(),
    description: z.string().min(1).optional(),
    required: z.boolean().optional(),
    secret: z.boolean().optional(),
    source: z.enum(['env', 'prompt', 'command']).optional(),
    env: z.string().min(1).max(256).optional(),
    command: z.array(z.string().min(1).max(4_096)).min(1).max(100).optional(),
  })
  .strict();
const runbookStepSchema = z
  .object({
    name: z.string().min(1),
    command: z.string().min(1),
    hosts: z.string().min(1).optional(),
    sudo: z.boolean().optional(),
    timeout: z.number().int().positive().optional(),
    when: z.enum(['always', 'success', 'failure']).optional(),
    on_failure: z.enum(['stop', 'continue']).optional(),
  })
  .strict();
const runbookSchema = z
  .object({
    id: z.string().min(1).max(256),
    name: z.string().min(1).max(256),
    description: z.string().max(MAX_TEXT).optional(),
    variables: z.record(z.string().max(256), runbookVariableSchema),
    rollout: rolloutSchema.optional(),
    steps: z.array(runbookStepSchema).min(1).max(1_000),
    path: z.string().max(4_096),
    source: z.enum(['user', 'project']),
    packageName: z.string().min(1).max(256).optional(),
  })
  .strict();

export const runRequestSchema = z.discriminatedUnion('kind', [
  z
    .object({
      ...baseRun,
      kind: z.literal('prompt'),
      prompt: z.string().min(1).max(MAX_TEXT),
      workspaceRoot: absolutePath.optional(),
      mentions: z.array(promptMentionSchema).max(1_000).optional(),
    })
    .strict(),
  z
    .object({
      ...baseRun,
      kind: z.literal('direct'),
      command: z.string().min(1).max(MAX_TEXT),
      sudo: z.boolean().optional(),
      timeout: z.number().positive().max(86_400).optional(),
    })
    .strict(),
  z
    .object({
      ...baseRun,
      kind: z.literal('runbook'),
      runbook: runbookSchema,
      variables: z.record(z.string().max(256), lineText),
      secretVariables: z.record(z.string().max(256), lineText).optional(),
      confirmRunbook: z.boolean().optional(),
      completedHosts: z.array(z.string().min(1).max(256)).max(10_000).optional(),
    })
    .strict(),
]);

const replySchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('approval'),
      decision: z
        .object({
          approved: z.boolean(),
          forTask: z.boolean().optional(),
          editedText: z.string().max(MAX_TEXT).optional(),
          answer: z.string().max(MAX_TEXT).optional(),
        })
        .strict(),
    })
    .strict(),
  z.object({ kind: z.literal('secret'), secret: z.string().max(4_096) }).strict(),
  z.object({ kind: z.literal('cancel') }).strict(),
]);

const empty = z.object({}).strict();
const runId = z.object({ runId: z.string().min(1).max(128) }).strict();
const cwd = z.object({ cwd: absolutePath }).strict();
const hostAction = z.object({ cwd: absolutePath, host: name }).strict();

const paramSchemas: { [M in Method]: z.ZodType<Params<M>> } = {
  'daemon.info': empty,
  'daemon.stop': z.object({ force: z.boolean().optional() }).strict(),
  'run.start': runRequestSchema,
  'run.cancel': runId,
  'run.list': z
    .object({ sessionId: z.string().max(128).optional(), active: z.boolean().optional() })
    .strict(),
  'run.attach': z
    .object({
      runId: z.string().min(1).max(128),
      fromSeq: z.number().int().nonnegative().optional(),
    })
    .strict(),
  'run.detach': runId,
  'interaction.reply': z
    .object({
      interactionId: z.string().min(1).max(128),
      reply: replySchema,
    })
    .strict(),
  'hosts.list': cwd,
  'target.resolve': z
    .object({
      cwd: absolutePath,
      expression: z.string().min(1).max(4_096),
    })
    .strict(),
  'sessions.list': empty,
  'sessions.get': z.object({ sessionId: z.string().min(1).max(128) }).strict(),
  'hosts.watch': cwd,
  'hosts.unwatch': cwd,
  'hosts.connect': hostAction,
  'hosts.disconnect': hostAction,
  'hosts.reconnect': hostAction,
  'context.refresh': cwd,
  'mcp.status': z.object({ cwd: absolutePath, reconnect: z.boolean().optional() }).strict(),
};

/** Validate one method's parameters; throws a readable `Error` on failure. */
export function parseParams<M extends Method>(method: M, raw: unknown): Params<M> {
  const parsed = paramSchemas[method].safeParse(raw ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const at = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
    throw new Error(`invalid ${method} parameters${at}: ${issue?.message ?? 'invalid value'}`);
  }
  return parsed.data;
}

/** Short label for audit records and run listings, for example `tui pid 4242`. */
export function clientLabel(client: ClientIdentity): string {
  return `${client.kind} pid ${client.pid}`;
}
