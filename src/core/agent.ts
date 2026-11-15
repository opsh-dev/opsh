import fs from 'node:fs/promises';
import path from 'node:path';
import type { HostConfig } from '../config/types.js';
import type { ApprovalManager } from '../safety/approval.js';
import type { Redactor } from '../safety/redaction.js';
import type { LLMContentBlock, LLMMessage, LLMProvider, LLMToolUseBlock } from '../llm/types.js';
import { toReasoningEffort, type EffortSetting, type ReasoningEffort } from '../llm/effort.js';
import type { ToolExecutor, ToolResult, ToolStreamEvent } from '../tools/executor.js';
import { toolResultForModel } from '../tools/executor.js';
import { toolsForMode } from '../tools/definitions.js';
import type { ConnectionStatus, TaskRecord, TaskPlan } from './types.js';
import { newTaskId, UserError } from '../util/misc.js';

export type AgentEvent =
  | { type: 'task-start'; task: TaskRecord }
  | { type: 'assistant-text'; text: string }
  | { type: 'thinking-text'; text: string }
  | { type: 'tool-event'; event: ToolStreamEvent }
  | { type: 'plan'; plan: TaskPlan }
  | { type: 'usage'; inputTokens: number; outputTokens: number; costUsd: number }
  | { type: 'notice'; message: string }
  | { type: 'error'; message: string }
  | { type: 'task-end'; task: TaskRecord };

export interface AgentEngineOptions {
  provider?: LLMProvider;
  executor: ToolExecutor;
  approvals: ApprovalManager;
  redactor: Redactor;
  hosts: HostConfig[];
  getStatus?: (host: string) => ConnectionStatus;
  maxToolIterations: number;
  maxTokens: number;
  temperature: number;
  reasoningEffort?: ReasoningEffort;
  maxTokensPerTask: number;
  maxCostUsd: number;
  inputCostPerMTok: number;
  outputCostPerMTok: number;
  confirmThreshold: number;
  confirmMultiHost: boolean;
  planFirst: boolean;
  prepareHosts?: (hosts: string[], signal: AbortSignal) => Promise<void>;
  tasksDir: string;
  onEvent?: (event: AgentEvent) => void;
}

export interface RunTaskOptions {
  prompt: string;
  targetExpression: string;
  targetHosts: string[];
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
}

export interface DirectCommandOptions {
  command: string;
  prompt?: string;
  targetExpression: string;
  targetHosts: string[];
  sudo?: boolean;
  timeout?: number;
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
}

function hostMetadata(hosts: HostConfig[], target: Set<string>, status?: (host: string) => ConnectionStatus): string {
  return hosts
    .map((host) => {
      const selected = target.has(host.name) ? 'TARGET' : 'not-target';
      const state = status?.(host.name) ?? 'unknown';
      return `- ${host.name} (${host.user}@${host.address}:${host.port}) tags=[${host.tags.join(', ')}] group=${host.group ?? '-'} status=${state} ${selected}`;
    })
    .join('\n');
}

function buildSystemPrompt(options: {
  targetExpression: string;
  targetHosts: string[];
  hosts: HostConfig[];
  getStatus?: (host: string) => ConnectionStatus;
  planFirst: boolean;
  readOnly: boolean;
}): string {
  const target = new Set(options.targetHosts);
  const mode = options.readOnly
    ? `
MODE: READ-ONLY (planning)
This session cannot modify anything. The engine rejects write_file and every modifying or destructive command.
- Investigate with read-only commands and read_file only.
- When a change is needed, call propose_plan with the concrete steps, then finish with summarize.
- The operator can switch to another approval policy to execute the plan.
`
    : '';
  return `You are opsh, an expert Linux systems operator assistant running in a terminal. You help a human operator run commands on real remote servers over SSH.

CURRENT TARGET SET: "${options.targetExpression}" = ${options.targetHosts.join(', ') || '(none)'}

HOST INVENTORY (metadata only; no secrets):
${hostMetadata(options.hosts, target, options.getStatus)}
${mode}
HARD SAFETY RULES:
- You may only name hosts listed in CURRENT TARGET SET in tool calls. The engine enforces this and rejects everything else.
- Never try to bypass, disable, or weaken approvals, risk classification, sudo prompts, or target restrictions.
- Prefer read-only diagnostics. Explain any modifying or destructive action and why it is needed. Destructive actions require explicit user approval.
- Never put passwords, tokens, private keys, or API keys in commands, files, or answers. If a secret is needed, use ask_user.
- Do not invent command output. Report failures, timeouts, skipped/disconnected hosts, and truncation honestly.
- Every command needs a reasonable timeout. Remote processes are killed on timeout.
- If a command was denied, do not retry it or a trivial variation of it; ask what to do instead.

WORKFLOW:
- For multi-host tasks or anything requiring several steps, call propose_plan first with a short numbered plan. The user can edit, approve, or reject it. If the target set has multiple hosts, the engine will refuse run_command/write_file until a plan is approved.${options.readOnly ? ' In this read-only session a plan is required for any proposed change.' : options.planFirst ? '' : ' (planning is currently optional)'}
- Execute approved steps in order, using results from one step to inform the next.
- When done, call summarize exactly once with per-host findings, failures/skips, and recommended next actions. Keep it concise and operational.
- If a result is truncated, say so and request a narrower command if more detail is essential.
- If you need a decision, use ask_user.
`;
}

function textFrom(content: LLMContentBlock[]): string {
  return content
    .filter((block): block is Extract<LLMContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

export class AgentEngine {
  private history: LLMMessage[] = [];
  private currentTask?: TaskRecord;
  private currentOnEvent?: (event: AgentEvent) => void;
  private provider?: LLMProvider;
  private inputCostPerMTok: number;
  private outputCostPerMTok: number;
  private reasoningEffort?: ReasoningEffort;
  private readOnly = false;

  constructor(private readonly options: AgentEngineOptions) {
    this.provider = options.provider;
    this.inputCostPerMTok = options.inputCostPerMTok;
    this.outputCostPerMTok = options.outputCostPerMTok;
    this.reasoningEffort = options.reasoningEffort;
    this.options.executor.setEventHandlers({
      onEvent: (event) => this.toolEvent(event),
      onCommandResult: (result) => {
        this.currentTask?.commandResults.push(result);
      },
    });
  }

  setProvider(provider: LLMProvider): void {
    this.provider = provider;
  }

  clearProvider(): void {
    this.provider = undefined;
  }

  setPricing(inputPerMTok: number, outputPerMTok: number): void {
    this.inputCostPerMTok = inputPerMTok;
    this.outputCostPerMTok = outputPerMTok;
  }

  setApprovalPolicy(confirmMultiHost: boolean, planFirst: boolean): void {
    this.options.confirmMultiHost = confirmMultiHost;
    this.options.planFirst = planFirst;
  }

  setReasoningEffort(effort: EffortSetting): void {
    this.reasoningEffort = toReasoningEffort(effort);
  }

  /** Messages retained for cross-task context. This is in-memory only. */
  contextMessages(): LLMMessage[] {
    return structuredClone(this.history);
  }

  /** Clear the cross-task context without touching transcripts or task files. */
  clearContext(): void {
    this.history = [];
  }

  hasProvider(): boolean {
    return this.provider !== undefined;
  }

  emit(event: AgentEvent): void {
    if (this.currentOnEvent) this.currentOnEvent(event);
    else this.options.onEvent?.(event);
  }

  private toolEvent(event: ToolStreamEvent): void {
    this.emit({ type: 'tool-event', event });
    if (event.type === 'plan') this.emit({ type: 'plan', plan: event.plan });
  }

  async runTask(run: RunTaskOptions): Promise<TaskRecord> {
    const provider = this.provider;
    if (!provider) {
      throw new UserError(
        'opsh: no LLM provider is configured. Add a model under llm.models and select it with /model, or use /run for a direct command.',
      );
    }
    const onEvent = run.onEvent;
    const task: TaskRecord = {
      id: newTaskId(),
      prompt: this.options.redactor.redact(run.prompt),
      targetExpression: run.targetExpression,
      targetHosts: run.targetHosts,
      startedAt: new Date().toISOString(),
      commandResults: [],
      toolCalls: [],
      iterations: 0,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      status: 'running',
    };
    this.currentTask = task;
    this.currentOnEvent = onEvent;
    this.options.approvals.resetTask(task.id);
    this.readOnly = this.options.approvals.getProfile() === 'read-only';
    this.emit({ type: 'task-start', task });

    const targetSet = new Set(run.targetHosts);
    const abort = new AbortController();
    const onAbort = (): void => abort.abort();
    run.signal?.addEventListener('abort', onAbort, { once: true });
    const signal = abort.signal;

    if (run.targetHosts.length === 0) {
      task.status = 'failed';
      task.summary = 'The target set is empty. Select hosts with /target or Space in the sidebar.';
      return this.finish(task, signal, run.signal, onAbort);
    }

    try {
      if (this.options.prepareHosts) {
        await this.options.prepareHosts(run.targetHosts, signal);
      }
      if (this.options.getStatus) {
        const connectedCount = run.targetHosts.filter((name) => this.options.getStatus!(name) === 'connected').length;
        if (connectedCount === 0) {
          task.status = 'cancelled';
          task.summary =
            'All hosts in the target set are disconnected. Nothing was executed. Connect hosts with /connect or the sidebar, then retry.';
          return this.finish(task, signal, run.signal, onAbort);
        }
      }
      if (
        this.options.confirmMultiHost &&
        run.targetHosts.length > this.options.confirmThreshold
      ) {
        const confirmation = await this.options.approvals.confirmTargetSet(
          task.id,
          run.targetHosts,
          run.targetExpression,
          signal,
        );
        if (!confirmation.approved) {
          task.status = 'cancelled';
          task.summary = `Target set was not approved: ${confirmation.reason ?? 'denied'}`;
          return this.finish(task, signal, run.signal, onAbort);
        }
      }

      const system = buildSystemPrompt({
        targetExpression: run.targetExpression,
        targetHosts: run.targetHosts,
        hosts: this.options.hosts,
        ...(this.options.getStatus ? { getStatus: this.options.getStatus } : {}),
        planFirst: this.options.planFirst,
        readOnly: this.readOnly,
      });

      const userContent: LLMContentBlock[] = [
        {
          type: 'text',
          text: this.options.redactor.redact(run.prompt),
        },
      ];
      const messages: LLMMessage[] = [...this.history, { role: 'user', content: userContent }];
      let finalSummary: string | undefined;
      let planApproved = false;
      let lastText = '';

      while (task.iterations < this.options.maxToolIterations) {
        if (signal.aborted) {
          task.status = 'cancelled';
          task.summary = 'Task cancelled by the operator.';
          break;
        }
        task.iterations++;
        const response = await provider.stream(
          {
            system,
            messages,
            tools: toolsForMode(this.readOnly),
            maxTokens: this.options.maxTokens,
            temperature: this.options.temperature,
            ...(this.reasoningEffort ? { reasoningEffort: this.reasoningEffort } : {}),
          },
          (streamEvent) => {
            if (streamEvent.type === 'text-delta') {
              const safeText = this.options.redactor.redact(streamEvent.text);
              lastText += safeText;
              this.emit({ type: 'assistant-text', text: safeText });
            } else if (streamEvent.type === 'thinking-delta') {
              this.emit({
                type: 'thinking-text',
                text: this.options.redactor.redact(streamEvent.text),
              });
            }
          },
          signal,
        );

        task.usage.inputTokens += response.usage.inputTokens;
        task.usage.outputTokens += response.usage.outputTokens;
        task.usage.costUsd =
          (task.usage.inputTokens / 1_000_000) * this.inputCostPerMTok +
          (task.usage.outputTokens / 1_000_000) * this.outputCostPerMTok;
        this.emit({
          type: 'usage',
          inputTokens: task.usage.inputTokens,
          outputTokens: task.usage.outputTokens,
          costUsd: task.usage.costUsd,
        });
        if (task.usage.inputTokens + task.usage.outputTokens > this.options.maxTokensPerTask) {
          throw new UserError(
            `opsh: task token cap reached (${task.usage.inputTokens + task.usage.outputTokens} > ${this.options.maxTokensPerTask}).`,
          );
        }
        if (this.options.maxCostUsd > 0 && task.usage.costUsd > this.options.maxCostUsd) {
          throw new UserError(`opsh: task cost cap reached ($${task.usage.costUsd.toFixed(4)} > $${this.options.maxCostUsd}).`);
        }

        const assistantText = this.options.redactor.redact(textFrom(response.content));
        if (assistantText) lastText = assistantText;
        const safeAssistantContent: LLMContentBlock[] = response.content.map((block) => {
          if (block.type === 'text') return { type: 'text', text: this.options.redactor.redact(block.text) };
          if (block.type === 'tool_use') {
            return { ...block, input: this.options.redactor.redactObject(block.input) };
          }
          // Thinking blocks carry provider signatures. Do not alter them; they
          // are not persisted in task history, only passed back to the model.
          return block;
        });
        messages.push({ role: 'assistant', content: safeAssistantContent });
        const toolUses = response.content.filter((block): block is LLMToolUseBlock => block.type === 'tool_use');
        if (toolUses.length === 0) {
          finalSummary = assistantText || lastText || 'Task complete.';
          break;
        }

        const toolResults: LLMContentBlock[] = [];
        let shouldStop = false;
        for (const toolUse of toolUses) {
          if (signal.aborted) {
            toolResults.push({
              type: 'tool_result',
              tool_use_id: toolUse.id,
              content: 'Cancelled by operator before execution.',
              is_error: true,
            });
            shouldStop = true;
            break;
          }
          if (
            this.options.planFirst &&
            run.targetHosts.length > 1 &&
            !planApproved &&
            (toolUse.name === 'run_command' || toolUse.name === 'write_file')
          ) {
            toolResults.push({
              type: 'tool_result',
              tool_use_id: toolUse.id,
              content:
                'BLOCKED: a plan is required before running or writing on a multi-host target. Call propose_plan first.',
              is_error: true,
            });
            continue;
          }

          let result: ToolResult;
          try {
            result = await this.executeTool(toolUse, task, targetSet, run, signal);
          } catch (error) {
            const message = this.options.redactor.redact(error instanceof Error ? error.message : String(error));
            result = {
              tool: toolUse.name,
              ok: false,
              summary: message,
              results: [],
            };
          }
          task.toolCalls.push({
            id: toolUse.id,
            name: toolUse.name,
            input: this.options.redactor.redactObject(toolUse.input),
            result,
          });
          toolResults.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            content: toolResultForModel(result, this.options.redactor),
            ...(result.ok ? {} : { is_error: true }),
          });
          if (toolUse.name === 'propose_plan') {
            const plan = (result.data as { plan?: TaskPlan } | undefined)?.plan;
            if (plan?.status === 'approved' || plan?.status === 'edited') planApproved = true;
            if (plan?.status === 'rejected') {
              task.plan = plan;
              task.status = 'cancelled';
              task.summary = 'Plan rejected by the operator.';
              shouldStop = true;
              break;
            }
            if (plan) task.plan = plan;
          }
          if (toolUse.name === 'summarize' && result.ok) {
            finalSummary = result.summary;
            shouldStop = true;
            break;
          }
        }
        if (shouldStop) break;
        messages.push({ role: 'user', content: toolResults });
      }

      if (task.iterations >= this.options.maxToolIterations && !finalSummary && task.status === 'running') {
        throw new UserError(`opsh: tool-call iteration cap reached (${this.options.maxToolIterations}).`);
      }
      if (task.status === 'running') {
        task.status = signal.aborted ? 'cancelled' : 'completed';
        task.summary = signal.aborted ? 'Task cancelled by the operator.' : finalSummary ?? lastText ?? 'Task complete.';
        task.endedAt = new Date().toISOString();
      }
    } catch (error) {
      task.status = signal.aborted ? 'cancelled' : 'failed';
      task.endedAt = new Date().toISOString();
      task.summary = signal.aborted
        ? 'Task cancelled by the operator.'
        : this.options.redactor.redact(error instanceof Error ? error.message : String(error));
      this.emit({ type: 'error', message: task.summary });
    }

    return this.finish(task, signal, run.signal, onAbort);
  }

  /**
   * Run one operator-supplied command without invoking the LLM.
   * The same target, risk, approval, timeout, audit, and redaction gates apply.
   */
  async runDirectCommand(run: DirectCommandOptions): Promise<TaskRecord> {
    const onEvent = run.onEvent;
    const command = run.command.trim();
    const prompt = run.prompt ?? `$ ${command}`;
    const task: TaskRecord = {
      id: newTaskId(),
      prompt: this.options.redactor.redact(prompt),
      targetExpression: run.targetExpression,
      targetHosts: run.targetHosts,
      startedAt: new Date().toISOString(),
      commandResults: [],
      toolCalls: [],
      iterations: 1,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      status: 'running',
    };
    this.currentTask = task;
    this.currentOnEvent = onEvent;
    this.options.approvals.resetTask(task.id);
    this.emit({ type: 'task-start', task });

    const targetSet = new Set(run.targetHosts);
    const abort = new AbortController();
    const onAbort = (): void => abort.abort();
    run.signal?.addEventListener('abort', onAbort, { once: true });
    const signal = abort.signal;

    if (!command) {
      task.status = 'failed';
      task.summary = 'No command was supplied. Usage: /run [--sudo] [--timeout seconds] <command>';
      return this.finish(task, signal, run.signal, onAbort);
    }
    if (run.targetHosts.length === 0) {
      task.status = 'failed';
      task.summary = 'The target set is empty. Select hosts with /target or Space in the sidebar.';
      return this.finish(task, signal, run.signal, onAbort);
    }

    try {
      if (this.options.prepareHosts) await this.options.prepareHosts(run.targetHosts, signal);
      if (this.options.getStatus) {
        const connectedCount = run.targetHosts.filter((name) => this.options.getStatus!(name) === 'connected').length;
        if (connectedCount === 0) {
          task.status = 'cancelled';
          task.summary =
            'All hosts in the target set are disconnected. Nothing was executed. Connect hosts with /connect or the sidebar, then retry.';
          return this.finish(task, signal, run.signal, onAbort);
        }
      }
      if (this.options.confirmMultiHost && run.targetHosts.length > this.options.confirmThreshold) {
        const confirmation = await this.options.approvals.confirmTargetSet(
          task.id,
          run.targetHosts,
          run.targetExpression,
          signal,
        );
        if (!confirmation.approved) {
          task.status = 'cancelled';
          task.summary = `Target set was not approved: ${confirmation.reason ?? 'denied'}`;
          return this.finish(task, signal, run.signal, onAbort);
        }
      }

      const result = await this.options.executor.runCommand(
        {
          hosts: run.targetHosts,
          command,
          ...(run.sudo ? { sudo: true } : {}),
          ...(run.timeout ? { timeout: run.timeout } : {}),
        },
        {
          taskId: task.id,
          prompt,
          targetExpression: run.targetExpression,
          targetHosts: run.targetHosts,
          targetSet,
          signal,
        },
      );
      task.toolCalls.push({
        id: `direct-${Date.now()}`,
        name: 'run_command',
        input: this.options.redactor.redactObject({
          hosts: run.targetHosts,
          command,
          ...(run.sudo ? { sudo: true } : {}),
          ...(run.timeout ? { timeout: run.timeout } : {}),
        }),
        result,
      });
      task.summary = this.options.redactor.redact(result.summary);
      task.status = task.commandResults.length > 0 ? 'completed' : 'cancelled';
      task.endedAt = new Date().toISOString();
    } catch (error) {
      task.status = signal.aborted ? 'cancelled' : 'failed';
      task.summary = signal.aborted
        ? 'Task cancelled by the operator.'
        : this.options.redactor.redact(error instanceof Error ? error.message : String(error));
      this.emit({ type: 'error', message: task.summary });
    }

    return this.finish(task, signal, run.signal, onAbort);
  }

  private executeTool(
    toolUse: LLMToolUseBlock,
    task: TaskRecord,
    targetSet: Set<string>,
    run: RunTaskOptions,
    signal: AbortSignal,
  ): Promise<ToolResult> | ToolResult {
    const context = {
      taskId: task.id,
      prompt: run.prompt,
      targetExpression: run.targetExpression,
      targetHosts: run.targetHosts,
      targetSet,
      signal,
      ...(task.plan ? { plan: task.plan } : {}),
    };
    switch (toolUse.name) {
      case 'run_command':
        return this.options.executor.runCommand(toolUse.input, context);
      case 'read_file':
        return this.options.executor.readFile(toolUse.input, context);
      case 'write_file':
        if (this.readOnly) {
          return {
            tool: 'write_file',
            ok: false,
            summary:
              'BLOCKED: this session is read-only. Switch to another approval policy to write files.',
            results: [],
          };
        }
        return this.options.executor.writeFile(toolUse.input, context);
      case 'ask_user':
        return this.options.executor.askUser(toolUse.input, context);
      case 'propose_plan':
        return this.options.executor.proposePlan(toolUse.input, context);
      case 'summarize':
        return this.options.executor.summarize(toolUse.input, context);
      default:
        return {
          tool: toolUse.name,
          ok: false,
          summary: `Unknown tool "${toolUse.name}".`,
          results: [],
        };
    }
  }

  private async finish(
    task: TaskRecord,
    signal: AbortSignal,
    originalSignal: AbortSignal | undefined,
    onAbort: () => void,
  ): Promise<TaskRecord> {
    originalSignal?.removeEventListener('abort', onAbort);
    task.endedAt = task.endedAt ?? new Date().toISOString();
    if (task.status === 'running') task.status = 'completed';
    this.options.approvals.resetTask(task.id);
    if (task.summary) {
      const planText =
        task.plan && task.plan.status !== 'rejected' && !task.summary.includes(task.plan.text)
          ? `\n\nPlan (${task.plan.status}):\n${task.plan.text}`
          : '';
      this.history.push({ role: 'user', content: [{ type: 'text', text: task.prompt }] });
      this.history.push({
        role: 'assistant',
        content: [
          { type: 'text', text: this.options.redactor.redact(`${task.summary}${planText}`) },
        ],
      });
      this.history = this.history.slice(-20);
    }
    try {
      await fs.mkdir(this.options.tasksDir, { recursive: true });
      await fs.writeFile(
        path.join(this.options.tasksDir, `${task.id}.json`),
        JSON.stringify(this.options.redactor.redactObject(task), null, 2),
        { mode: 0o600 },
      );
    } catch {
      // Task history is best effort; the audit log is the durable command record.
    }
    this.emit({ type: 'task-end', task });
    this.currentTask = undefined;
    this.currentOnEvent = undefined;
    return task;
  }
}
