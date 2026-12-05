import { loadConfig, loadHostsFile, loadProjectHosts, mergeHosts } from '../config/loader.js';
import type { HostConfig, OpshConfig } from '../config/types.js';
import type { SshSecretPrompts } from '../ssh/connection.js';

export interface CliHostContext {
  config: OpshConfig;
  configFile: string;
  hostConfigs: HostConfig[];
}

/** Load config and the merged host inventory for a one-shot command. */
export async function loadCliHostContext(): Promise<CliHostContext> {
  const loaded = await loadConfig();
  const file = await loadHostsFile();
  const projectHosts = await loadProjectHosts();
  return {
    config: loaded.config,
    configFile: loaded.configFile,
    hostConfigs: mergeHosts(file.hosts, projectHosts),
  };
}

/** SSH prompts for one-shot commands that have no interactive secret UI. */
export function nonInteractivePrompts(): SshSecretPrompts {
  return {
    password: async (host: string): Promise<string> => {
      throw new Error(`opsh: ${host} needs an SSH password; run opsh interactively instead.`);
    },
    passphrase: async (host: string, keyPath: string): Promise<string> => {
      throw new Error(`opsh: ${keyPath} needs a passphrase for ${host}; run opsh interactively instead.`);
    },
  };
}
