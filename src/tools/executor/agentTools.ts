import type { TaskPlan } from '../../core/types.js';
import { isStringArray, type ToolRuntime } from './runtime.js';
import type { ToolContext, ToolResult } from './types.js';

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
  const decision = await options.approvals.approvePlan(text, context.signal);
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
  const plan: TaskPlan = { text: safeEdited || text, status: safeEdited ? 'edited' : 'approved' };
  runtime.emit({ type: 'plan', plan });
  return {
    tool: 'propose_plan',
    ok: true,
    summary: `Plan ${safeEdited ? 'edited and ' : ''}approved by the user. Execute it step by step.`,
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
