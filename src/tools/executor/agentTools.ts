import type { TaskPlan } from '../../core/types.js';
import type { PlannedCommand } from '../../safety/approval.js';
import { assessCommand } from './commands.js';
import { localBlockedResult, localToolResult } from './results.js';
import { isStringArray, type ToolRuntime } from './runtime.js';
import { readSkillSupportFile } from './skillFile.js';
import type { ToolContext, ToolResult } from './types.js';

/** Load the instructions for one advertised skill, or one supporting file inside it. */
export async function useSkill(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  if (!id) return runtime.blockedResult('use_skill', ['local'], 'id must be a non-empty skill id');
  const skills = context.skills ?? [];
  const skill = skills.find((entry) => entry.id === id);
  if (!skill) {
    const available = skills.length > 0 ? skills.map((entry) => entry.id).join(', ') : '(none)';
    return {
      tool: 'use_skill',
      ok: false,
      summary: runtime.options.redactor.redact(`Unknown skill "${id}". Available skills: ${available}.`),
      results: [],
    };
  }
  const file = typeof input.file === 'string' ? input.file.trim() : '';
  const started = Date.now();
  if (file) {
    try {
      const loaded = await readSkillSupportFile(skill, file, runtime.options.redactor);
      return {
        ...localToolResult(
          'use_skill',
          `Read ${file} from skill "${skill.name}" (${skill.id})`,
          loaded.content,
          started,
        ),
        data: {
          id: skill.id,
          name: skill.name,
          file: loaded.path,
          bytes: loaded.bytes,
          truncated: loaded.truncated,
        },
      };
    } catch (error) {
      return localBlockedResult(
        'use_skill',
        runtime.options.redactor.redact((error as Error).message),
      );
    }
  }
  return {
    ...localToolResult(
      'use_skill',
      `Loaded skill "${skill.name}" (${skill.id})`,
      skill.body,
      started,
    ),
    data: {
      id: skill.id,
      name: skill.name,
      description: skill.description,
      scope: skill.scope,
      path: skill.path,
      truncated: skill.truncated,
    },
  };
}

export async function askUser(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const { options } = runtime;
  const question = typeof input.question === 'string' ? input.question.trim() : '';
  if (!question) return runtime.blockedResult('ask_user', context.targetHosts, 'question must be a non-empty string');
  const choices = isStringArray(input.options) ? input.options : undefined;
  const answer = await options.approvals.askUser(question, context.targetHosts, choices, context.signal);
  return {
    tool: 'ask_user',
    ok: true,
    summary: answer.answer ? `User answered: ${answer.answer}` : 'User did not answer',
    results: [],
    data: { answer: answer.answer ?? '' },
  };
}

const MAX_PLAN_COMMANDS = 30;

/** Validate and assess the commands of a plan; a string is the reason to refuse it. */
function plannedCommands(runtime: ToolRuntime, input: unknown, context: ToolContext): PlannedCommand[] | string {
  if (input === undefined) return [];
  if (!Array.isArray(input)) return 'commands must be an array';
  if (input.length > MAX_PLAN_COMMANDS) return `a plan may list at most ${MAX_PLAN_COMMANDS} commands`;
  const planned: PlannedCommand[] = [];
  for (const [index, item] of input.entries()) {
    const entry = (item ?? {}) as { command?: unknown; hosts?: unknown; sudo?: unknown };
    const command = typeof entry.command === 'string' ? entry.command.trim() : '';
    if (!command) return `command ${index + 1} must be a non-empty string`;
    const { hosts, blocked } = runtime.validateHosts(entry.hosts, context);
    if (blocked) return `command ${index + 1} names hosts outside the current target set: ${blocked.join(', ')}`;
    const sudo = entry.sudo === true;
    const { assessment, capabilities } = assessCommand(runtime, command, hosts, sudo);
    planned.push({
      command,
      hosts,
      sudo,
      risk: assessment.level,
      known: assessment.known,
      description: assessment.description,
      capabilities,
    });
  }
  return planned;
}

const numbers = (indexes: number[]): string => indexes.map((index) => index + 1).join(', ');

export async function proposePlan(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const { options } = runtime;
  const text = typeof input.plan === 'string' ? options.redactor.redact(input.plan.trim()) : '';
  if (!text) return runtime.blockedResult('propose_plan', context.targetHosts, 'plan must be a non-empty string');
  if (!options.approvals.planRequiresApproval()) {
    // Plan mode is read-only, so the plan is informational. Nothing can run
    // from it, which makes an approve/reject dialog meaningless.
    const plan: TaskPlan = { text, status: 'proposed' };
    runtime.emit({ type: 'plan', plan });
    return {
      tool: 'propose_plan',
      ok: true,
      summary:
        'Plan recorded for the operator. This session is in plan mode, so nothing executes. Finish with the plan as your final answer; the operator reviews it and can switch to build mode to run it.',
      results: [],
      data: { plan },
    };
  }
  const commands = plannedCommands(runtime, input.commands, context);
  if (typeof commands === 'string') return runtime.blockedResult('propose_plan', context.targetHosts, commands);
  const decision = await options.approvals.approvePlan(text, context.signal, { taskId: context.taskId, commands });
  if (!decision.approved) {
    const plan: TaskPlan = { text, status: 'rejected' };
    runtime.emit({ type: 'plan', plan });
    return {
      tool: 'propose_plan',
      ok: false,
      summary: 'The user rejected the plan. Stop and ask for new direction.',
      results: [],
      data: { plan, rejected: true },
    };
  }
  const edited = decision.editedText?.trim();
  const safeEdited = edited ? options.redactor.redact(edited) : undefined;
  // The recorded text, and so the plan hash in the audit log, covers the commands that were approved.
  const listed = commands.map(
    ({ command, hosts, sudo }, index) =>
      `${index + 1}. ${sudo ? '(sudo) ' : ''}${options.redactor.redact(command)} [${hosts.join(', ')}]`,
  );
  const fullText = listed.length > 0 ? `${text}\n\nCommands:\n${listed.join('\n')}` : text;
  const plan: TaskPlan = { text: safeEdited || fullText, status: safeEdited ? 'edited' : 'approved' };
  const { authorized } = decision;
  const asking = commands.flatMap((entry, index) =>
    entry.risk === 'read-only' || authorized.includes(index) ? [] : [index],
  );
  const permissions = [
    ...(authorized.length > 0
      ? [
          ` Approved to run once per host without asking: ${numbers(authorized)}. Send each with exactly the listed command, hosts, and sudo; anything different asks.`,
        ]
      : []),
    ...(asking.length > 0 ? [` Not covered by this approval: ${numbers(asking)}.`] : []),
  ].join('');
  runtime.emit({ type: 'plan', plan });
  return {
    tool: 'propose_plan',
    ok: true,
    summary: `Plan ${safeEdited ? 'edited and ' : ''}approved by the user. Execute it step by step.${permissions}`,
    results: [],
    data: { plan },
  };
}

export function summarize(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): ToolResult {
  const findings = typeof input.findings === 'string' ? input.findings.trim() : '';
  if (!findings) return runtime.blockedResult('summarize', context.targetHosts, 'findings must be a non-empty string');
  return {
    tool: 'summarize',
    ok: true,
    summary: runtime.options.redactor.redact(findings),
    results: [],
    data: { final: true },
  };
}

const TODO_STATUSES = new Set(['pending', 'in_progress', 'completed', 'cancelled']);

export function updateTodo(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  _context: ToolContext,
): ToolResult {
  const raw = Array.isArray(input.todos) ? input.todos : [];
  const todos = raw.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const value = item as { content?: unknown; status?: unknown };
    if (typeof value.content !== 'string' || !value.content.trim()) return [];
    if (typeof value.status !== 'string' || !TODO_STATUSES.has(value.status)) return [];
    return [{ content: value.content.trim(), status: value.status as 'pending' | 'in_progress' | 'completed' | 'cancelled' }];
  });
  if (todos.length !== raw.length) {
    return runtime.blockedResult('update_todo', [], 'each todo needs non-empty content and a valid status');
  }
  const counts = (status: string): number => todos.filter((todo) => todo.status === status).length;
  const summary = todos.length === 0
    ? 'Todos cleared'
    : `${counts('completed')}/${todos.length} completed, ${counts('in_progress')} in progress, ${counts('pending')} pending, ${counts('cancelled')} cancelled`;
  const safeTodos = todos.map((todo) => ({
    ...todo,
    content: runtime.options.redactor.redact(todo.content),
  }));
  const lines = safeTodos.map((todo, index) => `${index + 1}. [${todo.status}] ${todo.content}`);
  return {
    tool: 'update_todo',
    ok: true,
    summary: `Todos updated: ${summary}`,
    results: [
      {
        host: 'local',
        status: 'ok',
        exitCode: 0,
        durationMs: 0,
        stdout: lines.join('\n'),
        stderr: '',
      },
    ],
    data: { todos: safeTodos },
  };
}
