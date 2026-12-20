import process from 'node:process';
import {
  ensureInitialConfigFiles,
  loadConfig,
  loadHostsFile,
  loadProjectHosts,
} from '../../config/loader.js';
import { configDir, hostsPath, rulesDir, auditPath } from '../../util/paths.js';
import { loadState } from '../../config/state.js';
import { availableModels, modelDisplay, pickInitialModel } from '../../llm/registry.js';
import { loadCredentials } from '../../llm/credentials.js';
import { loadModelCatalog } from '../../llm/catalogSource.js';
import { formatMcpConfigIssues, loadMcpConfig } from '../../config/mcp.js';
import { loadInstalledPackages } from '../../config/packages.js';
import { fail } from '../../startup.js';

export async function cmdConfig(args: string[]): Promise<void> {
  if (args[0] === 'init') {
    await ensureInitialConfigFiles();
    process.stdout.write(`opsh: initialized\n  config: ${configDir()}/config.yaml\n  hosts:  ${hostsPath()}\n  rules:  ${rulesDir()}/\n  audit:  ${auditPath()}\n`);
    return;
  }
  if (args[0] === 'validate') {
    await loadCredentials();
    await loadModelCatalog();
    const loaded = await loadConfig();
    await loadHostsFile();
    await loadProjectHosts();
    const state = await loadState();
    const active = pickInitialModel(loaded.config.llm, state.activeModel);
    const mcp = await loadMcpConfig();
    const packages = await loadInstalledPackages();
    process.stdout.write(
      `opsh: configuration valid\n  config: ${loaded.configFile}\n${loaded.projectFile ? `  project: ${loaded.projectFile}\n` : ''}  models: ${availableModels(loaded.config.llm).length}\n  active: ${modelDisplay(active)}\n  egress: ${loaded.config.safety.egress}${loaded.config.safety.egressAllowlist.length > 0 ? ` (${loaded.config.safety.egressAllowlist.length} allowlisted)` : ''}\n  hosts: ${hostsPath()}\n  rules: ${rulesDir()}\n  mcp: ${mcp.servers.length} server(s) (${mcp.userFile}${mcp.projectTrust ? `, project ${mcp.projectTrust}` : ''})\n  packages: ${packages.packages.length} loaded (${packages.declarations.length} declared)\n`,
    );
    for (const warning of [...loaded.warnings, ...formatMcpConfigIssues(mcp), ...packages.warnings]) {
      process.stdout.write(`  warning: ${warning}\n`);
    }
    return;
  }
  fail('opsh: usage: opsh config <init|validate>');
}
