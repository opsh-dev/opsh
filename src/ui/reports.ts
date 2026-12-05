import type { LlmModelConfig } from '../llm/config.js';
import type { OpshConfig } from '../config/types.js';
import type { ContextView } from '../agent/context.js';
import type { AuditEntry, RunRecord } from '../core/types.js';
import { modelDisplay } from '../llm/registry.js';
import type { LLMMessage } from '../llm/types.js';
import { tailAuditFile } from '../safety/audit.js';
import type { RunSupervisor } from '../tools/runs/supervisor.js';
import { GLYPHS } from './design.js';
import { countLabel, formatContextUsage, formatDuration, formatStatus, formatTokens, type Tone } from './format.js';
import type { UIState } from './state.js';
import type { TranscriptItem } from './transcript/types.js';

export interface ReporterDeps {
  getState: () => UIState;
  hostCount: () => number;
  report: (title: string, text: string, tone?: Tone, footer?: string) => void;
  notice: (text: string, tone?: Tone) => void;
  error: (text: string) => void;
  addTranscript: (item: TranscriptItem) => void;
  nextTranscriptId: () => string;
  contextMessages: () => LLMMessage[];
  contextView: () => ContextView;
  activeModel: () => LlmModelConfig | undefined;
  config: () => OpshConfig;
  /** Live run registry. */
  runs: () => RunSupervisor;
  /** Durable run history from previous processes. */
  runHistory: () => Promise<RunRecord[]>;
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

/** Wrap at spaces (or hard-break long URLs/tokens) without losing structure. */
function wrapText(text: string, width: number): string[] {
  const limit = Math.max(8, width);
  const lines: string[] = [];
  for (const paragraph of text.replace(/\r\n/g, '\n').split('\n')) {
    if (paragraph.length <= limit) {
      lines.push(paragraph);
      continue;
    }
    let rest = paragraph;
    while (rest.length > limit) {
      const cut = rest.lastIndexOf(' ', limit);
      const at = cut > 0 ? cut : limit;
      lines.push(rest.slice(0, at));
      rest = rest.slice(at).replace(/^\s+/, '');
    }
    if (rest) lines.push(rest);
  }
  return lines.length > 0 ? lines : [''];
}

/** Aligned label/value rows with wrapped continuation lines. */
function formatKeyValues(rows: ReadonlyArray<readonly [string, string]>, width: number): string {
  const labelWidth = Math.max(...rows.map(([label]) => label.length));
  const prefixWidth = labelWidth + 2;
  const valueWidth = Math.max(8, width - prefixWidth);
  return rows
    .map(([label, value]) => {
      const wrapped = wrapText(value, valueWidth);
      return [
        `${label.padEnd(labelWidth)}  ${wrapped[0] ?? ''}`,
        ...wrapped.slice(1).map((line) => `${' '.repeat(prefixWidth)}${line}`),
      ].join('\n');
    })
    .join('\n');
}

/** Structured, read-only views rendered as transcript report blocks. */
export class Reporter {
  constructor(private readonly deps: ReporterDeps) {}

  /** Approximate content width of the transcript pane. */
  private availableWidth(): number {
    const state = this.deps.getState();
    const columns = process.stdout.columns ?? 100;
    const sidebarWidth = state.sidebarHidden
      ? 0
      : (state.sidebarWidth ??
        Math.min(32, Math.max(21, Math.floor((columns - 2) * 0.25))));
    return Math.max(24, columns - sidebarWidth - 8);
  }

  showContext(): void {
    const view = this.deps.contextView();
    const messages = view.messages.length > 0 ? view.messages : this.deps.contextMessages();
    if (messages.length === 0) {
      this.deps.notice(
        'Agent context is empty. It is populated after the first task, saved with the session, and cleared by /clear.',
      );
      return;
    }

    const body = messages
      .map(
        (message, index) =>
          `${index + 1}. ${message.role}\n${indentLines(contextMessageText(message.content), '   ')}`,
      )
      .join('\n\n');
    this.deps.report(
      'Agent context',
      body,
      'info',
      `Saved with the session · ~${view.estimatedTokens} tokens · ${countLabel(view.turns.length, 'retained turn')} · /sessions resumes it · /clear clears it`,
    );
  }

  showStatus(): void {    const state = this.deps.getState();
    const model = this.deps.activeModel();
    const connected = state.hosts.filter((host) => host.status === 'connected').length;
    const usage = state.usage;
    // `inputTokens` includes cache reads and writes. Showing the uncached part
    // separately keeps a cached task from looking like new input spend.
    const cacheRead = usage.cacheReadTokens ?? 0;
    const cacheWrite = usage.cacheWriteTokens ?? 0;
    const cached = cacheRead + cacheWrite;
    const uncached = Math.max(0, usage.inputTokens - cached);
    const cacheLabel = cached > 0
      ? ` + ${cached} cached${cacheWrite > 0 ? ` (${cacheWrite} written)` : ''}`
      : '';
    const contextMessages = countLabel(this.deps.contextMessages().length, 'message');
    const context =
      state.contextWindow > 0
        ? `${formatContextUsage(state.contextTokens, state.contextWindow)} · ${contextMessages}`
        : `${formatTokens(state.contextTokens)} tok · window unknown · ${contextMessages}`;
    const rows: Array<[string, string]> = [
      ['mode', `${formatStatus(state.approvalMode)}${state.approvalLocked ? ' (locked)' : ''}`],
      ['model', model ? modelDisplay(model) : '(no model configured)'],
      ['effort', state.effort],
      ['context', context],
      ['target', `${state.targetExpression} (${state.targetHosts.length}/${this.deps.hostCount()} hosts)`],
      ['hosts', `${connected}/${this.deps.hostCount()} connected`],
      [
        'tokens',
        `${uncached} in${cacheLabel} / ${usage.outputTokens} out · $${usage.costUsd.toFixed(4)}`,
      ],
    ];
    this.deps.report('Status', formatKeyValues(rows, this.availableWidth()));
  }

  async showRuns(): Promise<void> {
    const live = this.deps.runs().list();
    const liveIds = new Set(live.map((record) => record.id));
    let history: RunRecord[] = [];
    try {
      history = (await this.deps.runHistory()).filter((record) => !liveIds.has(record.id));
    } catch {
      // History is best effort; the live registry still answers.
    }
    const records = [...live, ...history]
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, 15);
    if (records.length === 0) {
      this.deps.notice('No command runs recorded yet. Run a command or use /run.');
      return;
    }
    const idWidth = Math.max(...records.map((record) => record.id.length));
    const hostWidth = Math.max(...records.map((record) => record.host.length));
    const body = records
      .map((record) => {
        const when = record.startedAt.slice(11, 19) || record.startedAt;
        const exit =
          record.exitCode === null || record.exitCode === undefined
            ? GLYPHS.dash
            : String(record.exitCode);
        const duration =
          record.durationMs === undefined ? GLYPHS.dash : formatDuration(record.durationMs);
        return `${record.id.padEnd(idWidth)} ${when} ${formatStatus(record.status).padEnd(11)} ${record.host.padEnd(hostWidth)} exit=${exit.padEnd(4)} ${duration.padEnd(8)} ${record.command}`;
      })
      .join('\n');
    this.deps.report(
      'Command runs',
      body,
      undefined,
      'Live runs stop with their task · opsh runs list · opsh runs kill <id> --yes',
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
    const exitOf = (entry: AuditEntry): string =>
      entry.timedOut
        ? 'timeout'
        : entry.exitCode === null || entry.exitCode === undefined
          ? GLYPHS.dash
          : String(entry.exitCode);
    const header = `${'TIME'.padEnd(8)}  ${'HOST'.padEnd(hostWidth)}  ${'RISK'.padEnd(riskWidth)}  ${'BY'.padEnd(byWidth)}  ${'EXIT'.padEnd(7)}  DURATION  COMMAND`;
    const rows = entries.map((entry) => {
      return `${timeOf(entry).padEnd(8)}  ${String(entry.host ?? '?').padEnd(hostWidth)}  ${formatStatus(entry.risk ?? 'unknown').padEnd(riskWidth)}  ${String(entry.approvalSource ?? '?').padEnd(byWidth)}  ${exitOf(entry).padEnd(7)}  ${formatDuration(entry.durationMs ?? 0).padEnd(8)}  ${entry.command ?? ''}`;
    });
    const available = this.availableWidth();
    const tableWidth = Math.max(header.length, ...rows.map((line) => line.length));
    const body =
      tableWidth <= available
        ? [header, ...rows].join('\n')
        : entries
            .map((entry) => {
              const commandLines = wrapText(entry.command ?? '', Math.max(8, available - 14));
              const lines = [
                `${timeOf(entry)}  ${String(entry.host ?? '?')}`,
                `    risk      ${formatStatus(entry.risk ?? 'unknown')}`,
                `    approval  ${String(entry.approvalSource ?? '?')}`,
                `    exit      ${exitOf(entry)} · ${formatDuration(entry.durationMs ?? 0)}`,
                `    command   ${commandLines[0] ?? ''}`,
                ...commandLines.slice(1).map((line) => `              ${line}`),
              ];
              return lines.join('\n');
            })
            .join('\n\n');
    this.deps.report(
      'Audit log',
      body,
      'info',
      `${entries.length} most recent entries · ${path}`,
    );
  }
}
