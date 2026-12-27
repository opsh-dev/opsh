import fs from 'node:fs/promises';
import path from 'node:path';
import type { HostConfig, OpshConfig } from '../config/types.js';
import {
  loadConfig,
  loadHostsFile,
  loadProjectHosts,
  loadRiskRules,
  mergeHosts,
  saveHostsFile,
} from '../config/loader.js';
import { importSshConfig } from '../config/sshConfig.js';
import { configDir } from '../util/paths.js';
import type { Tone } from '../util/tone.js';
import { loadState, type OpshState } from '../config/state.js';
import { loadCredentials } from '../llm/credentials.js';
import { loadModelCatalog, type CatalogLoadResult } from '../llm/catalogSource.js';
import { HookRegistry } from '../core/hooks.js';
import type { Approver } from '../core/types.js';
import { Redactor } from '../safety/redaction.js';
import { ApprovalManager, type ApprovalManagerOptions } from '../safety/approval.js';
import { AuditLog } from '../safety/audit.js';
import { RiskClassifier } from '../safety/risk.js';
import { InMemorySudo } from '../safety/sudo.js';
import { discoverPrivateKeys } from '../ssh/keys.js';
import { ConnectionManager } from '../ssh/manager.js';
import type { SshSecretPrompts } from '../ssh/connection.js';
import { ToolExecutor } from '../tools/executor.js';
import { RunJournal } from '../tools/runs/journal.js';
import { RunSupervisor } from '../tools/runs/supervisor.js';
import { TargetRuntime } from '../core/targetRuntime.js';
import {
  formatMcpConfigIssues,
  loadMcpConfig,
  type LoadedMcpConfig,
} from '../config/mcp.js';
import { McpManager, mcpSecretValues } from '../tools/mcp/manager.js';

export interface ServiceOptions {
  approver: Approver;
  prompts: SshSecretPrompts;
  promptSecret: (title: string, label: string, host: string, signal?: AbortSignal) => Promise<string>;
  notice: (text: string, tone?: Tone) => void;
  /**
   * Operator directory for project config (`opsh.yaml`) and audit entries.
   * Defaults to the process working directory.
   */
  cwd?: string;
}

/** The workspace plus the SSH, tool, and safety stack a server runs tasks with. */
export interface Services extends LoadedWorkspace {
  manager: ConnectionManager;
  /** Process registry shared by every session tab. */
  runs: RunSupervisor;
  /** Durable run history, reconciled at startup. */
  journal: RunJournal;
  redactor: Redactor;
  /** Hash-chained audit log shared by every executor. */
  audit: AuditLog;
  approvals: ApprovalManager;
  sudo: InMemorySudo;
  executor: ToolExecutor;
  /** A fresh executor with isolated task events and approval state, for one tab. */
  createExecutor: (approvals: ApprovalManager, redactor?: Redactor) => ToolExecutor;
  /** Session target inventory, connection status, and resolved profiles. */
  targets: TargetRuntime;
  /** MCP connections shared by tasks in this workspace. */
  mcp: McpManager;
  /** Internal observer hooks shared by approval, tool, and task layers. */
  hooks: HookRegistry;
}

async function autoImportHosts(
  existing: HostConfig[],
  groups: string[],
  notice: (text: string, tone?: Tone) => void,
): Promise<void> {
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
    await saveHostsFile(
      imported.hosts.map((host) => ({ ...host, platform: 'auto' as const })),
      groups,
    );
    notice(`Imported ${imported.hosts.length} host(s) from ~/.ssh/config.`, 'success');
    if (imported.skipped.length) {
      notice(`Skipped wildcard SSH config entries: ${imported.skipped.join(', ')}`, 'info');
    }
  }
  for (const warning of imported.warnings) notice(`SSH config: ${warning}`, 'warn');
  await fs.writeFile(marker, new Date().toISOString(), { mode: 0o600 });
}

/**
 * Configuration and inventory without any way to execute: what a client that
 * sends its tasks to a server needs to render hosts, models, and settings.
 */
export interface LoadedWorkspace {
  config: OpshConfig;
  configFile: string;
  projectFile?: string;
  warnings: string[];
  hostConfigs: HostConfig[];
  groups: string[];
  privateKeys: string[];
  projectHostNames: Set<string>;
  /** Entries of `hosts.yaml` that a project host of the same name replaces. */
  shadowedHosts: HostConfig[];
  redactor: Redactor;
  savedState: OpshState;
  catalogStatus: CatalogLoadResult;
  mcpConfig: LoadedMcpConfig;
}

/** Load configuration, credentials, the model catalog, and hosts (importing ~/.ssh/config once). */
export async function loadWorkspace(
  options: Pick<ServiceOptions, 'notice' | 'cwd'>,
): Promise<LoadedWorkspace> {
  const cwd = options.cwd ?? process.cwd();
  await loadCredentials();
  const catalogStatus = await loadModelCatalog();
  const loaded = await loadConfig({ cwd });
  const config = loaded.config;
  const userHostsFile = await loadHostsFile();
  const projectHosts = await loadProjectHosts(cwd);
  const projectHostNames = new Set(projectHosts.map((host) => host.name));
  await autoImportHosts([...userHostsFile.hosts, ...projectHosts], userHostsFile.groups ?? [], options.notice);
  const latest = await loadHostsFile();
  const mcpConfig = await loadMcpConfig({ cwd });
  return {
    config,
    configFile: loaded.configFile,
    ...(loaded.projectFile ? { projectFile: loaded.projectFile } : {}),
    warnings: [...loaded.warnings, ...formatMcpConfigIssues(mcpConfig)],
    hostConfigs: mergeHosts(latest.hosts, projectHosts),
    groups: latest.groups ?? [],
    privateKeys: await discoverPrivateKeys().catch(() => []),
    projectHostNames,
    shadowedHosts: latest.hosts.filter((host) => projectHostNames.has(host.name)),
    redactor: new Redactor(config.app.redactionPatterns),
    savedState: await loadState(),
    catalogStatus,
    mcpConfig,
  };
}

/** Load the workspace and construct the SSH/tool stack that executes tasks. */
export async function createServices(options: ServiceOptions): Promise<Services> {
  const cwd = options.cwd ?? process.cwd();
  const workspace = await loadWorkspace(options);
  const { config, hostConfigs } = workspace;
  const redactor = workspace.redactor.withSecrets(
    mcpSecretValues(workspace.mcpConfig.servers),
  );
  const rules = await loadRiskRules();
  const classifier = new RiskClassifier(rules, {
    policy: config.safety.egress,
    allowlist: config.safety.egressAllowlist,
    inventory: () => hostConfigs.flatMap((host) => [host.name, host.address]),
  });
  const hooks = new HookRegistry();
  const mcp = new McpManager({
    servers: workspace.mcpConfig.servers,
    workspaceRoot: cwd,
    redactor,
  });
  const audit = new AuditLog(config.audit, redactor, hooks);
  const approvals = new ApprovalManager({
    config: config.approval,
    redactor,
    approver: options.approver,
    hooks,
  } satisfies ApprovalManagerOptions);
  const sudo = new InMemorySudo(
    (host, signal) => options.promptSecret('sudo password', `Password for sudo on ${host}:`, host, signal),
    (host, signal) => manager.hasPasswordlessSudo(host, signal),
  );
  const manager = new ConnectionManager({
    hosts: hostConfigs,
    app: config.app,
    ssh: config.ssh,
    prompts: options.prompts,
  });
  const targets = new TargetRuntime({
    hosts: hostConfigs,
    status: (host) => manager.status(host),
    connect: (host, signal) => manager.connect(host, signal),
    probe: (host, timeoutMs) => manager.probePlatform(host, timeoutMs),
    audit: async (result, context) => {
      await audit.append({
        ts: new Date().toISOString(),
        taskId: context.taskId,
        host: result.host,
        command: 'opsh platform auto-detect (fixed read-only probe)',
        risk: 'read-only',
        approvalSource: 'auto',
        exitCode: result.platform ? 0 : 1,
        durationMs: result.durationMs,
        timedOut: false,
        userPrompt: context.prompt,
        cwd,
        action: 'target',
        scope: 'remote',
        decision: 'allow',
        rule: result.platform ? 'platform.auto' : 'platform.auto.failed',
        ...(result.platform ? { platform: result.platform } : {}),
        capabilities: ['read'],
      });
    },
  });
  const journal = new RunJournal();
  await journal.reconcile();
  await journal.prune();
  const runs = new RunSupervisor(manager, {
    redact: (text) => redactor.redact(text),
    onStart: (record) => {
      void journal.record(record);
    },
    onUpdate: (record) => {
      void journal.record(record);
    },
    onEnd: (record) => {
      void journal.record(record);
    },
  });
  const createExecutor = (tabApprovals: ApprovalManager, executorRedactor: Redactor = redactor): ToolExecutor =>
    new ToolExecutor({
      sessions: manager,
      runs,
      classifier,
      approvals: tabApprovals,
      audit,
      redactor: executorRedactor,
      sudo,
      config: {
        concurrency: config.app.concurrency,
        maxOutputBytes: config.app.maxOutputBytes,
        maxCaptureBytes: config.app.maxCaptureBytes,
        maxToolResultChars: config.app.maxToolResultChars,
        commandTimeoutMs: config.app.commandTimeoutMs,
        failFast: config.app.failFast,
      },
      targets,
      egress: {
        policy: config.safety.egress,
        allowlist: config.safety.egressAllowlist,
        inventory: hostConfigs.flatMap((host) => [host.name, host.address]),
      },
      cwd,
      mcp,
      hooks,
    });
  const executor = createExecutor(approvals);

  return {
    ...workspace,
    manager,
    runs,
    journal,
    redactor,
    audit,
    approvals,
    sudo,
    executor,
    createExecutor,
    targets,
    mcp,
    hooks,
  };
}
