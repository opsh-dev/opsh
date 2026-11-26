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
import { loadState, type OpshState } from '../config/state.js';
import { loadCredentials } from '../llm/credentials.js';
import { loadModelCatalog, type CatalogLoadResult } from '../llm/catalogSource.js';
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
import type { Tone } from './format.js';

export interface ServiceOptions {
  approver: Approver;
  prompts: SshSecretPrompts;
  promptSecret: (title: string, label: string, host: string, signal?: AbortSignal) => Promise<string>;
  notice: (text: string, tone?: Tone) => void;
}

/** Everything the controller needs after config and host discovery. */
export interface Services {
  config: OpshConfig;
  configFile: string;
  projectFile?: string;
  warnings: string[];
  hostConfigs: HostConfig[];
  groups: string[];
  privateKeys: string[];
  projectHostNames: Set<string>;
  manager: ConnectionManager;
  redactor: Redactor;
  approvals: ApprovalManager;
  sudo: InMemorySudo;
  executor: ToolExecutor;
  /** A fresh executor with isolated task events and approval state, for one tab. */
  createExecutor: (approvals: ApprovalManager) => ToolExecutor;
  savedState: OpshState;
  catalogStatus: CatalogLoadResult;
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
    await saveHostsFile(imported.hosts, groups);
    notice(`Imported ${imported.hosts.length} host(s) from ~/.ssh/config.`, 'success');
    if (imported.skipped.length) {
      notice(`Skipped wildcard SSH config entries: ${imported.skipped.join(', ')}`, 'info');
    }
  }
  await fs.writeFile(marker, new Date().toISOString(), { mode: 0o600 });
}

/** Load configuration, hosts, credentials, and construct the SSH/tool stack. */
export async function createServices(options: ServiceOptions): Promise<Services> {
  await loadCredentials();
  const catalogStatus = await loadModelCatalog();
  const loaded = await loadConfig();
  const config = loaded.config;
  const userHostsFile = await loadHostsFile();
  const projectHosts = await loadProjectHosts();
  const projectHostNames = new Set(projectHosts.map((host) => host.name));
  await autoImportHosts([...userHostsFile.hosts, ...projectHosts], userHostsFile.groups ?? [], options.notice);
  const latest = await loadHostsFile();
  const hostConfigs = mergeHosts(latest.hosts, projectHosts);
  const privateKeys = await discoverPrivateKeys().catch(() => []);
  const rules = await loadRiskRules();
  const redactor = new Redactor(config.app.redactionPatterns);
  const classifier = new RiskClassifier(rules);
  const audit = new AuditLog(config.audit, redactor);
  const approvals = new ApprovalManager({
    config: config.approval,
    redactor,
    approver: options.approver,
  } satisfies ApprovalManagerOptions);
  const sudo = new InMemorySudo((host, signal) =>
    options.promptSecret('sudo password', `Password for sudo on ${host}:`, host, signal),
  );
  const manager = new ConnectionManager({
    hosts: hostConfigs,
    app: config.app,
    ssh: config.ssh,
    prompts: options.prompts,
  });
  const createExecutor = (tabApprovals: ApprovalManager): ToolExecutor =>
    new ToolExecutor({
      sessions: manager,
      classifier,
      approvals: tabApprovals,
      audit,
      redactor,
      sudo,
      config: {
        concurrency: config.app.concurrency,
        maxOutputBytes: config.app.maxOutputBytes,
        maxCaptureBytes: config.app.maxCaptureBytes,
        commandTimeoutMs: config.app.commandTimeoutMs,
        failFast: config.app.failFast,
      },
      hosts: hostConfigs,
    });
  const executor = createExecutor(approvals);
  const savedState = await loadState();

  return {
    config,
    configFile: loaded.configFile,
    ...(loaded.projectFile ? { projectFile: loaded.projectFile } : {}),
    warnings: loaded.warnings,
    hostConfigs,
    groups: latest.groups ?? [],
    privateKeys,
    projectHostNames,
    manager,
    redactor,
    approvals,
    sudo,
    executor,
    createExecutor,
    savedState,
    catalogStatus,
  };
}
