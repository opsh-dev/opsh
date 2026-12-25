import { loadConfig, loadHostsFile, loadProjectHosts, mergeHosts } from '../config/loader.js';
import type { ServiceOptions } from '../agent/services.js';
import type { HostConfig, HostsFile, OpshConfig } from '../config/types.js';
import type { SshSecretPrompts } from '../ssh/connection.js';

export interface CliHostContext {
  config: OpshConfig;
  configFile: string;
  hostConfigs: HostConfig[];
}

/** User and project host inventory, merged in display order. */
export interface CliHostInventory {
  user: HostsFile;
  projectHosts: HostConfig[];
  hosts: HostConfig[];
}

export async function loadHostInventory(cwd = process.cwd()): Promise<CliHostInventory> {
  const user = await loadHostsFile();
  const projectHosts = await loadProjectHosts(cwd);
  return { user, projectHosts, hosts: mergeHosts(user.hosts, projectHosts) };
}

/** Load config and the merged host inventory for a one-shot command. */
export async function loadCliHostContext(): Promise<CliHostContext> {
  const loaded = await loadConfig();
  const { hosts } = await loadHostInventory();
  return {
    config: loaded.config,
    configFile: loaded.configFile,
    hostConfigs: hosts,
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
    challenge: async (host: string): Promise<string> => {
      throw new Error(`opsh: ${host} asks for a login code; run opsh interactively instead.`);
    },
  };
}

/** Secret prompts fail closed in one-shot commands without an interactive UI. */
export function nonInteractivePromptSecret(): ServiceOptions['promptSecret'] {
  return async (title, _label, host) => {
    throw new Error(`opsh: ${title} for ${host} needs an interactive terminal.`);
  };
}
