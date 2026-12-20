import type { LlmModelConfig } from '../llm/config.js';
import type { OpshConfig } from '../config/types.js';
import type { ContextView } from '../schema/session.js';
import type { ContextSources } from '../schema/context.js';
import type { AuditEntry } from '../core/types.js';
import { loadContextSources } from '../agent/contextSources.js';
import type { CustomCommand } from '../agent/customCommands.js';
import { modelDisplay } from '../llm/registry.js';
import type { LLMMessage } from '../llm/types.js';
import type { Redactor } from '../safety/redaction.js';
import { tailAuditFile } from '../safety/audit.js';
import { shortenHomePath } from '../util/paths.js';
import { GLYPHS } from './design.js';
import { countLabel, formatContextUsage, formatDuration, formatStatus, formatTokens } from './format.js';
import type { UiErrorDeps, UiNoticeDeps, UiStateDeps } from './controllerDeps.js';
import type { McpChoice, PackageChoice } from './menu/menu.js';

export interface ReporterDeps extends UiStateDeps, UiNoticeDeps, UiErrorDeps {
  hostCount: () => number;
  /** Open a floating, scrollable report. */
  openReport: (title: string, body: string, subtitle?: string) => void;
  contextMessages: () => LLMMessage[];
  contextView: () => ContextView;
  activeModel: () => LlmModelConfig | undefined;
  config: () => OpshConfig;
  redactor: () => Redactor;
  customCommands: () => readonly CustomCommand[];
  mcp?: () => { servers: readonly McpChoice[]; issues: readonly string[] };
  packages?: () => { packages: readonly PackageChoice[]; issues: readonly string[] };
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
        Math.min(32, Math.max(21, Math.floor(columns * 0.25))));
    return Math.max(24, columns - sidebarWidth - 8);
  }

  private async loadSources(): Promise<ContextSources> {
    const state = this.deps.getState();
    return loadContextSources({
      ...(state.workspaceRoot ? { workspaceRoot: state.workspaceRoot } : {}),
      redactor: this.deps.redactor(),
    });
  }

  private formatContextSources(
    sources: ContextSources,
    commands: readonly CustomCommand[],
  ): string {
    const lines: string[] = ['Context sources loaded for the next task'];
    if (
      sources.instructions.length === 0 &&
      sources.skills.length === 0 &&
      commands.length === 0
    ) {
      lines.push('  (none)');
    }
    for (const document of sources.instructions) {
      lines.push(
        `  AGENTS.md (${document.scope})  ${shortenHomePath(document.path)}  ${document.chars} chars${document.truncated ? ' · truncated' : ''}`,
      );
    }
    for (const skill of sources.skills) {
      lines.push(
        `  skill ${skill.id} (${skill.scope}${skill.packageName ? `, package ${skill.packageName}` : ''})  ${shortenHomePath(skill.path)}  · ${skill.description}`,
      );
    }
    for (const command of commands) {
      lines.push(
        `  /${command.name} (${command.scope}${command.packageName ? `, package ${command.packageName}` : ''})  ${shortenHomePath(command.path)}  · ${command.description}`,
      );
    }
    const packages = this.deps.packages?.();
    if (packages) {
      for (const pkg of packages.packages) {
        lines.push(
          `  package ${pkg.name}@${pkg.version} (${pkg.scope})  ${pkg.source}  · ${countLabel(pkg.resources.skills, 'skill')}, ${countLabel(pkg.resources.commands, 'command')}, ${countLabel(pkg.resources.runbooks, 'runbook')}, ${countLabel(pkg.resources.themes, 'theme')}`,
        );
      }
      for (const issue of packages.issues) lines.push(`  package warning: ${issue}`);
    }
    const mcp = this.deps.mcp?.();
    if (mcp) {
      for (const server of mcp.servers) {
        const state = server.enabled ? server.state : 'disabled';
        const tools =
          server.state === 'connected'
            ? ` · ${server.toolCount} tool${server.toolCount === 1 ? '' : 's'}`
            : '';
        lines.push(
          `  MCP ${server.name} (${server.source}, ${server.transport}) ${state}${tools}${server.description ? ` · ${server.description}` : ''}`,
        );
        if (server.error) lines.push(`    error: ${server.error}`);
      }
      for (const issue of mcp.issues) lines.push(`  MCP warning: ${issue}`);
    }
    for (const warning of sources.warnings) lines.push(`  warning: ${warning}`);
    return lines.join('\n');
  }

  async showContext(): Promise<void> {
    const view = this.deps.contextView();
    const messages = view.messages.length > 0 ? view.messages : this.deps.contextMessages();
    const commands = this.deps.customCommands();
    let sources: ContextSources;
    try {
      sources = await this.loadSources();
    } catch (error) {
      sources = {
        instructions: [],
        skills: [],
        warnings: [`could not load context sources: ${(error as Error).message}`],
      };
    }
    const mcpServers = this.deps.mcp?.().servers.length ?? 0;
    const packages = this.deps.packages?.().packages.length ?? 0;
    const sourceCount = countLabel(
      sources.instructions.length + sources.skills.length + commands.length + mcpServers + packages,
      'context source',
    );
    if (
      messages.length === 0 &&
      sources.instructions.length === 0 &&
      sources.skills.length === 0 &&
      commands.length === 0 &&
      mcpServers === 0 &&
      packages === 0
    ) {
      this.deps.openReport(
        'Agent context',
        `${this.formatContextSources(sources, commands)}\n\nAgent context is empty. It is populated after the first task, saved with the session, and cleared by /clear.`,
      );
      return;
    }

    const sections = [this.formatContextSources(sources, commands)];
    if (messages.length > 0) {
      const body = messages
        .map(
          (message, index) =>
            `${index + 1}. ${message.role}\n${indentLines(contextMessageText(message.content), '   ')}`,
        )
        .join('\n\n');
      sections.push(`Retained messages\n${body}`);
    }
    this.deps.openReport(
      'Agent context',
      sections.join('\n\n'),
      `Loaded for the next task · ~${view.estimatedTokens} tokens · ${countLabel(view.turns.length, 'retained turn')} · ${sourceCount} · /sessions resumes saved context · /clear clears it`,
    );
  }

  /** Re-read AGENTS.md, skill, and command files and report the current counts. */
  async reloadContext(
    commands = 0,
    extraWarnings: readonly string[] = [],
    mcpServers = 0,
    packages = 0,
  ): Promise<void> {
    try {
      const sources = await this.loadSources();
      for (const warning of [...sources.warnings, ...extraWarnings]) {
        this.deps.notice(warning, 'warn');
      }
      const files = countLabel(sources.instructions.length, 'AGENTS.md file');
      const skills = countLabel(sources.skills.length, 'skill');
      const commandLabel = countLabel(commands, 'custom command');
      const mcpLabel = countLabel(mcpServers, 'MCP server');
      const packageLabel = countLabel(packages, 'package');
      this.deps.notice(
        `Context reloaded: ${files}, ${skills}, ${commandLabel}, ${mcpLabel}, ${packageLabel}.`,
        'success',
      );
    } catch (error) {
      this.deps.error(`Could not reload context: ${(error as Error).message}`);
    }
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
      ['workspace', state.workspaceRoot ?? '(launch directory)'],
      ['hosts', `${connected}/${this.deps.hostCount()} connected`],
      [
        'packages',
        (() => {
          const loaded = this.deps.packages?.().packages ?? [];
          if (loaded.length === 0) return '(none)';
          const names = loaded.map((pkg) => `${pkg.name}@${pkg.version}`);
          return `${loaded.length} loaded: ${names.join(', ')}`;
        })(),
      ],
      [
        'tokens',
        `${uncached} in${cacheLabel} / ${usage.outputTokens} out · $${usage.costUsd.toFixed(4)}`,
      ],
    ];
    this.deps.openReport('Status', formatKeyValues(rows, this.availableWidth()));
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
      this.deps.openReport('Audit log', `Audit log is empty: ${path}`);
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
        this.deps.openReport('Audit log', tail.join('\n'), 'Raw audit lines');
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
    this.deps.openReport(
      'Audit log',
      body,
      `${entries.length} most recent entries · ${path}`,
    );
  }
}
