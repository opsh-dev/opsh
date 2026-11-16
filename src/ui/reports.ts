import type { LlmModelConfig, OpshConfig } from '../config/types.js';
import type { AuditEntry, HostView } from '../core/types.js';
import { EFFORT_SETTINGS } from '../llm/effort.js';
import {
  availableModels,
  modelApiKeyEnv,
  modelCapabilities,
  modelDisplay,
  modelPricing,
} from '../llm/registry.js';
import { resolveModel } from '../llm/presets.js';
import type { LLMMessage } from '../llm/types.js';
import { APPROVAL_MODES, type ApprovalMode } from '../safety/modes.js';
import { tailAuditFile } from '../safety/audit.js';
import { countLabel, formatDuration, formatStatus, type Tone } from './format.js';
import type { UIState } from './state.js';
import type { TranscriptItem } from './types.js';

export interface ReporterDeps {
  getState: () => UIState;
  hostCount: () => number;
  report: (title: string, text: string, tone?: Tone, footer?: string) => void;
  notice: (text: string, tone?: Tone) => void;
  error: (text: string) => void;
  addTranscript: (item: TranscriptItem) => void;
  nextTranscriptId: () => string;
  orderedHosts: () => HostView[];
  contextMessages: () => LLMMessage[];
  activeModel: () => LlmModelConfig | undefined;
  config: () => OpshConfig;
}

function contextMessageText(content: LLMMessage['content']): string {
  const parts: string[] = [];
  for (const block of content) {
    if (block.type === 'text') parts.push(block.text);
    else if (block.type === 'tool_use') parts.push(`[tool ${block.name}]`);
    else if (block.type === 'tool_result') parts.push('[tool result]');
    else if (block.type === 'thinking') parts.push('[thinking]');
    else if (block.type === 'redacted_thinking') parts.push('[redacted thinking]');
  }
  return parts.join('\n').trim() || '(empty)';
}

function indentLines(text: string, prefix: string): string {
  return text
    .split('\n')
    .map((line) => `${prefix}${line}`)
    .join('\n');
}

/** Structured, read-only views rendered as transcript report blocks. */
export class Reporter {
  constructor(private readonly deps: ReporterDeps) {}

  showContext(): void {
    const messages = this.deps.contextMessages();
    if (messages.length === 0) {
      this.deps.notice(
        'Agent context is empty. It is populated after the first task and cleared by /reset.',
      );
      return;
    }

    const body = messages
      .map(
        (message, index) =>
          `${index + 1}. ${message.role}\n${indentLines(contextMessageText(message.content), '   ')}`,
      )
      .join('\n\n');
    const tasks = messages.filter((message) => message.role === 'user').length;
    this.deps.report(
      'Agent context',
      body,
      'info',
      `In-memory only · ${countLabel(messages.length, 'message')} · ${countLabel(tasks, 'task')} · /reset clears it`,
    );
  }

  showStatus(): void {
    const state = this.deps.getState();
    const model = this.deps.activeModel();
    const connected = state.hosts.filter((host) => host.status === 'connected').length;
    const usage = state.usage;
    const rows: Array<[string, string]> = [
      ['policy', `${state.approvalMode}${state.approvalLocked ? ' (locked)' : ''}`],
      ['model', model ? modelDisplay(model) : '(no model configured)'],
      ['effort', state.effort],
      ['thinking', state.showThinking ? 'shown' : 'hidden'],
      ['context', countLabel(this.deps.contextMessages().length, 'message')],
      ['target', `${state.targetExpression} (${state.targetHosts.length}/${this.deps.hostCount()} hosts)`],
      ['hosts', `${connected}/${this.deps.hostCount()} connected`],
      [
        'tokens',
        `${usage.inputTokens} in / ${usage.outputTokens} out${
          usage.cacheReadTokens ? ` · ${usage.cacheReadTokens} cached` : ''
        } · $${usage.costUsd.toFixed(4)}`,
      ],
    ];
    const width = Math.max(...rows.map(([label]) => label.length));
    this.deps.report('Status', rows.map(([label, value]) => `${label.padEnd(width)}  ${value}`).join('\n'));
  }

  showEffort(): void {
    const current = this.deps.getState().effort;
    const lines = EFFORT_SETTINGS.map((level) => {
      const description =
        level === 'default'
          ? 'provider default; send no effort field'
          : level === 'low'
            ? 'faster, less reasoning'
            : level === 'medium'
              ? 'balanced reasoning'
              : 'more reasoning, slower';
      return `${level === current ? '*' : ' '} ${level.padEnd(8)} ${description}`;
    });
    this.deps.report(
      `Reasoning effort · ${current}`,
      lines.join('\n'),
      'info',
      'Saved per model. Switching models restores that model\'s setting.',
    );
  }

  showApprovalModes(): void {
    const state = this.deps.getState();
    const current = state.approvalMode;
    const lines = (Object.keys(APPROVAL_MODES) as ApprovalMode[]).map((mode) => {
      const preset = APPROVAL_MODES[mode];
      return `${mode === current ? '*' : ' '} ${mode.padEnd(9)} ${preset.description}`;
    });
    const lock = state.approvalLocked
      ? 'Read-only lock is active. /policy cannot change it; edit approval.profile and restart.'
      : '';
    const gates =
      current === 'yolo'
        ? 'No approval prompts. File writes and multi-host targets are automatic. SSH and sudo credentials still prompt when needed.'
        : current === 'read-only'
          ? 'Planning mode: no writes and no modifying or destructive commands. Switch to another policy to execute.'
          : 'Write approvals, sudo passwords, and SSH secrets always prompt.';
    this.deps.report(
      `Approval policy · ${current}${state.approvalLocked ? ' (locked)' : ''}`,
      lines.join('\n'),
      'info',
      [gates, lock].filter(Boolean).join(' '),
    );
  }

  showHosts(): void {
    const state = this.deps.getState();
    if (this.deps.hostCount() === 0) {
      this.deps.notice('No hosts configured. Add one with "a" in the sidebar or run "opsh hosts import".', 'warn');
      return;
    }
    const views = this.deps.orderedHosts();
    const nameWidth = Math.max(4, ...views.map((view) => view.host.name.length));
    const statusWidth = Math.max(6, ...views.map((view) => formatStatus(view.status).length));
    const endpointWidth = Math.max(
      8,
      ...views.map(
        (view) => `${view.host.user}@${view.host.address}:${view.host.port}`.length,
      ),
    );
    const header = `  ${'NAME'.padEnd(nameWidth)}  ${'STATUS'.padEnd(statusWidth)}  ${'ENDPOINT'.padEnd(endpointWidth)}  TAGS / GROUP`;
    const lines = views.map((view) => {
      const selected = state.targetHosts.includes(view.host.name) ? '*' : ' ';
      const endpoint = `${view.host.user}@${view.host.address}:${view.host.port}`;
      const extras = [
        ...view.host.tags.map((tag) => `tag=${tag}`),
        ...(view.host.group ? [`group=${view.host.group}`] : []),
      ].join(' ');
      const error = view.error ? `  ! ${view.error}` : '';
      return `${selected} ${view.host.name.padEnd(nameWidth)}  ${formatStatus(view.status).padEnd(statusWidth)}  ${endpoint.padEnd(endpointWidth)}  ${extras}${error}`;
    });
    this.deps.report(
      'Hosts',
      [header, ...lines].join('\n'),
      'info',
      `${state.targetHosts.length}/${this.deps.hostCount()} targeted · Space toggles · a/e/d edit`,
    );
  }

  showModels(): void {
    const models = availableModels(this.deps.config().llm);
    if (models.length === 0) {
      this.deps.notice(
        'No models configured. Add entries under llm.models in ~/.config/opsh/config.yaml (Anthropic, OpenAI, Gemini, or an OpenAI-compatible endpoint).',
        'warn',
      );
      return;
    }
    const activeModel = this.deps.activeModel();
    const config = this.deps.config();
    const resolved = models.map((model) => resolveModel(model, config.llm));
    const idWidth = Math.max(2, ...resolved.map((model) => model.id.length));
    const providerWidth = Math.max(8, ...resolved.map((model) => model.provider.length));
    const modelWidth = Math.max(5, ...resolved.map((model) => model.model.length));
    const infoOf = (model: (typeof resolved)[number]): string => {
      const pricing = modelPricing(model, config.llm);
      const caps = modelCapabilities(model);
      return `${caps ? `${caps} · ` : ''}$${pricing.inputPerMTok}/$${pricing.outputPerMTok}`;
    };
    const infoWidth = Math.max(8, ...resolved.map(infoOf).map((text) => text.length));
    const header = `  ${'ID'.padEnd(idWidth)}  ${'PROVIDER'.padEnd(providerWidth)}  ${'MODEL'.padEnd(modelWidth)}  KEY     ${'CAPS · $/MTok'.padEnd(infoWidth)}`;
    const lines: string[] = [header];
    models.forEach((_raw, index) => {
      const model = resolved[index]!;
      const active = model.id === activeModel?.id ? '*' : ' ';
      const keyEnv = modelApiKeyEnv(model);
      const keyState = keyEnv ? (process.env[keyEnv] ? 'set' : 'missing') : 'none';
      lines.push(
        `${active} ${model.id.padEnd(idWidth)}  ${model.provider.padEnd(providerWidth)}  ${model.model.padEnd(modelWidth)}  ${keyState.padEnd(7)}  ${infoOf(model)}`,
      );
      const details = [
        keyEnv && !process.env[keyEnv] ? `key: ${keyEnv} (missing)` : '',
        model.baseURL ?? '',
      ].filter(Boolean);
      if (details.length > 0) lines.push(`    ${' '.repeat(idWidth + providerWidth + modelWidth + 4)}${details.join(' · ')}`);
    });
    this.deps.report(
      'Models',
      lines.join('\n'),
      'info',
      'Switch with /model <id>. Presets fill baseURL/apiKeyEnv; see docs/MODELS.md.',
    );
  }

  async showAudit(): Promise<void> {
    const path = this.deps.config().audit.path;
    const lines: string[] = [];
    try {
      for await (const line of tailAuditFile(path, false)) lines.push(line);
    } catch (error) {
      this.deps.error(`Could not read audit log: ${(error as Error).message}`);
      return;
    }
    const tail = lines.slice(-15);
    if (tail.length === 0) {
      this.deps.notice(`Audit log is empty: ${path}`);
      return;
    }

    const entries: AuditEntry[] = [];
    for (const line of tail) {
      try {
        const parsed: unknown = JSON.parse(line);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('audit entry is not an object');
        }
        entries.push(parsed as AuditEntry);
      } catch {
        this.deps.addTranscript({
          id: this.deps.nextTranscriptId(),
          kind: 'audit',
          text: tail.join('\n'),
          at: Date.now(),
        });
        return;
      }
    }

    const timeOf = (entry: AuditEntry): string => String(entry.ts ?? '').slice(11, 19) || String(entry.ts ?? '?');
    const hostWidth = Math.max(4, ...entries.map((entry) => String(entry.host ?? '?').length));
    const riskWidth = Math.max(6, ...entries.map((entry) => formatStatus(entry.risk ?? 'unknown').length));
    const byWidth = Math.max(2, ...entries.map((entry) => String(entry.approvalSource ?? '?').length));
    const header = `${'TIME'.padEnd(8)}  ${'HOST'.padEnd(hostWidth)}  ${'RISK'.padEnd(riskWidth)}  ${'BY'.padEnd(byWidth)}  ${'EXIT'.padEnd(7)}  DURATION  COMMAND`;
    const rows = entries.map((entry) => {
      const exit =
        entry.timedOut ? 'timeout' : entry.exitCode === null || entry.exitCode === undefined ? '—' : String(entry.exitCode);
      return `${timeOf(entry).padEnd(8)}  ${String(entry.host ?? '?').padEnd(hostWidth)}  ${formatStatus(entry.risk ?? 'unknown').padEnd(riskWidth)}  ${String(entry.approvalSource ?? '?').padEnd(byWidth)}  ${exit.padEnd(7)}  ${formatDuration(entry.durationMs ?? 0).padEnd(8)}  ${entry.command ?? ''}`;
    });
    this.deps.report(
      'Audit log',
      [header, ...rows].join('\n'),
      'info',
      `${entries.length} most recent entries · ${path}`,
    );
  }
}
