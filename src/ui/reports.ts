import type { LlmModelConfig, OpshConfig } from '../config/types.js';
import type { AuditEntry, HostView } from '../core/types.js';
import { modelDisplay } from '../llm/registry.js';
import type { LLMMessage } from '../llm/types.js';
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
        Math.min(32, Math.max(21, Math.floor((columns - 1) * 0.25))));
    return Math.max(24, columns - sidebarWidth - 8);
  }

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
    this.deps.report('Status', formatKeyValues(rows, this.availableWidth()));
  }

  showHosts(): void {
    const state = this.deps.getState();
    if (this.deps.hostCount() === 0) {
      this.deps.notice('No hosts configured. Add one with "a" in the sidebar or run "opsh hosts import".', 'warn');
      return;
    }
    const views = this.deps.orderedHosts();
    const available = this.availableWidth();
    const nameWidth = Math.max(4, ...views.map((view) => view.host.name.length));
    const statusWidth = Math.max(6, ...views.map((view) => formatStatus(view.status).length));
    const endpointWidth = Math.max(
      8,
      ...views.map(
        (view) => `${view.host.user}@${view.host.address}:${view.host.port}`.length,
      ),
    );
    const header = `  ${'NAME'.padEnd(nameWidth)}  ${'STATUS'.padEnd(statusWidth)}  ${'ENDPOINT'.padEnd(endpointWidth)}  TAGS / GROUP`;
    const tableLines = views.map((view) => {
      const selected = state.targetHosts.includes(view.host.name) ? '*' : ' ';
      const endpoint = `${view.host.user}@${view.host.address}:${view.host.port}`;
      const extras = [
        ...view.host.tags.map((tag) => `tag=${tag}`),
        ...(view.host.group ? [`group=${view.host.group}`] : []),
      ].join(' ');
      const error = view.error ? `  ! ${view.error}` : '';
      return `${selected} ${view.host.name.padEnd(nameWidth)}  ${formatStatus(view.status).padEnd(statusWidth)}  ${endpoint.padEnd(endpointWidth)}  ${extras}${error}`;
    });
    const tableWidth = Math.max(header.length, ...tableLines.map((line) => line.length));
    let body: string;
    if (tableWidth <= available) {
      body = [header, ...tableLines].join('\n');
    } else {
      // Long endpoints and errors become labeled fields in narrow panes.
      body = views
        .map((view) => {
          const selected = state.targetHosts.includes(view.host.name) ? '*' : ' ';
          const endpoint = `${view.host.user}@${view.host.address}:${view.host.port}`;
          const lines = [
            `${selected} ${view.host.name}`,
            `    status    ${formatStatus(view.status)}`,
            `    endpoint  ${endpoint}`,
          ];
          if (view.host.tags.length > 0) {
            lines.push(`    tags      ${view.host.tags.map((tag) => `tag=${tag}`).join(' ')}`);
          }
          if (view.host.group) lines.push(`    group     ${view.host.group}`);
          if (view.error) lines.push(`    error     ${view.error}`);
          return lines.join('\n');
        })
        .join('\n\n');
    }
    this.deps.report(
      'Hosts',
      body,
      'info',
      `${state.targetHosts.length}/${this.deps.hostCount()} targeted · Space toggles · a/e/d edit`,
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
          ? '—'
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
