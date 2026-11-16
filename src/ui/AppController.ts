import fs from 'node:fs/promises';
import path from 'node:path';
import type { ApprovalProfile, HostConfig, LlmModelConfig, OpshConfig } from '../config/types.js';
import { loadConfig, mergeHosts, loadHostsFile, loadProjectHosts, saveHostsFile, loadRiskRules } from '../config/loader.js';
import { importSshConfig } from '../config/sshConfig.js';
import { configDir, rulesDir, tasksDir } from '../config/paths.js';
import { ConnectionManager } from '../ssh/manager.js';
import { discoverPrivateKeys, nextKeyPath } from '../ssh/keys.js';
import { RiskClassifier } from '../safety/risk.js';
import { Redactor } from '../safety/redaction.js';
import { ApprovalManager, type ApprovalManagerOptions } from '../safety/approval.js';
import { AuditLog, tailAuditFile } from '../safety/audit.js';
import { InMemorySudo } from '../safety/sudo.js';
import { APPROVAL_MODES, isApprovalMode, type ApprovalMode } from '../safety/modes.js';
import { ToolExecutor, type ToolResult, type ToolStreamEvent } from '../tools/executor.js';
import { AgentEngine, type AgentEvent } from '../core/agent.js';
import type { LLMMessage, LLMProvider } from '../llm/types.js';
import {
  availableModels,
  createProvider,
  findModel,
  modelApiKeyEnv,
  modelDisplay,
  modelPricing,
  pickInitialModel,
} from '../llm/registry.js';
import { loadState, saveState } from '../config/state.js';
import { resolveTarget, targetCountLabel } from '../core/target.js';
import { KEY_BINDINGS, type PaletteView } from './help.js';
import { countLabel, formatDuration, formatStatus, statusTone, type Tone } from './format.js';
import { EFFORT_SETTINGS, isEffortSetting, toReasoningEffort, type EffortSetting } from '../llm/effort.js';
import {
  backspaceAtCursor,
  clampCursor,
  cursorLineColumn,
  deleteAtCursor,
  inputOffsetAt,
  insertTextAtCursor,
  moveCursor,
  moveCursorLine,
  moveCursorVisualLine,
  textLength,
} from './input.js';
import type {
  ApprovalDecision,
  ApprovalRequest,
  Approver,
  AuditEntry,
  ConnectionStatus,
  HostView,
  TaskRecord,
} from '../core/types.js';
import type { SshSecretPrompts } from '../ssh/connection.js';
import { newTaskId, UserError } from '../util/misc.js';
import { copyToClipboard } from './clipboard.js';
import type { MouseEvent } from './mouse.js';
import type { RenderLine } from './renderLine.js';
import {
  extractSelection,
  extractTextSelection,
  normalizeTextSelection,
  type SelectionPoint,
  type SelectionRange,
  type TextSelectionRange,
} from './selection.js';

/**
 * Transcript tones describe severity, not command category: info is neutral
 * output, a displayed state, or a no-op; success is a requested state change
 * that completed; warn is a partial/degraded result or a condition that needs
 * attention; error is a failure. Commands that emit several messages keep the
 * strongest tone so a failure never looks like a success.
 */
const TONE_RANK: Record<Tone, number> = { info: 0, success: 1, warn: 2, error: 3 };

function strongerTone(current: Tone, next: Tone): Tone {
  return TONE_RANK[next] > TONE_RANK[current] ? next : current;
}

export type TranscriptItem =
  | { id: string; kind: 'user'; text: string; at: number }
  | { id: string; kind: 'assistant'; text: string; at: number; streaming?: boolean; taskId?: string }
  | { id: string; kind: 'thinking'; text: string; at: number; streaming?: boolean; taskId?: string }
  | { id: string; kind: 'notice'; text: string; at: number; tone?: 'info' | 'warn' | 'error' | 'success' }
  | {
      id: string;
      kind: 'command';
      command: string;
      text: string;
      at: number;
      tone?: 'info' | 'warn' | 'error' | 'success';
      footer?: string;
      format?: 'text' | 'markdown';
    }
  | { id: string; kind: 'tool'; text: string; at: number; risk?: string; tool?: string; hosts?: string[]; byUser?: boolean; userCommand?: string }
  | { id: string; kind: 'plan'; text: string; at: number; status: string }
  | {
      id: string;
      kind: 'host-output';
      at: number;
      host: string;
      command: string;
      stdout: string;
      stderr: string;
      status: 'running' | 'ok' | 'failed' | 'timeout' | 'skipped' | 'blocked';
      exitCode: number | null;
      durationMs: number;
      collapsed: boolean;
      /** Tool call this result belongs to, used to group results into one block. */
      toolId?: string;
      skippedReason?: string;
      error?: string;
    }
  | { id: string; kind: 'summary'; text: string; at: number; status: string }
  | {
      id: string;
      kind: 'report';
      title: string;
      text: string;
      at: number;
      tone?: 'info' | 'warn' | 'error' | 'success';
      footer?: string;
    }
  | { id: string; kind: 'audit'; text: string; at: number };

export interface HostFormValues {
  name: string;
  address: string;
  port: string;
  user: string;
  auth: string;
  keyPath: string;
  tags: string;
  group: string;
  proxyJump: string;
}

export const HOST_AUTH_OPTIONS = [
  'agent',
  'key',
  'password',
  'keyboard-interactive',
] as const;

export type HostAuthOption = (typeof HOST_AUTH_OPTIONS)[number];

const HOST_FORM_KEYS: Array<keyof HostFormValues> = [
  'name',
  'address',
  'port',
  'user',
  'auth',
  'keyPath',
  'tags',
  'group',
  'proxyJump',
];

/** Fields shown for the selected auth method. `key path` only applies to key auth. */
export function hostFormFields(auth: string): Array<keyof HostFormValues> {
  return HOST_FORM_KEYS.filter((key) => key !== 'keyPath' || auth === 'key');
}

export type Interaction =
  | {
      type: 'approval';
      request: ApprovalRequest;
      mode: 'decide' | 'edit-plan' | 'answer';
      draft: string;
      /** Cursor position in `draft`, measured in Unicode code points. */
      draftCursor: number;
      /** First visible wrapped line in the scrollable detail view. */
      detailScroll: number;
      /** Selected answer option. The final index is the custom-answer entry. */
      answerIndex: number;
      /** True when the operator is typing a custom answer instead of choosing an option. */
      answerCustom: boolean;
      answer: string;
    }
  | { type: 'confirm'; title: string; detail: string; action: 'delete-host'; host: string }
  | { type: 'confirm'; title: string; detail: string; action: 'set-mode'; mode: ApprovalMode }
  | { type: 'secret'; title: string; label: string; host: string; value: string }
  | {
      type: 'host-form';
      mode: 'add' | 'edit';
      originalName?: string;
      values: HostFormValues;
      fieldIndex: number;
      /** Cursor position in the active field, measured in Unicode code points. */
      cursor: number;
      /** Private keys found under ~/.ssh, offered as key-path choices. */
      keyOptions?: string[];
    };

export interface UIState {
  ready: boolean;
  startupError?: string;
  hosts: HostView[];
  targetExpression: string;
  targetHosts: string[];
  targetLabel: string;
  focus: 'input' | 'sidebar';
  sidebarHidden: boolean;
  sidebarIndex: number;
  input: string;
  /** Cursor position in `input`, measured in Unicode code points. */
  inputCursor: number;
  modelId: string;
  modelLabel: string;
  effort: EffortSetting;
  transcript: TranscriptItem[];
  interaction?: Interaction;
  palette: boolean;
  paletteView: PaletteView;
  paletteIndex: number;
  taskRunning: boolean;
  approvalMode: ApprovalProfile;
  approvalLocked: boolean;
  /** Show model reasoning blocks in the transcript. */
  showThinking: boolean;
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
  lastAuditPath: string;
  exitRequested: boolean;
  /** Lines scrolled up from the bottom of the transcript. 0 follows new output. */
  scrollBack: number;
  /** Maximum line offset reported by the transcript after layout. */
  maxScrollBack: number;
  /** Active mouse text selection in the transcript. */
  selection?: SelectionRange;
  /** Active mouse text selection in the prompt, in code points. */
  inputSelection?: TextSelectionRange;
  /** Transient top-right notification. */
  toast?: ToastState;
}

export interface ToastState {
  id: number;
  text: string;
  tone: Tone;
  at: number;
}

export interface TranscriptView {
  lines: RenderLine[];
  /** 0-based terminal column where the transcript pane starts. */
  left: number;
  /** 0-based terminal row where the transcript pane starts. */
  top: number;
  width: number;
  height: number;
  /** First transcript row currently visible. */
  topLine: number;
}

export interface InputView {
  /** 0-based terminal column where the prompt pane starts. */
  left: number;
  /** 0-based terminal row where the first visible prompt text row starts. */
  top: number;
  /** Prompt text width in code points. */
  width: number;
  /** Number of visible prompt text rows. */
  lines: number;
  /** First visual prompt line in the wrapped input. */
  startLine: number;
}

interface PendingInteraction {
  public: Interaction;
  resolve: (result: InteractionResult) => void;
}

interface InteractionResult {
  approved?: boolean;
  editedText?: string;
  answer?: string;
  secret?: string;
  form?: HostFormValues;
  originalName?: string;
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

export const PALETTE_COMMANDS: Array<{ command: string; description: string; needsArg?: boolean }> = [
  { command: '/target', description: 'Set target set (name, list, tag:, group:, all)', needsArg: true },
  { command: '/run', description: 'Run a command directly on the target without the LLM', needsArg: true },
  { command: '/model', description: 'List models or switch with /model <id>', needsArg: true },
  { command: '/effort', description: 'Set reasoning effort (default, low, medium, high)', needsArg: true },
  { command: '/thinking', description: 'Show or hide model reasoning (show, hide)', needsArg: true },
  { command: '/policy', description: 'Show or switch approval policy (read-only, strict, balanced, trusted, yolo)', needsArg: true },
  { command: '/status', description: 'Show mode, model, target, hosts, and usage' },
  { command: '/sidebar', description: 'Show or hide the hosts sidebar' },
  { command: '/hosts', description: 'List hosts and import info' },
  { command: '/connect', description: 'Connect a host or all', needsArg: true },
  { command: '/disconnect', description: 'Disconnect a host or all', needsArg: true },
  { command: '/reconnect', description: 'Reconnect a host', needsArg: true },
  { command: '/plan', description: 'Show the current plan' },
  { command: '/approve', description: 'Approve the pending request' },
  { command: '/deny', description: 'Deny the pending request' },
  { command: '/audit', description: 'Show recent audit log entries' },
  { command: '/stop', description: 'Cancel the running task and commands' },
  { command: '/context', description: 'Show the agent context retained for follow-up tasks' },
  { command: '/clear', description: 'Clear the transcript (agent context is kept)' },
  { command: '/reset', description: 'Clear the transcript and the agent context' },
  { command: '/help', description: 'Open the command palette and keys reference' },
  { command: '/quit', description: 'Exit opsh' },
  { command: '/exit', description: 'Exit opsh (alias for /quit)' },
];


export class AppController implements Approver, SshSecretPrompts {
  private state: UIState;
  private listeners = new Set<() => void>();
  private config!: OpshConfig;
  private configFile = '';
  private projectFile?: string;
  private warnings: string[] = [];
  private manager!: ConnectionManager;
  private redactor!: Redactor;
  private approvals!: ApprovalManager;
  private audit!: AuditLog;
  private classifier!: RiskClassifier;
  private sudo!: InMemorySudo;
  private executor!: ToolExecutor;
  private agent?: AgentEngine;
  private provider?: LLMProvider;
  private activeModel?: LlmModelConfig;
  private effortByModel: Record<string, EffortSetting> = {};
  private stateSave: Promise<void> = Promise.resolve();
  private hostConfigs: HostConfig[] = [];
  private privateKeys: string[] = [];
  private projectHostNames = new Set<string>();
  private interactions: PendingInteraction[] = [];
  private activeInteraction?: PendingInteraction;
  private abortController?: AbortController;
  private currentTask?: TaskRecord;
  private transcriptCounter = 0;
  private inputHistory: string[] = [];
  private historyIndex = -1;
  private modePresetActive = false;
  private streamingAssistantId?: string;
  private streamingThinkingId?: string;
  private activeToolId?: string;
  private directUserItemId?: string;
  private secretAbortHandler?: () => void;
  private seenHostErrors = new Set<string>();
  private selectionSidebarState?: { hidden: boolean; focus: 'input' | 'sidebar' };
  private transcriptView?: TranscriptView;
  private inputView?: InputView;
  private toastTimer?: ReturnType<typeof setTimeout>;
  private toastCounter = 0;

  constructor() {
    this.state = {
      ready: false,
      hosts: [],
      targetExpression: 'all',
      targetHosts: [],
      targetLabel: '[target: 0/0 hosts]',
      focus: 'input',
      sidebarHidden: false,
      sidebarIndex: 0,
      input: '',
      inputCursor: 0,
      modelId: '',
      modelLabel: '(no model configured)',
      effort: 'default',
      transcript: [],
      palette: false,
      paletteView: 'commands',
      paletteIndex: 0,
      taskRunning: false,
      approvalMode: 'balanced',
      approvalLocked: false,
      showThinking: false,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      lastAuditPath: '',
      exitRequested: false,
      scrollBack: 0,
      maxScrollBack: 0,
    };
  }

  getSnapshot = (): UIState => this.state;

  availableModelIds(): string[] {
    return availableModels(this.config.llm).map((model) => model.id);
  }

  terminalTitleEnabled(): boolean {
    return this.config?.ui.terminalTitle ?? true;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  showNotice(text: string, tone: 'info' | 'warn' | 'error' | 'success' = 'info'): void {
    this.notice(text, tone);
  }

  /** Show a temporary top-right notification that does not enter the transcript. */
  showToast(text: string, tone: Tone = 'info', durationMs = 3000): void {
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = undefined;
    }
    const id = ++this.toastCounter;
    this.update({ toast: { id, text, tone, at: Date.now() } });
    const timer = setTimeout(() => {
      if (this.state.toast?.id !== id) return;
      this.toastTimer = undefined;
      this.update({ toast: undefined });
    }, Math.max(250, durationMs));
    timer.unref?.();
    this.toastTimer = timer;
  }

  dismissToast(): void {
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = undefined;
    }
    if (this.state.toast) this.update({ toast: undefined });
  }

  private update(patch: Partial<UIState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private addTranscript(item: TranscriptItem): void {
    this.update({ transcript: [...this.state.transcript, item] });
  }

  private notice(text: string, tone: 'info' | 'warn' | 'error' | 'success' = 'info'): void {
    this.addTranscript({ id: `t${++this.transcriptCounter}`, kind: 'notice', text, at: Date.now(), tone });
  }

  /** Add a titled, bordered report for structured command output. */
  private report(
    title: string,
    text: string,
    tone: 'info' | 'warn' | 'error' | 'success' = 'info',
    footer?: string,
  ): void {
    this.addTranscript({
      id: `t${++this.transcriptCounter}`,
      kind: 'report',
      title,
      text,
      at: Date.now(),
      tone,
      ...(footer ? { footer } : {}),
    });
  }

  /**
   * Fold the transcript items produced by a slash command into one You block.
   * Report titles are dropped because the command line already names the
   * output; footers move below the body.
   */
  private finishCommand(command: string, start: number): void {
    const added = this.state.transcript.slice(start);
    if (added.length === 0) return;
    const parts: string[] = [];
    const footers: string[] = [];
    let tone: Tone = 'info';
    let markdown = false;
    for (const item of added) {
      switch (item.kind) {
        case 'notice':
          parts.push(item.text);
          tone = strongerTone(tone, item.tone ?? 'info');
          break;
        case 'report':
          parts.push(item.text);
          tone = strongerTone(tone, item.tone ?? 'info');
          if (item.footer) footers.push(item.footer);
          if (item.title === 'Plan') markdown = true;
          break;
        case 'plan':
          parts.push(item.text);
          tone = strongerTone(tone, statusTone(item.status));
          footers.push(`Status: ${formatStatus(item.status)}`);
          markdown = true;
          break;
        case 'audit':
          parts.push(item.text);
          break;
        case 'summary':
          parts.push(item.text);
          tone = strongerTone(tone, statusTone(item.status));
          break;
        default:
          return;
      }
    }
    if (parts.length === 0) return;
    const text = parts.join('\n');
    const footer = footers.join('\n');
    const block: TranscriptItem = {
      id: `t${++this.transcriptCounter}`,
      kind: 'command',
      command,
      text,
      at: Date.now(),
      tone,
      ...(footer ? { footer } : {}),
      ...(markdown ? { format: 'markdown' } : {}),
    };
    const before = this.state.transcript.slice(0, start);
    const after = this.state.transcript.slice(start + added.length);
    this.update({ transcript: [...before, block, ...after] });
  }

  private error(text: string): void {
    this.notice(text, 'error');
  }

  async init(): Promise<void> {
    try {
      const loaded = await loadConfig();
      this.config = loaded.config;
      this.configFile = loaded.configFile;
      this.projectFile = loaded.projectFile;
      this.warnings = loaded.warnings;
      const userHostsFile = await loadHostsFile();
      const projectHosts = await loadProjectHosts();
      this.projectHostNames = new Set(projectHosts.map((host) => host.name));
      await this.autoImportHosts([...userHostsFile.hosts, ...projectHosts]);
      const latest = await loadHostsFile();
      this.hostConfigs = mergeHosts(latest.hosts, projectHosts);
      this.privateKeys = await discoverPrivateKeys().catch(() => []);
      const rules = await loadRiskRules();
      this.redactor = new Redactor(this.config.app.redactionPatterns);
      this.classifier = new RiskClassifier(rules);
      this.audit = new AuditLog(this.config.audit, this.redactor);
      this.approvals = new ApprovalManager({
        config: this.config.approval,
        redactor: this.redactor,
        approver: this,
      } satisfies ApprovalManagerOptions);
      this.sudo = new InMemorySudo((host, signal) => this.requestSecret('sudo password', `Password for sudo on ${host}:`, host, signal));
      this.manager = new ConnectionManager({
        hosts: this.hostConfigs,
        app: this.config.app,
        ssh: this.config.ssh,
        prompts: this,
      });
      this.executor = new ToolExecutor({
        sessions: this.manager,
        classifier: this.classifier,
        approvals: this.approvals,
        audit: this.audit,
        redactor: this.redactor,
        sudo: this.sudo,
        config: {
          concurrency: this.config.app.concurrency,
          maxOutputBytes: this.config.app.maxOutputBytes,
          commandTimeoutMs: this.config.app.commandTimeoutMs,
          failFast: this.config.app.failFast,
        },
        hosts: this.hostConfigs,
      });
      this.manager.on('status', (view?: HostView) => {
        this.syncHosts();
        if (!view) return;
        if ((view.status === 'error' || view.status === 'auth-failed') && view.error) {
          const key = `${view.host.name}:${view.error}`;
          if (!this.seenHostErrors.has(key)) {
            this.seenHostErrors.add(key);
            this.error(`${view.host.name}: ${view.error}`);
          }
        }
      });
      this.manager.on('hosts', () => this.syncHosts());
      const savedState = await loadState();
      this.effortByModel = savedState.effortByModel ?? {};
      this.activeModel = pickInitialModel(this.config.llm, savedState.activeModel);
      const savedEffort = this.activeModel
        ? this.effortByModel[this.activeModel.id] ?? 'default'
        : 'default';
      const target = resolveTarget('all', this.hostConfigs);
      this.update({
        ready: true,
        hosts: this.orderedHosts(),
        modelId: this.activeModel?.id ?? '',
        modelLabel: modelDisplay(this.activeModel),
        effort: savedEffort,
        targetExpression: 'all',
        targetHosts: target.hosts.map((host) => host.name),
        targetLabel: targetCountLabel('all', target.hosts.length, this.hostConfigs.length),
        approvalMode: this.config.approval.profile,
        approvalLocked: this.config.approval.profile === 'read-only',
        showThinking: this.config.ui.thinking,
        lastAuditPath: this.config.audit.path,
      });
      if (this.warnings.length) for (const warning of this.warnings) this.notice(warning, 'warn');
      this.notice(
        `opsh ready · ${countLabel(this.hostConfigs.length, 'host')} · ${this.activeModel?.label ?? this.activeModel?.id ?? '(no model configured)'}`,
        'success',
      );
      const keyEnv = modelApiKeyEnv(this.activeModel);
      if (this.activeModel && keyEnv && !process.env[keyEnv]) {
        this.notice(
          `No API key in ${keyEnv} for model "${this.activeModel.id}". Host management and /run work; LLM tasks need this environment variable.`,
          'warn',
        );
      }
      if (this.projectFile) this.notice(`Project config merged: ${this.projectFile}`, 'info');
      this.manager
        .connectAllEager()
        .catch((error) => this.error(`Eager connect: ${(error as Error).message}`));
    } catch (error) {
      this.update({ ready: false, startupError: (error as Error).message });
      throw error;
    }
  }

  private async autoImportHosts(existing: HostConfig[]): Promise<void> {
    if (existing.length > 0) return;
    const marker = path.join(configDir(), '.hosts-imported');
    try {
      await fs.access(marker);
      return;
    } catch {
      // Not imported yet.
    }
    const imported = await importSshConfig();
    if (imported.hosts.length > 0) {
      await saveHostsFile(imported.hosts);
      this.notice(`Imported ${imported.hosts.length} host(s) from ~/.ssh/config.`, 'success');
      if (imported.skipped.length) this.notice(`Skipped wildcard SSH config entries: ${imported.skipped.join(', ')}`, 'info');
    }
    await fs.writeFile(marker, new Date().toISOString(), { mode: 0o600 });
  }

  /**
   * Hosts in `hostConfigs` order. The connection manager keeps its own map,
   * but the sidebar index and every host action must agree on one order.
   */
  private orderedHosts(): HostView[] {
    const views = new Map(this.manager.list().map((view) => [view.host.name, view]));
    const ordered: HostView[] = [];
    for (const host of this.hostConfigs) {
      const view = views.get(host.name);
      if (view) {
        ordered.push(view);
        views.delete(host.name);
      }
    }
    // Defensive: keep any manager entries that are not in hostConfigs visible.
    ordered.push(...views.values());
    return ordered;
  }

  private syncHosts(): void {
    this.update({ hosts: this.orderedHosts() });
  }

  password(host: string, label: string, signal?: AbortSignal): Promise<string> {
    return this.requestSecret('SSH authentication', `${label} for ${host}:`, host, signal);
  }

  passphrase(host: string, keyPath: string, signal?: AbortSignal): Promise<string> {
    return this.requestSecret('SSH key passphrase', `Passphrase for ${keyPath} (${host}):`, host, signal);
  }

  async hostImport(): Promise<void> {
    const imported = await importSshConfig();
    if (!imported.hosts.length) {
      this.notice('No concrete hosts found in ~/.ssh/config.', 'warn');
      return;
    }
    const byName = new Map(this.hostConfigs.map((host) => [host.name, host]));
    const added: HostConfig[] = [];
    for (const host of imported.hosts) {
      if (!byName.has(host.name)) {
        byName.set(host.name, host);
        added.push(host);
      }
    }
    this.hostConfigs.splice(0, this.hostConfigs.length, ...byName.values());
    await saveHostsFile(this.hostConfigs);
    for (const host of added) this.manager.addHost(host);
    this.syncHosts();
    this.recomputeTarget();
    this.notice(`Imported ${imported.hosts.length} host(s) from ~/.ssh/config (${added.length} new, existing names preserved).`, 'success');
  }

  async runPrompt(raw: string): Promise<void> {
    const prompt = raw.trim();
    if (!prompt) return;
    if (prompt.startsWith('/')) {
      await this.handleSlash(prompt);
      return;
    }
    if (this.state.taskRunning) {
      this.error('A task is already running. Use /stop or Ctrl+C first.');
      return;
    }
    const target = this.state.targetHosts;
    if (target.length === 0) {
      this.error('Target set is empty. Use /target or select hosts in the sidebar.');
      return;
    }
    let agent: AgentEngine;
    try {
      agent = await this.ensureAgent();
      this.requireProvider(agent);
    } catch (error) {
      this.error((error as Error).message);
      return;
    }
    const controller = new AbortController();
    this.abortController = controller;
    this.addTranscript({ id: `t${++this.transcriptCounter}`, kind: 'user', text: this.redactor.redact(prompt), at: Date.now() });
    this.update({
      taskRunning: true,
      scrollBack: 0,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    });
    this.streamingAssistantId = undefined;
    this.streamingThinkingId = undefined;
    this.activeToolId = undefined;
    this.directUserItemId = undefined;
    try {
      const task = await agent.runTask({
        prompt,
        targetExpression: this.state.targetExpression,
        targetHosts: target,
        signal: controller.signal,
        onEvent: (event) => this.handleAgentEvent(event),
      });
      this.currentTask = task;
    } catch (error) {
      this.error(this.redactor.redact((error as Error).message));
    } finally {
      this.update({ taskRunning: false });
      this.abortController = undefined;
    }
  }

  private async prepareTargetHosts(hosts: string[], signal: AbortSignal): Promise<void> {
    if (this.config.app.connectMode !== 'lazy' || signal.aborted) return;
    const pending = hosts.filter((name) => this.manager.status(name) === 'disconnected');
    if (pending.length === 0) return;
    this.notice(`Lazy connect: opening ${pending.length} disconnected target host(s)…`);
    await Promise.allSettled(pending.map((name) => this.manager.connect(name)));
  }

  private providerError?: Error;

  private async runDirect(raw: string): Promise<void> {
    if (this.state.taskRunning) {
      this.error('A task is already running. Use /stop or Ctrl+C first.');
      return;
    }
    let rest = raw.trim();
    let sudo = false;
    let timeout: number | undefined;
    for (;;) {
      const flag = /^--(sudo|timeout)(?:\s+(\S+))?(?:\s+|$)/.exec(rest);
      if (!flag) break;
      if (flag[1] === 'sudo') {
        sudo = true;
        rest = rest.slice(flag[0].length);
        continue;
      }
      const seconds = Number(flag[2]);
      if (!Number.isFinite(seconds) || seconds <= 0) {
        this.error('opsh: /run --timeout requires a positive number of seconds.');
        return;
      }
      timeout = seconds;
      rest = rest.slice(flag[0].length);
    }
    const command = rest.trim();
    if (!command) {
      this.error('Usage: /run [--sudo] [--timeout seconds] <command>');
      return;
    }
    if (this.state.targetHosts.length === 0) {
      this.error('Target set is empty. Use /target or select hosts in the sidebar.');
      return;
    }
    let agent: AgentEngine;
    try {
      agent = await this.ensureAgent();
    } catch (error) {
      this.error((error as Error).message);
      return;
    }
    const controller = new AbortController();
    this.abortController = controller;
    const userItemId = `t${++this.transcriptCounter}`;
    this.addTranscript({
      id: userItemId,
      kind: 'user',
      text: this.redactor.redact(`/run ${sudo ? '--sudo ' : ''}${command}`),
      at: Date.now(),
    });
    this.directUserItemId = userItemId;
    this.update({
      taskRunning: true,
      scrollBack: 0,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    });
    this.streamingAssistantId = undefined;
    this.streamingThinkingId = undefined;
    this.activeToolId = undefined;
    try {
      await agent.runDirectCommand({
        command,
        prompt: `/run ${command}`,
        targetExpression: this.state.targetExpression,
        targetHosts: this.state.targetHosts,
        ...(sudo ? { sudo: true } : {}),
        ...(timeout ? { timeout } : {}),
        signal: controller.signal,
        onEvent: (event) => this.handleAgentEvent(event),
      });
    } catch (error) {
      this.error(this.redactor.redact((error as Error).message));
    } finally {
      this.directUserItemId = undefined;
      this.update({ taskRunning: false });
      this.abortController = undefined;
    }
  }

  private approvalPolicy(): { confirmMultiHost: boolean; planFirst: boolean } {
    const mode = this.state.approvalMode;
    if (mode === 'read-only') {
      const preset = APPROVAL_MODES['read-only'];
      return { confirmMultiHost: preset.confirmMultiHost, planFirst: preset.planFirst };
    }
    if (mode === 'yolo') return { confirmMultiHost: false, planFirst: false };
    if (this.modePresetActive && isApprovalMode(mode)) {
      const preset = APPROVAL_MODES[mode];
      return { confirmMultiHost: preset.confirmMultiHost, planFirst: preset.planFirst };
    }
    return {
      confirmMultiHost: this.config.approval.confirmMultiHost,
      planFirst: this.config.approval.planFirst,
    };
  }

  private async ensureAgent(): Promise<AgentEngine> {
    if (this.agent) return this.agent;
    if (!this.config) throw new Error('opsh is not initialized');
    try {
      this.provider = this.activeModel ? createProvider(this.activeModel) : undefined;
      this.providerError = undefined;
    } catch (error) {
      this.provider = undefined;
      this.providerError = error as Error;
    }
    this.agent = new AgentEngine({
      ...(this.provider ? { provider: this.provider } : {}),
      executor: this.executor,
      approvals: this.approvals,
      redactor: this.redactor,
      hosts: this.hostConfigs,
      getStatus: (host) => this.manager.status(host),
      maxToolIterations: this.config.app.maxToolIterations,
      maxTokens: this.config.llm.maxTokens,
      temperature: this.config.llm.temperature,
      ...(toReasoningEffort(this.state.effort)
        ? { reasoningEffort: toReasoningEffort(this.state.effort)! }
        : {}),
      maxTokensPerTask: this.config.llm.maxTokensPerTask,
      maxCostUsd: this.config.llm.maxCostUsd,
      inputCostPerMTok: modelPricing(this.activeModel, this.config.llm).inputPerMTok,
      outputCostPerMTok: modelPricing(this.activeModel, this.config.llm).outputPerMTok,
      confirmThreshold: this.config.app.confirmThreshold,
      ...this.approvalPolicy(),
      prepareHosts: (hosts, signal) => this.prepareTargetHosts(hosts, signal),
      tasksDir: tasksDir(),
      onEvent: (event) => this.handleAgentEvent(event),
    });
    return this.agent;
  }

  private requireProvider(agent: AgentEngine): void {
    if (this.provider && agent.hasProvider()) return;
    if (!this.activeModel) {
      throw new Error('opsh: no AI model is selected. Add llm.models entries in config.yaml, then use /model <id>.');
    }
    try {
      this.provider = createProvider(this.activeModel);
      this.providerError = undefined;
      agent.setProvider(this.provider);
    } catch (error) {
      this.providerError = error as Error;
      throw error;
    }
  }

  private appendStreamingText(kind: 'assistant' | 'thinking', text: string): void {
    const transcript = [...this.state.transcript];
    const id = kind === 'assistant' ? this.streamingAssistantId : this.streamingThinkingId;
    const existing = id ? transcript.find((entry) => entry.id === id) : undefined;
    let item:
      | Extract<TranscriptItem, { kind: 'assistant' }>
      | Extract<TranscriptItem, { kind: 'thinking' }>
      | undefined =
      existing && existing.kind === kind ? existing : undefined;

    if (!item) {
      const itemId = `t${++this.transcriptCounter}`;
      if (kind === 'assistant') {
        item = {
          id: itemId,
          kind: 'assistant',
          text,
          at: Date.now(),
          streaming: true,
          taskId: this.currentTask?.id,
        };
        this.streamingAssistantId = itemId;
      } else {
        item = {
          id: itemId,
          kind: 'thinking',
          text,
          at: Date.now(),
          streaming: true,
          taskId: this.currentTask?.id,
        };
        this.streamingThinkingId = itemId;
      }
      transcript.push(item);
    } else {
      const index = transcript.indexOf(existing!);
      item = { ...item, text: item.text + text };
      transcript[index] = item;
    }

    this.update({ transcript });
  }

  private closeStreamingText(kind: 'assistant' | 'thinking'): void {
    const id = kind === 'assistant' ? this.streamingAssistantId : this.streamingThinkingId;
    if (!id) return;
    const transcript = this.state.transcript.map((item) =>
      item.id === id && (item.kind === 'assistant' || item.kind === 'thinking') && item.streaming
        ? { ...item, streaming: false }
        : item,
    );
    if (kind === 'assistant') this.streamingAssistantId = undefined;
    else this.streamingThinkingId = undefined;
    this.update({ transcript });
  }

  private finishStreamingItems(): void {
    if (!this.streamingAssistantId && !this.streamingThinkingId) return;
    const assistantId = this.streamingAssistantId;
    const thinkingId = this.streamingThinkingId;
    this.streamingAssistantId = undefined;
    this.streamingThinkingId = undefined;
    const transcript = this.state.transcript.map((item) =>
      (item.kind === 'assistant' || item.kind === 'thinking') &&
      item.streaming &&
      (item.id === assistantId || item.id === thinkingId)
        ? { ...item, streaming: false }
        : item,
    );
    this.update({ transcript });
  }

  private handleAgentEvent(event: AgentEvent): void {
    switch (event.type) {
      case 'task-start': {
        this.currentTask = event.task;
        this.streamingAssistantId = undefined;
        this.streamingThinkingId = undefined;
        this.activeToolId = undefined;
        this.directUserItemId = undefined;
        break;
      }
      case 'assistant-text': {
        if (this.streamingThinkingId) this.closeStreamingText('thinking');
        this.appendStreamingText('assistant', event.text);
        break;
      }
      case 'thinking-text': {
        if (this.streamingAssistantId) this.closeStreamingText('assistant');
        this.appendStreamingText('thinking', event.text);
        break;
      }
      case 'tool-event':
        this.finishStreamingItems();
        this.handleToolEvent(event.event);
        break;
      case 'plan':
        this.upsertPlan(event.plan.text, event.plan.status);
        break;
      case 'usage':
        this.update({
          usage: { inputTokens: event.inputTokens, outputTokens: event.outputTokens, costUsd: event.costUsd },
        });
        break;
      case 'notice':
        this.notice(event.message);
        break;
      case 'error':
        this.error(event.message);
        break;
      case 'task-end': {
        this.finishStreamingItems();
        const transcript = [...this.state.transcript];
        if (event.task.plan) this.upsertPlan(event.task.plan.text, event.task.plan.status);
        transcript.push({
          id: `t${++this.transcriptCounter}`,
          kind: 'summary',
          text: event.task.summary ?? '(no summary)',
          at: Date.now(),
          status: event.task.status,
        });
        this.update({ transcript, taskRunning: false });
        this.notice(`Task ${event.task.id} saved to ${this.config.audit.path} and ${path.join(tasksDir(), `${event.task.id}.json`)}`, 'info');
        this.activeToolId = undefined;
        this.directUserItemId = undefined;
        break;
      }
    }
  }

  private handleToolEvent(event: ToolStreamEvent): void {
    switch (event.type) {
      case 'tool-start': {
        const risk = /^(read-only|modifying|destructive):/.exec(event.summary)?.[1];
        const id = `t${++this.transcriptCounter}`;
        this.activeToolId = id;
        const directId = this.directUserItemId;
        this.directUserItemId = undefined;
        const directItem = directId
          ? this.state.transcript.find((item) => item.id === directId)
          : undefined;
        const userCommand = directItem?.kind === 'user' ? directItem.text : undefined;
        const transcript = directId
          ? this.state.transcript.filter((item) => item.id !== directId)
          : [...this.state.transcript];
        transcript.push({
          id,
          kind: 'tool',
          text: event.summary,
          at: Date.now(),
          ...(risk ? { risk } : {}),
          tool: event.name,
          hosts: event.hosts,
          ...(directId ? { byUser: true } : {}),
          ...(userCommand ? { userCommand } : {}),
        });
        this.update({ transcript });
        break;
      }
      case 'host-start': {
        this.addTranscript({
          id: `t${++this.transcriptCounter}`,
          kind: 'host-output',
          at: Date.now(),
          host: event.host,
          command: event.command ?? event.name,
          stdout: '',
          stderr: '',
          status: 'running',
          exitCode: null,
          durationMs: 0,
          collapsed: false,
          ...(this.activeToolId ? { toolId: this.activeToolId } : {}),
        });
        break;
      }
      case 'host-data': {
        const transcript = [...this.state.transcript];
        for (let i = transcript.length - 1; i >= 0; i--) {
          const item = transcript[i]!;
          if (
            item.kind === 'host-output' &&
            item.host === event.host &&
            item.status === 'running' &&
            (!item.toolId || item.toolId === this.activeToolId)
          ) {
            const updated = {
              ...item,
              stdout: event.stream === 'stdout' ? item.stdout + event.chunk : item.stdout,
              stderr: event.stream === 'stderr' ? item.stderr + event.chunk : item.stderr,
            };
            transcript[i] = updated;
            break;
          }
        }
        this.update({ transcript });
        break;
      }
      case 'host-complete': {
        const transcript = [...this.state.transcript];
        let matched = false;
        for (let i = transcript.length - 1; i >= 0; i--) {
          const item = transcript[i]!;
          if (
            item.kind === 'host-output' &&
            item.host === event.result.host &&
            item.status === 'running' &&
            (!item.toolId || item.toolId === this.activeToolId)
          ) {
            const status: 'ok' | 'failed' | 'timeout' | 'skipped' = event.result.skipped
              ? 'skipped'
              : event.result.timedOut
                ? 'timeout'
                : event.result.exitCode === 0
                  ? 'ok'
                  : 'failed';
            transcript[i] = {
              ...item,
              status,
              exitCode: event.result.exitCode,
              durationMs: event.result.durationMs,
              stdout: event.result.stdout || item.stdout,
              stderr: event.result.stderr || item.stderr,
              ...(event.result.skipReason ? { skippedReason: event.result.skipReason } : {}),
              ...(event.result.error ? { error: event.result.error } : {}),
              ...(!event.result.skipped && event.result.exitCode !== null
                ? { exitCode: event.result.exitCode }
                : {}),
            };
            matched = true;
            break;
          }
        }
        if (!matched) {
          const status = event.result.skipped
            ? 'skipped'
            : event.result.timedOut
              ? 'timeout'
              : event.result.exitCode === 0
                ? 'ok'
                : 'failed';
          transcript.push({
            id: `t${++this.transcriptCounter}`,
            kind: 'host-output',
            at: Date.now(),
            host: event.result.host,
            command: event.result.command,
            stdout: event.result.stdout,
            stderr: event.result.stderr,
            status,
            exitCode: event.result.exitCode,
            durationMs: event.result.durationMs,
            collapsed: false,
            ...(this.activeToolId ? { toolId: this.activeToolId } : {}),
            ...(event.result.skipReason ? { skippedReason: event.result.skipReason } : {}),
            ...(event.result.error ? { error: event.result.error } : {}),
          });
        }
        this.update({ transcript });
        break;
      }
      case 'blocked':
        this.applyBlocked(event.name, event.reason, event.hosts);
        break;
      case 'tool-result': {
        const hadGroup = Boolean(this.activeToolId);
        this.reconcileToolResults(event.result);
        // Results with a tool block are self-explanatory. Keep a compact
        // notice for tools that never emitted a tool-start event.
        if (!hadGroup) {
          this.notice(`${event.result.tool}: ${event.result.summary}`, event.result.ok ? 'info' : 'warn');
        }
        this.activeToolId = undefined;
        break;
      }
      case 'plan':
        this.upsertPlan(event.plan.text, event.plan.status);
        break;
    }
  }

  /**
   * Reflect a blocked command or write as host sections in the current tool
   * block. When no tool block exists (validation failures), use a plain error
   * notice instead. This keeps the block contiguous and removes the need for a
   * separate notice that would split grouped output.
   */
  private applyBlocked(name: string, reason: string, hosts: readonly string[]): void {
    if (!this.activeToolId) {
      this.error(`Blocked ${name}: ${reason}`);
      return;
    }
    const toolId = this.activeToolId;
    const transcript = [...this.state.transcript];
    let changed = false;
    for (const host of hosts) {
      let matched = false;
      for (let i = transcript.length - 1; i >= 0; i--) {
        const item = transcript[i]!;
        if (item.kind === 'host-output' && item.host === host && item.toolId === toolId) {
          transcript[i] = {
            ...item,
            status: 'blocked',
            skippedReason: reason,
          };
          matched = true;
          changed = true;
          break;
        }
      }
      if (!matched) {
        transcript.push({
          id: `t${++this.transcriptCounter}`,
          kind: 'host-output',
          at: Date.now(),
          host,
          command: name,
          stdout: '',
          stderr: '',
          status: 'blocked',
          exitCode: null,
          durationMs: 0,
          collapsed: false,
          toolId,
          skippedReason: reason,
        });
        changed = true;
      }
    }
    if (changed) this.update({ transcript });
  }

  /**
   * Some tools (notably read_file and write_file) stream host-start events but
   * do not emit host-complete. Reconcile their running blocks with the final
   * tool result so transcripts never stay stuck on "running".
   */
  private reconcileToolResults(result: ToolResult): void {
    if (!this.activeToolId) return;
    const toolId = this.activeToolId;
    const transcript = [...this.state.transcript];
    let changed = false;
    for (const hostResult of result.results) {
      let matched = false;
      for (let i = transcript.length - 1; i >= 0; i--) {
        const item = transcript[i]!;
        if (item.kind === 'host-output' && item.host === hostResult.host && item.toolId === toolId) {
          transcript[i] = {
            ...item,
            status: hostResult.status,
            exitCode: hostResult.exitCode,
            durationMs: hostResult.durationMs,
            stdout: hostResult.stdout || item.stdout,
            stderr: hostResult.stderr || item.stderr,
            ...(hostResult.skippedReason ? { skippedReason: hostResult.skippedReason } : {}),
            ...(hostResult.error ? { error: hostResult.error } : {}),
          };
          matched = true;
          changed = true;
          break;
        }
      }
      if (!matched) {
        transcript.push({
          id: `t${++this.transcriptCounter}`,
          kind: 'host-output',
          at: Date.now(),
          host: hostResult.host,
          command: result.tool,
          stdout: hostResult.stdout,
          stderr: hostResult.stderr,
          status: hostResult.status,
          exitCode: hostResult.exitCode,
          durationMs: hostResult.durationMs,
          collapsed: false,
          toolId,
          ...(hostResult.skippedReason ? { skippedReason: hostResult.skippedReason } : {}),
          ...(hostResult.error ? { error: hostResult.error } : {}),
        });
        changed = true;
      }
    }
    if (changed) this.update({ transcript });
  }

  private upsertPlan(text: string, status: string): void {
    const transcript = [...this.state.transcript];
    const index = transcript.findIndex((item) => item.kind === 'plan' && item.text === text);
    if (index >= 0) {
      transcript[index] = { ...(transcript[index] as Extract<TranscriptItem, { kind: 'plan' }>), status };
    } else {
      transcript.push({ id: `t${++this.transcriptCounter}`, kind: 'plan', text, at: Date.now(), status });
    }
    this.update({ transcript });
  }

  private showContext(): void {
    const messages = this.agent?.contextMessages() ?? [];
    if (messages.length === 0) {
      this.notice(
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
    this.report(
      'Agent context',
      body,
      'info',
      `In-memory only · ${countLabel(messages.length, 'message')} · ${countLabel(tasks, 'task')} · /reset clears it`,
    );
  }

  resetSession(): boolean {
    if (this.state.taskRunning) {
      this.error('Cannot reset while a task is running. Stop it with /stop or Ctrl+C first.');
      return false;
    }
    this.agent?.clearContext();
    this.streamingAssistantId = undefined;
    this.streamingThinkingId = undefined;
    this.activeToolId = undefined;
    this.directUserItemId = undefined;
    this.update({
      transcript: [],
      scrollBack: 0,
      maxScrollBack: 0,
      selection: undefined,
      inputSelection: undefined,
    });
    this.notice(
      'Session reset. Transcript and agent context cleared. Audit log and task history files are unaffected.',
      'success',
    );
    return true;
  }

  private showStatus(): void {
    const connected = this.state.hosts.filter((host) => host.status === 'connected').length;
    const usage = this.state.usage;
    const rows: Array<[string, string]> = [
      ['policy', `${this.state.approvalMode}${this.state.approvalLocked ? ' (locked)' : ''}`],
      ['model', this.activeModel ? modelDisplay(this.activeModel) : '(no model configured)'],
      ['effort', this.state.effort],
      ['thinking', this.state.showThinking ? 'shown' : 'hidden'],
      ['context', countLabel(this.agent?.contextMessages().length ?? 0, 'message')],
      [
        'target',
        `${this.state.targetExpression} (${this.state.targetHosts.length}/${this.hostConfigs.length} hosts)`,
      ],
      ['hosts', `${connected}/${this.hostConfigs.length} connected`],
      ['tokens', `${usage.inputTokens} in / ${usage.outputTokens} out · $${usage.costUsd.toFixed(4)}`],
    ];
    const width = Math.max(...rows.map(([label]) => label.length));
    this.report('Status', rows.map(([label, value]) => `${label.padEnd(width)}  ${value}`).join('\n'));
  }

  private showEffort(): void {
    const current = this.state.effort;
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
    this.report(
      `Reasoning effort · ${current}`,
      lines.join('\n'),
      'info',
      'Saved per model. Switching models restores that model\'s setting.',
    );
  }

  setThinking(show: boolean): void {
    if (this.state.showThinking === show) {
      this.notice(`Thinking display is already ${show ? 'shown' : 'hidden'}.`);
      return;
    }
    this.update({ showThinking: show });
    this.notice(
      `Thinking display: ${show ? 'shown' : 'hidden'}${show ? '' : ' (reasoning is still generated and can be shown later)'}.`,
      'success',
    );
  }

  toggleThinking(): void {
    this.setThinking(!this.state.showThinking);
  }

  setEffort(value: string): void {
    const effort = value.toLowerCase();
    if (!isEffortSetting(effort)) {
      this.error(`Unknown effort "${value}". Use /effort default, low, medium, or high.`);
      return;
    }
    if (this.state.taskRunning) {
      this.error('Cannot change reasoning effort while a task is running. Stop it with /stop or Ctrl+C first.');
      return;
    }
    this.update({ effort });
    this.agent?.setReasoningEffort(effort);
    if (this.activeModel) {
      this.effortByModel[this.activeModel.id] = effort;
      void this.persistState();
    }
    this.notice(
      `Reasoning effort: ${effort}${effort === 'default' ? ' (provider default)' : ''}${
        this.activeModel ? ` (saved for ${this.activeModel.id})` : ''
      }.`,
      'success',
    );
  }

  private showApprovalModes(): void {
    const current = this.state.approvalMode;
    const lines = (Object.keys(APPROVAL_MODES) as ApprovalMode[]).map((mode) => {
      const preset = APPROVAL_MODES[mode];
      return `${mode === current ? '*' : ' '} ${mode.padEnd(9)} ${preset.description}`;
    });
    const lock = this.state.approvalLocked
      ? 'Read-only lock is active. /policy cannot change it; edit approval.profile and restart.'
      : '';
    const gates =
      current === 'yolo'
        ? 'No approval prompts. File writes and multi-host targets are automatic. SSH and sudo credentials still prompt when needed.'
        : current === 'read-only'
          ? 'Planning mode: no writes and no modifying or destructive commands. Switch to another policy to execute.'
          : 'Write approvals, sudo passwords, and SSH secrets always prompt.';
    this.report(
      `Approval policy · ${current}${this.state.approvalLocked ? ' (locked)' : ''}`,
      lines.join('\n'),
      'info',
      [gates, lock].filter(Boolean).join(' '),
    );
  }

  private requestApprovalMode(arg: string): void {
    if (this.state.approvalLocked) {
      this.error('Approval is locked to read-only by configuration. Edit approval.profile and restart to change it.');
      return;
    }
    if (this.state.taskRunning) {
      this.error('Cannot change approval policy while a task is running. Stop it with /stop or Ctrl+C first.');
      return;
    }
    if (!isApprovalMode(arg)) {
      this.error(
        `Unknown approval policy "${arg}". Use /policy to list ${Object.keys(APPROVAL_MODES).join(', ')}.`,
      );
      return;
    }
    if (arg === this.state.approvalMode) {
      this.notice(`Approval policy is already ${arg}.`);
      return;
    }
    if (arg === 'trusted' || arg === 'yolo') {
      const yolo = arg === 'yolo';
      this.enqueueInteraction({
        type: 'confirm',
        title: yolo ? 'Enable yolo approval policy?' : 'Enable trusted approval policy?',
        detail: yolo
          ? 'Every approval is automatic: destructive commands, file writes, plans, and multi-host targets run without prompts. SSH and sudo credentials still prompt when needed.'
          : 'Read-only and modifying commands will run without prompts. Destructive commands, writes, sudo, and SSH secrets still require approval.',
        action: 'set-mode',
        mode: arg,
      });
      return;
    }
    this.applyApprovalMode(arg);
  }

  private applyApprovalMode(mode: ApprovalMode): void {
    if (this.state.approvalLocked) return;
    const preset = APPROVAL_MODES[mode];
    this.modePresetActive = true;
    this.approvals.setProfile(preset.profile);
    this.agent?.setApprovalPolicy(preset.confirmMultiHost, preset.planFirst);
    this.update({ approvalMode: mode });
    this.notice(`Approval policy: ${mode}. ${preset.description}`, 'success');
  }

  async handleSlash(raw: string): Promise<void> {
    const trimmed = raw.trim();
    const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
    const command = match?.[1] ? `/${match[1]}` : trimmed;
    const arg = (match?.[2] ?? '').trim();
    const start = this.state.transcript.length;
    const autoWrap = !['/run', '/clear', '/reset', '/help', '/quit', '/exit'].includes(command);
    try {
      switch (command) {
        case '/run':
          await this.runDirect(arg);
          return;
        case '/target':
          if (!arg) {
            const expression = this.allHostsTargeted() ? 'all' : this.state.targetExpression;
            this.notice(
              `Current target: ${expression} (${this.state.targetHosts.length}/${this.hostConfigs.length} hosts)`,
            );
            return;
          }
          this.applyTarget(arg);
          return;
        case '/hosts':
          this.showHosts();
          return;
        case '/model':
          if (!arg || arg === 'list') this.showModels();
          else await this.selectModel(arg.startsWith('use ') ? arg.slice(4).trim() : arg);
          return;
        case '/effort':
          if (!arg || arg === 'list') this.showEffort();
          else this.setEffort(arg);
          return;
        case '/thinking':
          if (!arg) this.toggleThinking();
          else if (arg === 'show' || arg === 'on') this.setThinking(true);
          else if (arg === 'hide' || arg === 'off') this.setThinking(false);
          else this.error('Usage: /thinking [show|hide]');
          return;
        case '/policy':
          if (!arg || arg === 'list') this.showApprovalModes();
          else this.requestApprovalMode(arg);
          return;
        case '/status':
          this.showStatus();
          return;
        case '/context':
          this.showContext();
          return;
        case '/sidebar': {
          const wasHidden = this.state.sidebarHidden;
          if (!arg) this.toggleSidebar();
          else if (arg === 'hide' || arg === 'off') this.setSidebarHidden(true);
          else if (arg === 'show' || arg === 'on') this.setSidebarHidden(false);
          else this.error('Usage: /sidebar [hide|show]');
          if (this.state.transcript.length === start) {
            const changed = this.state.sidebarHidden !== wasHidden;
            this.notice(
              `Sidebar ${this.state.sidebarHidden ? 'hidden' : 'shown'}.`,
              changed ? 'success' : 'info',
            );
          }
          return;
        }
        case '/connect':
          await this.connectCommand(arg);
          return;
        case '/disconnect':
          await this.disconnectCommand(arg);
          return;
        case '/reconnect':
          await this.reconnectCommand(arg);
          return;
        case '/plan': {
          const plan = [...this.state.transcript].reverse().find((item) => item.kind === 'plan');
          if (plan) {
            this.report(
              'Plan',
              plan.text,
              statusTone(plan.status),
              `Status: ${formatStatus(plan.status)}`,
            );
          } else {
            this.notice('No plan for this session yet.');
          }
          return;
        }
        case '/approve':
          this.respondApproval(true);
          return;
        case '/deny':
          this.respondApproval(false);
          return;
        case '/audit':
          await this.showAudit();
          return;
        case '/stop':
          this.cancelTask();
          return;
        case '/clear':
          this.update({ transcript: [], selection: undefined, inputSelection: undefined });
          this.notice(
            'Transcript cleared. Agent context is unchanged; use /reset to clear both. Audit log and task history files are unaffected.',
            'success',
          );
          this.finishCommand(trimmed, 0);
          return;
        case '/reset':
          if (this.resetSession()) this.finishCommand(trimmed, 0);
          else this.finishCommand(trimmed, start);
          return;
        case '/help':
          this.openPalette();
          return;
        case '/quit':
        case '/exit':
          this.requestExit();
          return;
        default:
          this.error(`Unknown command ${command}. Use /help.`);
      }
    } catch (error) {
      this.error((error as Error).message);
    } finally {
      if (autoWrap) this.finishCommand(trimmed, start);
    }
  }

  private allHostsTargeted(): boolean {
    return this.hostConfigs.length > 0 && this.state.targetHosts.length === this.hostConfigs.length;
  }

  private applyTarget(expression: string): void {
    const resolved = resolveTarget(expression, this.hostConfigs);
    if (resolved.missingTerms.length) {
      this.notice(`No match for: ${resolved.missingTerms.join(', ')}`, 'warn');
    }
    if (resolved.hosts.length === 0) {
      this.error(`Target "${expression}" resolved to zero hosts.`);
      return;
    }
    this.update({
      targetExpression: resolved.expression,
      targetHosts: resolved.hosts.map((host) => host.name),
      targetLabel: targetCountLabel(resolved.expression, resolved.hosts.length, this.hostConfigs.length),
    });
    const label =
      this.hostConfigs.length > 0 && resolved.hosts.length === this.hostConfigs.length
        ? 'all hosts'
        : resolved.expression;
    this.notice(`Target set: ${label} → ${resolved.hosts.length}/${this.hostConfigs.length} hosts`, 'success');
  }

  private showHosts(): void {
    if (this.hostConfigs.length === 0) {
      this.notice('No hosts configured. Add one with "a" in the sidebar or run "opsh hosts import".', 'warn');
      return;
    }
    const views = this.orderedHosts();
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
      const selected = this.state.targetHosts.includes(view.host.name) ? '*' : ' ';
      const endpoint = `${view.host.user}@${view.host.address}:${view.host.port}`;
      const extras = [
        ...view.host.tags.map((tag) => `tag=${tag}`),
        ...(view.host.group ? [`group=${view.host.group}`] : []),
      ].join(' ');
      const error = view.error ? `  ! ${view.error}` : '';
      return `${selected} ${view.host.name.padEnd(nameWidth)}  ${formatStatus(view.status).padEnd(statusWidth)}  ${endpoint.padEnd(endpointWidth)}  ${extras}${error}`;
    });
    this.report(
      'Hosts',
      [header, ...lines].join('\n'),
      'info',
      `${this.state.targetHosts.length}/${this.hostConfigs.length} targeted · Space toggles · a/e/d edit`,
    );
  }

  private showModels(): void {
    const models = availableModels(this.config.llm);
    if (models.length === 0) {
      this.notice(
        'No models configured. Add entries under llm.models in ~/.config/opsh/config.yaml (Anthropic, OpenAI, or an OpenAI-compatible local endpoint).',
        'warn',
      );
      return;
    }
    const idWidth = Math.max(2, ...models.map((model) => model.id.length));
    const providerWidth = Math.max(8, ...models.map((model) => model.provider.length));
    const modelWidth = Math.max(5, ...models.map((model) => model.model.length));
    const header = `  ${'ID'.padEnd(idWidth)}  ${'PROVIDER'.padEnd(providerWidth)}  ${'MODEL'.padEnd(modelWidth)}  KEY`;
    const lines = models.map((model) => {
      const active = model.id === this.activeModel?.id ? '*' : ' ';
      const keyEnv = modelApiKeyEnv(model);
      const keyState = keyEnv ? (process.env[keyEnv] ? 'set' : `missing (${keyEnv})`) : 'none';
      return `${active} ${model.id.padEnd(idWidth)}  ${model.provider.padEnd(providerWidth)}  ${model.model.padEnd(modelWidth)}  ${keyState}${
        model.baseURL ? `  ${model.baseURL}` : ''
      }`;
    });
    this.report('Models', [header, ...lines].join('\n'), 'info', 'Switch with /model <id>.');
  }

  private async selectModel(id: string): Promise<void> {
    if (this.state.taskRunning) {
      this.error('Cannot switch models while a task is running.');
      return;
    }
    const model = findModel(this.config.llm, id);
    if (!model) {
      this.error(`Unknown model "${id}". Use /model to list configured models.`);
      return;
    }
    let provider: LLMProvider | undefined;
    let providerWarning: string | undefined;
    try {
      provider = createProvider(model);
    } catch (error) {
      const message = (error as Error).message;
      if (/API key/i.test(message)) {
        providerWarning = message;
      } else {
        this.error(message);
        return;
      }
    }
    this.activeModel = model;
    this.provider = provider;
    this.providerError = providerWarning ? new Error(providerWarning) : undefined;
    if (provider) this.agent?.setProvider(provider);
    else this.agent?.clearProvider();
    const pricing = modelPricing(model, this.config.llm);
    this.agent?.setPricing(pricing.inputPerMTok, pricing.outputPerMTok);
    const effort = this.effortByModel[model.id] ?? 'default';
    this.agent?.setReasoningEffort(effort);
    this.update({ modelId: model.id, modelLabel: modelDisplay(model), effort });
    await this.persistState();
    if (providerWarning) {
      this.notice(`Active model: ${modelDisplay(model)}. ${providerWarning}`, 'warn');
    } else {
      this.notice(
        `Active model: ${modelDisplay(model)}${effort === 'default' ? '' : ` (effort: ${effort})`}`,
        'success',
      );
    }
  }

  private persistState(): Promise<void> {
    const save = this.stateSave.then(async () => {
      try {
        await saveState({
          ...(this.activeModel ? { activeModel: this.activeModel.id } : {}),
          ...(Object.keys(this.effortByModel).length > 0
            ? { effortByModel: { ...this.effortByModel } }
            : {}),
        });
      } catch (error) {
        this.notice(`Could not persist session state: ${(error as Error).message}`, 'warn');
      }
    });
    this.stateSave = save;
    return save;
  }

  private async connectCommand(arg: string): Promise<void> {
    const names = arg === 'all' || !arg ? this.hostConfigs.map((host) => host.name) : arg.split(/[\s,]+/).filter(Boolean);
    for (const name of names) {
      if (!this.manager.getHost(name)) {
        this.error(`Unknown host ${name}`);
        continue;
      }
      this.notice(`Connecting ${name}…`);
      try {
        await this.manager.connect(name);
        if (this.manager.status(name) === 'connected') this.notice(`${name} connected.`, 'success');
        else this.error(`${name}: ${this.manager.error(name) ?? this.manager.status(name)}`);
      } catch (error) {
        this.error(`${name}: ${(error as Error).message}`);
      }
    }
  }

  private async disconnectCommand(arg: string): Promise<void> {
    const names = arg === 'all' || !arg ? this.hostConfigs.map((host) => host.name) : arg.split(/[\s,]+/).filter(Boolean);
    for (const name of names) await this.manager.disconnect(name);
    this.notice(`Disconnected ${names.join(', ')}`, 'success');
  }

  private async reconnectCommand(arg: string): Promise<void> {
    if (!arg) {
      this.error('Usage: /reconnect <host>');
      return;
    }
    try {
      await this.manager.reconnect(arg);
      this.notice(`Reconnected ${arg}`, 'success');
    } catch (error) {
      this.error(`${arg}: ${(error as Error).message}`);
    }
  }

  async showAudit(): Promise<void> {
    const lines: string[] = [];
    try {
      for await (const line of tailAuditFile(this.config.audit.path, false)) lines.push(line);
    } catch (error) {
      this.error(`Could not read audit log: ${(error as Error).message}`);
      return;
    }
    const tail = lines.slice(-15);
    if (tail.length === 0) {
      this.notice(`Audit log is empty: ${this.config.audit.path}`);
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
        this.addTranscript({
          id: `t${++this.transcriptCounter}`,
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
    this.report(
      'Audit log',
      [header, ...rows].join('\n'),
      'info',
      `${entries.length} most recent entries · ${this.config.audit.path}`,
    );
  }

  cancelTask(): void {
    if (!this.state.taskRunning) {
      this.notice('No task is running.');
      return;
    }
    this.abortController?.abort();
    this.respondApproval(false);
    this.notice('Cancelling task and killing remote commands…', 'warn');
  }

  ctrlC(): void {
    if (this.state.taskRunning) {
      this.cancelTask();
      return;
    }
    this.notice('No task is running. Use /exit to quit, or Ctrl+X to clear the prompt.');
  }

  requestExit(): void {
    this.update({ exitRequested: true });
  }

  setFocus(focus: 'input' | 'sidebar'): void {
    this.update({ focus });
  }

  toggleFocus(): void {
    if (this.state.sidebarHidden) {
      this.update({ focus: 'input' });
      return;
    }
    this.update({ focus: this.state.focus === 'input' ? 'sidebar' : 'input' });
  }

  toggleSidebar(): void {
    this.setSidebarHidden(!this.state.sidebarHidden);
  }

  setSidebarHidden(hidden: boolean): void {
    if (!hidden && this.selectionSidebarState) {
      this.notice('Sidebar stays hidden during selection mode. Press Ctrl+G to restore it.');
      return;
    }
    if (this.state.sidebarHidden === hidden) return;
    this.update({
      sidebarHidden: hidden,
      ...(hidden && this.state.focus === 'sidebar' ? { focus: 'input' as const } : {}),
    });
  }

  /** Hide the sidebar for native text selection and remember how it looked. */
  enterSelectionMode(): void {
    if (this.selectionSidebarState) return;
    this.selectionSidebarState = {
      hidden: this.state.sidebarHidden,
      focus: this.state.focus,
    };
    this.setSidebarHidden(true);
  }

  /** Restore the sidebar after native text selection ends. */
  exitSelectionMode(): void {
    const saved = this.selectionSidebarState;
    if (!saved) return;
    this.selectionSidebarState = undefined;
    this.update({ sidebarHidden: saved.hidden, focus: saved.focus });
  }

  sidebarMove(delta: number): void {
    if (this.state.hosts.length === 0) return;
    const max = this.state.hosts.length - 1;
    let index = this.state.sidebarIndex + delta;
    if (index < 0) index = max;
    if (index > max) index = 0;
    this.update({ sidebarIndex: index });
  }

  toggleSidebarTarget(): void {
    const host = this.state.hosts[this.state.sidebarIndex]?.host;
    if (!host) return;
    const selected = new Set(this.state.targetHosts);
    if (selected.has(host.name)) selected.delete(host.name);
    else selected.add(host.name);
    const names = [...selected];
    this.update({
      targetExpression: 'manual',
      targetHosts: names,
      targetLabel: targetCountLabel('manual', names.length, this.hostConfigs.length),
    });
  }

  selectedHostName(): string | undefined {
    return this.state.hosts[this.state.sidebarIndex]?.host.name;
  }

  setInput(input: string, cursor = textLength(input)): void {
    this.update({ input, inputCursor: clampCursor(input, cursor), inputSelection: undefined });
  }

  setInputCursor(cursor: number): void {
    this.update({
      inputCursor: clampCursor(this.state.input, cursor),
      inputSelection: undefined,
    });
  }

  moveInputCursor(delta: number): void {
    this.update({
      inputCursor: moveCursor(this.state.input, this.state.inputCursor, delta),
      inputSelection: undefined,
    });
  }

  moveInputCursorLine(delta: number, width: number): void {
    this.update({
      inputCursor: moveCursorVisualLine(this.state.input, this.state.inputCursor, delta, width),
      inputSelection: undefined,
    });
  }

  insertInput(text: string): void {
    const next = insertTextAtCursor(this.state.input, this.state.inputCursor, text);
    this.update({ input: next.text, inputCursor: next.cursor, inputSelection: undefined });
  }

  backspaceInput(): void {
    const next = backspaceAtCursor(this.state.input, this.state.inputCursor);
    this.update({ input: next.text, inputCursor: next.cursor, inputSelection: undefined });
  }

  deleteInput(): void {
    const next = deleteAtCursor(this.state.input, this.state.inputCursor);
    this.update({ input: next.text, inputCursor: next.cursor, inputSelection: undefined });
  }

  submitInput(): void {
    const input = this.state.input;
    if (!input.trim()) return;
    this.inputHistory.push(input);
    this.historyIndex = -1;
    this.update({ input: '', inputCursor: 0, scrollBack: 0, inputSelection: undefined });
    void this.runPrompt(input);
  }

  history(delta: number): void {
    if (!this.inputHistory.length) return;
    if (this.historyIndex === -1) this.historyIndex = this.inputHistory.length;
    this.historyIndex = Math.max(0, Math.min(this.inputHistory.length - 1, this.historyIndex + delta));
    this.setInput(this.inputHistory[this.historyIndex] ?? '');
  }

  setMaxScrollBack(max: number): void {
    const nextMax = Math.max(0, Math.floor(max));
    const delta = nextMax - this.state.maxScrollBack;
    // While the user is scrolled up, keep the same content anchored in the
    // viewport as new output arrives. At the bottom (scrollBack 0) we follow.
    let scrollBack =
      this.state.scrollBack > 0 && delta !== 0
        ? this.state.scrollBack + delta
        : this.state.scrollBack;
    scrollBack = Math.max(0, Math.min(nextMax, scrollBack));
    if (nextMax === this.state.maxScrollBack && scrollBack === this.state.scrollBack) return;
    this.update({ maxScrollBack: nextMax, scrollBack });
  }

  scrollTranscript(delta: number): void {
    const max = this.state.maxScrollBack;
    this.update({ scrollBack: Math.max(0, Math.min(max, this.state.scrollBack + delta)) });
  }

  /** The renderer publishes its current geometry for mouse hit testing. */
  setTranscriptView(view: TranscriptView): void {
    this.transcriptView = view;
  }

  setInputView(view: InputView): void {
    this.inputView = view;
  }

  clearSelection(): void {
    if (!this.state.selection && !this.state.inputSelection) return;
    this.update({ selection: undefined, inputSelection: undefined });
  }

  private pointFromEvent(event: MouseEvent, view: TranscriptView): SelectionPoint | undefined {
    const row = event.y - 1;
    const termColumn = event.x - 1;
    if (row < view.top || row >= view.top + view.height) return undefined;
    if (termColumn < view.left || termColumn >= view.left + view.width) return undefined;
    const line = view.topLine + (row - view.top);
    if (line < 0 || line >= view.lines.length) return undefined;
    const column = Math.max(0, Math.min(view.width, termColumn - view.left - 1));
    return { line, column };
  }

  private clampPoint(event: MouseEvent, view: TranscriptView): SelectionPoint | undefined {
    if (view.lines.length === 0) return undefined;
    const row = Math.max(view.top, Math.min(view.top + view.height - 1, event.y - 1));
    const line = Math.max(
      0,
      Math.min(view.lines.length - 1, view.topLine + (row - view.top)),
    );
    const column = Math.max(0, Math.min(view.width, event.x - 1 - view.left - 1));
    return { line, column };
  }

  private inputOffsetFromEvent(event: MouseEvent, view: InputView): number | undefined {
    const row = event.y - 1;
    const termColumn = event.x - 1;
    const line = row - view.top;
    if (line < 0 || line >= view.lines) return undefined;
    if (termColumn < view.left || termColumn >= view.left + view.width + 3) return undefined;
    const column = Math.max(0, Math.min(view.width, termColumn - view.left - 3));
    return inputOffsetAt(this.state.input, view.width, view.startLine + line, column);
  }

  private clampInputOffset(event: MouseEvent, view: InputView): number | undefined {
    if (view.lines <= 0) return undefined;
    const row = Math.max(view.top, Math.min(view.top + view.lines - 1, event.y - 1));
    const line = row - view.top;
    const column = Math.max(0, Math.min(view.width, event.x - 1 - view.left - 3));
    return inputOffsetAt(this.state.input, view.width, view.startLine + line, column);
  }

  private copyText(text: string): void {
    if (!text.trim()) return;
    void copyToClipboard(text).then(
      () => this.showToast('Copied to clipboard', 'success'),
      (error) => this.showToast(`Clipboard copy failed: ${(error as Error).message}`, 'error', 5000),
    );
  }

  /**
   * Mouse selection is handled inside the transcript and prompt so copying
   * uses logical text, not the wrapped terminal grid. Shift-drag is
   * deliberately left alone so terminals can provide their native selection
   * as a fallback.
   */
  handleMouseEvent(event: MouseEvent): void {
    if (event.action === 'wheel' || event.shift) return;
    if (this.state.interaction || this.state.palette) return;
    const view = this.transcriptView;
    const input = this.inputView;

    if (event.action === 'press') {
      if (event.button !== 'left') return;
      const offset = input ? this.inputOffsetFromEvent(event, input) : undefined;
      if (offset !== undefined) {
        this.update({
          focus: 'input',
          inputCursor: offset,
          inputSelection: { anchor: offset, focus: offset },
          selection: undefined,
        });
        return;
      }
      const point = view ? this.pointFromEvent(event, view) : undefined;
      if (!point) {
        this.clearSelection();
        return;
      }
      this.update({ selection: { anchor: point, focus: point }, inputSelection: undefined });
      return;
    }

    const inputSelection = this.state.inputSelection;
    if (inputSelection && input) {
      if (event.action === 'drag') {
        if (event.button !== 'left' && event.button !== 'none') return;
        const offset = this.clampInputOffset(event, input);
        if (offset === undefined || offset === inputSelection.focus) return;
        this.update({
          inputSelection: { ...inputSelection, focus: offset },
          inputCursor: offset,
        });
        return;
      }
      if (event.action === 'release') {
        const offset = this.clampInputOffset(event, input) ?? inputSelection.focus;
        const range = { anchor: inputSelection.anchor, focus: offset };
        const text = extractTextSelection(this.state.input, range);
        if (!text.trim()) {
          this.update({ inputSelection: undefined, inputCursor: offset });
          return;
        }
        // Keep the highlight after copying. A later press/release without a
        // drag (a click) clears it.
        this.update({
          inputSelection: { anchor: inputSelection.anchor, focus: offset },
          inputCursor: offset,
        });
        this.copyText(text);
        return;
      }
    }

    const selection = this.state.selection;
    if (!selection || !view) return;

    if (event.action === 'drag') {
      if (event.button !== 'left' && event.button !== 'none') return;
      const point = this.clampPoint(event, view);
      if (
        !point ||
        (point.line === selection.focus.line && point.column === selection.focus.column)
      ) {
        return;
      }
      this.update({ selection: { ...selection, focus: point } });
      return;
    }

    if (event.action === 'release') {
      const point = this.clampPoint(event, view) ?? selection.focus;
      const range: SelectionRange = { anchor: selection.anchor, focus: point };
      const text = extractSelection(view.lines, range);
      if (!text.trim()) {
        this.update({ selection: undefined });
        return;
      }
      // Keep the highlight after copying. A later press/release without a
      // drag (a click) clears it.
      this.update({ selection: { anchor: selection.anchor, focus: point } });
      this.copyText(text);
    }
  }

  toggleLastOutput(): void {
    const transcript = [...this.state.transcript];
    for (let i = transcript.length - 1; i >= 0; i--) {
      const item = transcript[i]!;
      if (item.kind === 'host-output') {
        transcript[i] = { ...item, collapsed: !item.collapsed };
        this.update({ transcript });
        return;
      }
    }
    this.notice('No command output blocks to collapse.');
  }

  openPalette(view: PaletteView = 'commands'): void {
    this.update({
      palette: true,
      paletteView: view,
      paletteIndex: 0,
      selection: undefined,
      inputSelection: undefined,
    });
  }

  closePalette(): void {
    this.update({ palette: false });
  }

  togglePaletteView(): void {
    const view: PaletteView = this.state.paletteView === 'commands' ? 'keys' : 'commands';
    this.update({ palette: true, paletteView: view, paletteIndex: 0 });
  }

  paletteMove(delta: number): void {
    const length =
      this.state.paletteView === 'commands' ? PALETTE_COMMANDS.length : KEY_BINDINGS.length;
    const max = length - 1;
    let index = this.state.paletteIndex + delta;
    if (this.state.paletteView === 'keys') {
      index = Math.max(0, Math.min(max, index));
    } else {
      if (index < 0) index = max;
      if (index > max) index = 0;
    }
    this.update({ paletteIndex: index });
  }

  choosePalette(): void {
    if (this.state.paletteView !== 'commands') return;
    const entry = PALETTE_COMMANDS[this.state.paletteIndex];
    if (!entry) return;
    // Selecting /help keeps the overlay open and jumps to the shortcut reference.
    if (entry.command === '/help') {
      this.update({ paletteView: 'keys', paletteIndex: 0 });
      return;
    }
    const input = entry.needsArg ? `${entry.command} ` : entry.command;
    this.update({ palette: false, focus: 'input', input, inputCursor: textLength(input) });
  }

  // Approval / interaction queue -------------------------------------------------
  private enqueue(publicInteraction: Interaction, resolve: (result: InteractionResult) => void): void {
    const pending = { public: publicInteraction, resolve };
    if (this.activeInteraction) this.interactions.push(pending);
    else this.activate(pending);
  }

  private activate(pending: PendingInteraction): void {
    this.activeInteraction = pending;
    this.update({
      interaction: pending.public,
      selection: undefined,
      inputSelection: undefined,
    });
  }

  private finishInteraction(result: InteractionResult): void {
    const active = this.activeInteraction;
    this.activeInteraction = undefined;
    this.update({ interaction: undefined });
    active?.resolve(result);
    const next = this.interactions.shift();
    if (next) this.activate(next);
  }

  async requestApproval(request: ApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision> {
    if (signal?.aborted) return { approved: false, source: 'user' };
    return new Promise<ApprovalDecision>((resolve) => {
      const draft = request.kind === 'plan' ? request.detail : '';
      const publicInteraction: Interaction = {
        type: 'approval',
        request,
        mode: request.kind === 'question' ? 'answer' : 'decide',
        draft,
        draftCursor: textLength(draft),
        detailScroll: 0,
        answerIndex: 0,
        answerCustom: request.kind === 'question' && (request.options?.length ?? 0) === 0,
        answer: '',
      };
      const onAbort = (): void => {
        signal?.removeEventListener('abort', onAbort);
        if (this.activeInteraction?.public === publicInteraction) {
          this.finishInteraction({ approved: false });
        } else {
          const index = this.interactions.findIndex((item) => item.public === publicInteraction);
          if (index >= 0) {
            const [pending] = this.interactions.splice(index, 1);
            pending?.resolve({ approved: false });
          }
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.enqueue(publicInteraction, (result) => {
        signal?.removeEventListener('abort', onAbort);
        resolve({
          approved: result.approved ?? false,
          source: 'user',
          ...(result.editedText ? { editedText: result.editedText } : {}),
          ...(result.answer !== undefined ? { answer: result.answer } : {}),
        });
      });
    });
  }

  respondApproval(approved: boolean): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'approval') {
      this.notice('No pending approval.', 'warn');
      return;
    }
    this.finishInteraction({
      approved,
      ...(interaction.mode === 'edit-plan' ? { editedText: interaction.draft } : {}),
      ...(interaction.mode === 'answer' ? { answer: interaction.answer } : {}),
    });
  }

  submitApprovalAnswer(): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'approval') return;
    if (interaction.mode === 'edit-plan') {
      this.finishInteraction({ approved: true, editedText: interaction.draft });
    } else if (interaction.mode === 'answer') {
      if (interaction.answerCustom && !interaction.answer.trim()) return;
      this.finishInteraction({ approved: true, answer: interaction.answer });
    }
  }

  answerMove(delta: number): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'approval' || interaction.mode !== 'answer') return;
    const total = (interaction.request.options?.length ?? 0) + 1;
    if (total <= 1) return;
    const answerIndex = (interaction.answerIndex + delta + total) % total;
    this.update({ interaction: { ...interaction, answerIndex } });
  }

  chooseAnswer(): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'approval' || interaction.mode !== 'answer') return;
    const options = interaction.request.options ?? [];
    if (options.length === 0) return;
    const answer = options[interaction.answerIndex];
    if (answer !== undefined) {
      this.finishInteraction({ approved: true, answer });
      return;
    }
    this.update({ interaction: { ...interaction, answerCustom: true, answer: '' } });
  }

  backToAnswerChoices(): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'approval' || interaction.mode !== 'answer') return;
    if ((interaction.request.options?.length ?? 0) === 0) {
      this.finishInteraction({ approved: false });
      return;
    }
    this.update({ interaction: { ...interaction, answerCustom: false, answer: '' } });
  }

  approvalDraftInsert(text: string): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'approval') return;
    const inserted = insertTextAtCursor(interaction.draft, interaction.draftCursor, text);
    this.update({
      interaction: { ...interaction, draft: inserted.text, draftCursor: inserted.cursor },
    });
  }

  approvalDraftBackspace(): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'approval') return;
    const updated = backspaceAtCursor(interaction.draft, interaction.draftCursor);
    this.update({
      interaction: { ...interaction, draft: updated.text, draftCursor: updated.cursor },
    });
  }

  approvalDraftDelete(): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'approval') return;
    const updated = deleteAtCursor(interaction.draft, interaction.draftCursor);
    this.update({
      interaction: { ...interaction, draft: updated.text, draftCursor: updated.cursor },
    });
  }

  approvalDraftMoveCursor(delta: number): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'approval') return;
    this.update({
      interaction: {
        ...interaction,
        draftCursor: moveCursor(interaction.draft, interaction.draftCursor, delta),
      },
    });
  }

  approvalDraftMoveLine(delta: number): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'approval') return;
    this.update({
      interaction: {
        ...interaction,
        draftCursor: moveCursorLine(interaction.draft, interaction.draftCursor, delta),
      },
    });
  }

  approvalDraftLineStart(): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'approval') return;
    const { line, lines } = cursorLineColumn(interaction.draft, interaction.draftCursor);
    let cursor = 0;
    for (let index = 0; index < line; index++) cursor += textLength(lines[index] ?? '') + 1;
    this.update({ interaction: { ...interaction, draftCursor: cursor } });
  }

  approvalDraftLineEnd(): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'approval') return;
    const { line, lines } = cursorLineColumn(interaction.draft, interaction.draftCursor);
    let cursor = 0;
    for (let index = 0; index < line; index++) cursor += textLength(lines[index] ?? '') + 1;
    this.update({
      interaction: {
        ...interaction,
        draftCursor: cursor + textLength(lines[line] ?? ''),
      },
    });
  }

  scrollApprovalDetail(delta: number, maxScroll: number): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'approval') return;
    const detailScroll = Math.max(
      0,
      Math.min(Math.max(0, maxScroll), interaction.detailScroll + delta),
    );
    this.update({ interaction: { ...interaction, detailScroll } });
  }

  setApprovalAnswer(answer: string): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'approval') return;
    this.update({ interaction: { ...interaction, answer } });
  }

  setApprovalMode(mode: 'decide' | 'edit-plan' | 'answer'): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'approval') return;
    this.update({ interaction: { ...interaction, mode } });
  }

  respondConfirm(approved: boolean): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'confirm') return;
    if (approved && interaction.action === 'delete-host') {
      void this.deleteHost(interaction.host);
    }
    if (approved && interaction.action === 'set-mode') {
      this.applyApprovalMode(interaction.mode);
    }
    this.finishInteraction({ approved });
  }

  cancelInteraction(): void {
    const interaction = this.state.interaction;
    if (!interaction) return;
    if (interaction.type === 'secret') {
      this.finishInteraction({ secret: '' });
    } else if (interaction.type === 'host-form') {
      this.finishInteraction({});
    } else {
      this.finishInteraction({ approved: false });
    }
  }

  async requestSecret(title: string, label: string, host: string, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw new Error('opsh: prompt cancelled');
    return new Promise<string>((resolve, reject) => {
      const publicInteraction: Interaction = { type: 'secret', title, label, host, value: '' };
      const onAbort = (): void => {
        signal?.removeEventListener('abort', onAbort);
        if (this.activeInteraction?.public === publicInteraction) this.finishInteraction({ secret: '' });
        reject(new Error('opsh: prompt cancelled'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.enqueue(publicInteraction, (result) => {
        signal?.removeEventListener('abort', onAbort);
        if (!result.secret) {
          reject(new Error('opsh: prompt cancelled'));
          return;
        }
        resolve(result.secret);
      });
    });
  }

  setSecretValue(value: string): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'secret') return;
    this.update({ interaction: { ...interaction, value } });
  }

  submitSecret(): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'secret') return;
    this.finishInteraction({ secret: interaction.value });
  }

  // Host management --------------------------------------------------------------
  openHostForm(mode: 'add' | 'edit'): void {
    const existing = mode === 'edit' ? this.state.hosts[this.state.sidebarIndex]?.host : undefined;
    const auth = existing?.auth;
    const values: HostFormValues = {
      name: existing?.name ?? '',
      address: existing?.address ?? '',
      port: String(existing?.port ?? 22),
      user: existing?.user ?? process.env.USER ?? '',
      auth: auth?.type ?? 'agent',
      keyPath: auth?.type === 'key' ? auth.keyPath : '',
      tags: existing?.tags.join(',') ?? '',
      group: existing?.group ?? '',
      proxyJump: existing?.proxyJump ?? '',
    };
    this.enqueueInteraction({
      type: 'host-form',
      mode,
      ...(existing ? { originalName: existing.name } : {}),
      values,
      fieldIndex: 0,
      cursor: textLength(values.name),
      keyOptions: [...this.privateKeys],
    });
    // Re-scan when a form opens, but only after init (unit tests skip the FS).
    if (this.config) void this.refreshPrivateKeys();
  }

  private async refreshPrivateKeys(): Promise<void> {
    const keys = await discoverPrivateKeys().catch(() => []);
    this.privateKeys = keys;
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'host-form') return;
    const values = { ...interaction.values };
    // If the form was opened before discovery finished, fill the first key.
    if (values.auth === 'key' && !values.keyPath.trim() && keys.length > 0) {
      values.keyPath = keys[0]!;
    }
    this.update({ interaction: { ...interaction, values, keyOptions: keys } });
  }

  private enqueueInteraction(interaction: Interaction): void {
    this.enqueue(interaction, (result) => {
      if (interaction.type === 'host-form' && result.form) void this.saveHostForm(interaction.mode, interaction.originalName, result.form);
    });
  }

  hostFormNext(delta: number): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'host-form') return;
    const keys = hostFormFields(interaction.values.auth);
    const fieldIndex = Math.max(0, Math.min(keys.length - 1, interaction.fieldIndex + delta));
    const key = keys[fieldIndex];
    const value = key ? interaction.values[key] : '';
    this.update({
      interaction: { ...interaction, fieldIndex, cursor: textLength(value) },
    });
  }

  /**
   * Cycle the auth method when the auth field is focused. Returns true when
   * the key was handled so the caller does not also move the text cursor.
   */
  hostFormCycleAuth(delta: number): boolean {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'host-form') return false;
    if (hostFormFields(interaction.values.auth)[interaction.fieldIndex] !== 'auth') return false;
    const current = HOST_AUTH_OPTIONS.indexOf(interaction.values.auth as HostAuthOption);
    const start = current < 0 ? 0 : current;
    const index = (start + delta + HOST_AUTH_OPTIONS.length) % HOST_AUTH_OPTIONS.length;
    const auth = HOST_AUTH_OPTIONS[index]!;
    const values = { ...interaction.values, auth };
    if (auth === 'key' && !values.keyPath.trim() && interaction.keyOptions?.length) {
      values.keyPath = interaction.keyOptions[0]!;
    }
    this.update({
      interaction: { ...interaction, values },
    });
    return true;
  }

  /**
   * Cycle the discovered private keys when the key-path field is focused.
   * Returns true when the key was handled.
   */
  hostFormKeyPathMove(delta: number): boolean {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'host-form') return false;
    if (hostFormFields(interaction.values.auth)[interaction.fieldIndex] !== 'keyPath') return false;
    const keyPath = nextKeyPath(interaction.keyOptions ?? [], interaction.values.keyPath, delta);
    if (keyPath === undefined) return false;
    this.update({
      interaction: {
        ...interaction,
        values: { ...interaction.values, keyPath },
      },
    });
    return true;
  }

  hostFormInsert(text: string): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'host-form') return;
    const key = hostFormFields(interaction.values.auth)[interaction.fieldIndex];
    if (!key || key === 'auth') return;
    const inserted = insertTextAtCursor(interaction.values[key], interaction.cursor, text.replace(/\r?\n/g, ' '));
    this.update({
      interaction: {
        ...interaction,
        values: { ...interaction.values, [key]: inserted.text },
        cursor: inserted.cursor,
      },
    });
  }

  hostFormBackspace(): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'host-form') return;
    const key = hostFormFields(interaction.values.auth)[interaction.fieldIndex];
    if (!key || key === 'auth') return;
    const updated = backspaceAtCursor(interaction.values[key], interaction.cursor);
    this.update({
      interaction: {
        ...interaction,
        values: { ...interaction.values, [key]: updated.text },
        cursor: updated.cursor,
      },
    });
  }

  hostFormDelete(): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'host-form') return;
    const key = hostFormFields(interaction.values.auth)[interaction.fieldIndex];
    if (!key || key === 'auth') return;
    const updated = deleteAtCursor(interaction.values[key], interaction.cursor);
    this.update({
      interaction: {
        ...interaction,
        values: { ...interaction.values, [key]: updated.text },
        cursor: updated.cursor,
      },
    });
  }

  hostFormMoveCursor(delta: number): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'host-form') return;
    const key = hostFormFields(interaction.values.auth)[interaction.fieldIndex];
    if (!key) return;
    this.update({
      interaction: {
        ...interaction,
        cursor: moveCursor(interaction.values[key], interaction.cursor, delta),
      },
    });
  }

  hostFormSetCursor(position: number): void {
    const interaction = this.state.interaction;
    if (!interaction || interaction.type !== 'host-form') return;
    const key = hostFormFields(interaction.values.auth)[interaction.fieldIndex];
    if (!key) return;
    this.update({
      interaction: { ...interaction, cursor: clampCursor(interaction.values[key], position) },
    });
  }

  saveHostForm(mode: 'add' | 'edit', originalName: string | undefined, values: HostFormValues): void {
    const port = Number(values.port || '22');
    if (!values.name.trim() || !values.address.trim() || !values.user.trim()) {
      this.error('Host name, address, and user are required.');
      return;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      this.error('Host port must be an integer between 1 and 65535.');
      return;
    }
    if (!HOST_AUTH_OPTIONS.includes(values.auth as HostAuthOption)) {
      this.error(`Auth must be ${HOST_AUTH_OPTIONS.join(', ')}.`);
      return;
    }
    if (values.auth === 'key' && !values.keyPath.trim()) {
      this.error('Key auth requires a key path.');
      return;
    }
    if (this.hostConfigs.some((host) => host.name === values.name && host.name !== originalName)) {
      this.error(`A host named ${values.name} already exists.`);
      return;
    }
    const host: HostConfig = {
      name: values.name.trim(),
      address: values.address.trim(),
      port,
      user: values.user.trim(),
      auth:
        values.auth === 'key'
          ? { type: 'key', keyPath: values.keyPath.trim() }
          : values.auth === 'password'
            ? { type: 'password' }
            : values.auth === 'keyboard-interactive'
              ? { type: 'keyboard-interactive' }
              : { type: 'agent' },
      ...(values.proxyJump.trim() ? { proxyJump: values.proxyJump.trim() } : {}),
      tags: values.tags
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean),
      ...(values.group.trim() ? { group: values.group.trim() } : {}),
    };
    if (mode === 'edit' && originalName) {
      const index = this.hostConfigs.findIndex((entry) => entry.name === originalName);
      if (index >= 0) this.hostConfigs[index] = host;
      this.manager.replaceHost(originalName, host);
    } else {
      this.hostConfigs.push(host);
      this.manager.addHost(host);
    }
    if (this.projectHostNames.has(originalName ?? '') || this.projectHostNames.has(host.name)) {
      this.notice(
        `Host ${host.name} also exists in the project opsh.yaml, which has higher precedence. Edit that file for the change to persist.`,
        'warn',
      );
    }
    void this.persistHosts();
    this.syncHosts();
    this.recomputeTarget();
    this.notice(`${mode === 'edit' ? 'Updated' : 'Added'} host ${host.name}.`, 'success');
  }

  private async deleteHost(name: string): Promise<void> {
    const fromProject = this.projectHostNames.has(name);
    const index = this.hostConfigs.findIndex((host) => host.name === name);
    if (index >= 0) this.hostConfigs.splice(index, 1);
    await this.manager.disconnect(name);
    this.manager.removeHost(name);
    await this.persistHosts();
    this.update({ sidebarIndex: Math.max(0, Math.min(index, this.hostConfigs.length - 1)) });
    this.syncHosts();
    this.recomputeTarget();
    this.notice(
      fromProject
        ? `Removed ${name} for this process, but it is defined in project opsh.yaml and will return on restart. Edit that file to remove it permanently.`
        : `Removed host ${name}.`,
      fromProject ? 'warn' : 'success',
    );
  }

  requestDeleteHost(): void {
    const host = this.state.hosts[this.state.sidebarIndex]?.host;
    if (!host) return;
    this.enqueueInteraction({
      type: 'confirm',
      title: `Delete host ${host.name}?`,
      detail: `This removes it from ${this.configFile.replace(/config\.yaml$/, 'hosts.yaml')}. Open sessions are disconnected.`,
      action: 'delete-host',
      host: host.name,
    });
  }

  private async persistHosts(): Promise<void> {
    try {
      await saveHostsFile(this.hostConfigs);
    } catch (error) {
      this.error(`Could not save hosts.yaml: ${(error as Error).message}`);
    }
  }

  private recomputeTarget(): void {
    if (this.state.targetExpression === 'manual') {
      const selected = this.state.targetHosts.filter((name) => this.hostConfigs.some((host) => host.name === name));
      this.update({
        targetHosts: selected,
        targetLabel: targetCountLabel('manual', selected.length, this.hostConfigs.length),
      });
      return;
    }
    try {
      const resolved = resolveTarget(this.state.targetExpression, this.hostConfigs);
      this.update({
        targetHosts: resolved.hosts.map((host) => host.name),
        targetLabel: targetCountLabel(resolved.expression, resolved.hosts.length, this.hostConfigs.length),
      });
    } catch {
      this.update({
        targetExpression: 'all',
        targetHosts: this.hostConfigs.map((host) => host.name),
        targetLabel: targetCountLabel('all', this.hostConfigs.length, this.hostConfigs.length),
      });
    }
  }

  async connectSelected(): Promise<void> {
    const name = this.selectedHostName();
    if (!name) return;
    this.notice(`Connecting ${name}…`);
    try {
      await this.manager.connect(name);
      if (this.manager.status(name) === 'connected') this.notice(`${name} connected.`, 'success');
      else this.error(`${name}: ${this.manager.error(name) ?? this.manager.status(name)}`);
    } catch (error) {
      this.error(`${name}: ${(error as Error).message}`);
    }
  }

  async disconnectSelected(): Promise<void> {
    const name = this.selectedHostName();
    if (!name) return;
    await this.manager.disconnect(name);
    this.notice(`Disconnected ${name}.`, 'success');
  }

  async reconnectSelected(): Promise<void> {
    const name = this.selectedHostName();
    if (!name) return;
    try {
      await this.manager.reconnect(name);
      this.notice(`Reconnected ${name}.`, 'success');
    } catch (error) {
      this.error(`${name}: ${(error as Error).message}`);
    }
  }

  async shutdown(): Promise<void> {
    this.abortController?.abort();
    for (const pending of [...this.interactions]) pending.resolve({ approved: false });
    this.interactions = [];
    if (this.activeInteraction) {
      this.activeInteraction.resolve({ approved: false });
      this.activeInteraction = undefined;
    }
    this.sudo?.clear();
    await this.stateSave;
    await this.manager?.shutdown();
  }

  configForDisplay(): { configFile: string; rulesDir: string } {
    return { configFile: this.configFile, rulesDir: rulesDir() };
  }
}
