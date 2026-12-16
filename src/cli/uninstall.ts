import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline/promises';
import { cacheDir, configDir, dataDir } from '../util/paths.js';
import { isManagedInstall, isStandaloneInstall } from '../update/upgrade.js';

const PACKAGE = '@opsh-dev/opsh';
const BLOCK_START = '# >>> opsh installer >>>';
const BLOCK_END = '# <<< opsh installer <<<';

export interface UninstallOptions {
  execPath?: string;
  platform?: string;
  homeDir?: string;
  configDir?: string;
  dataDir?: string;
  cacheDir?: string;
  profiles?: string[];
  purge?: boolean;
  yes?: boolean;
  dryRun?: boolean;
  log?: (line: string) => void;
  runNpm?: () => Promise<void>;
}

export interface UninstallResult {
  removed: boolean;
  profiles: string[];
  dataDirs: string[];
}

export function removeInstallerBlock(content: string): string {
  return content.replace(
    /(?:\r?\n)?[ \t]*# >>> opsh installer >>>\r?\n[\s\S]*?[ \t]*# <<< opsh installer <<<\r?\n?/g,
    '',
  );
}

export function hasInstallerBlock(content: string): boolean {
  return content.includes(BLOCK_START) && content.includes(BLOCK_END);
}

export async function uninstall(options: UninstallOptions = {}): Promise<UninstallResult> {
  const log = options.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  const execPath = options.execPath ?? process.execPath;
  const platform = options.platform ?? process.platform;
  const home = options.homeDir ?? process.env.HOME ?? os.homedir();
  const profiles = options.profiles ?? defaultProfiles(home);
  const dataDirs = options.purge
    ? [options.configDir ?? configDir(), options.dataDir ?? dataDir(), options.cacheDir ?? cacheDir()]
    : [];
  const standalone = isStandaloneInstall(execPath);

  if (isManagedInstall(execPath)) {
    throw new Error(
      `opsh is managed by a system package manager (${execPath}). Remove it with that package manager instead.`,
    );
  }

  if (options.dryRun) {
    log(`Would remove ${standalone ? execPath : `the global npm package ${PACKAGE}`}`);
    for (const profile of profiles) {
      if (await profileHasBlock(profile)) log(`Would remove the opsh PATH entry from ${profile}`);
    }
    for (const directory of dataDirs) {
      if (fs.existsSync(directory)) log(`Would remove ${directory}`);
    }
    return { removed: false, profiles: [], dataDirs };
  }

  if (options.purge && !options.yes) {
    if (!process.stdin.isTTY) {
      throw new Error('--purge requires --yes when stdin is not a terminal');
    }
    log('This will permanently delete:');
    for (const directory of dataDirs) log(`  ${directory}`);
    if (!(await confirm('Continue? [y/N] '))) {
      log('Cancelled.');
      return { removed: false, profiles: [], dataDirs };
    }
  }

  if (standalone) {
    await removeExecutable(execPath, platform, log);
    log(`Removed ${execPath}`);
  } else {
    await (options.runNpm ?? runNpmUninstall)();
    log(`Removed the global npm package ${PACKAGE}`);
  }

  const updatedProfiles: string[] = [];
  for (const profile of profiles) {
    let content: string;
    try {
      content = await fsp.readFile(profile, 'utf8');
    } catch {
      continue;
    }
    const next = removeInstallerBlock(content);
    if (next === content) continue;
    try {
      await fsp.writeFile(profile, next);
      updatedProfiles.push(profile);
      log(`Removed the opsh PATH entry from ${profile}`);
    } catch (error) {
      log(`Could not update ${profile}: ${(error as Error).message}`);
    }
  }

  for (const directory of dataDirs) {
    await fsp.rm(directory, { recursive: true, force: true });
    log(`Removed ${directory}`);
  }

  if (!options.purge) {
    log('Kept configuration, sessions, tasks, and audit history. Use --purge to remove them.');
  }
  log('If your shell still finds opsh, run "hash -r" or open a new shell.');

  return { removed: true, profiles: updatedProfiles, dataDirs };
}

function defaultProfiles(home: string): string[] {
  const profiles = [
    path.join(home, '.bashrc'),
    path.join(home, '.bash_profile'),
    path.join(home, '.zshrc'),
    path.join(home, '.profile'),
    path.join(home, '.config', 'fish', 'config.fish'),
  ];
  if (process.env.OPSH_SHELL_PROFILE) profiles.push(process.env.OPSH_SHELL_PROFILE);
  return [...new Set(profiles)];
}

async function profileHasBlock(profile: string): Promise<boolean> {
  try {
    return hasInstallerBlock(await fsp.readFile(profile, 'utf8'));
  } catch {
    return false;
  }
}

async function removeExecutable(execPath: string, platform: string, log: (line: string) => void): Promise<void> {
  try {
    await fsp.unlink(execPath);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    if (platform !== 'win32') {
      throw new Error(
        `cannot remove ${execPath} (${(error as Error).message}). Remove it manually, for example: sudo rm "${execPath}"`,
      );
    }
  }

  // Windows keeps a handle on the running executable, so move it aside and let
  // a short-lived shell delete it after this process exits.
  const stale = `${execPath}.old-${process.pid}`;
  await fsp.rename(execPath, stale);
  log(`Scheduled ${stale} for deletion.`);
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `ping -n 3 127.0.0.1 >nul & del /f /q "${stale}"`], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
}

function runNpmUninstall(): Promise<void> {
  const command = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  return new Promise((resolve, reject) => {
    const child = spawn(command, ['uninstall', '--global', PACKAGE], {
      stdio: 'inherit',
      windowsHide: true,
    });
    child.once('error', (error) => {
      reject(new Error(`could not run npm: ${error.message}`));
    });
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(signal ? `npm was terminated by ${signal}` : `npm exited with code ${code}`));
    });
  });
}

async function confirm(question: string): Promise<boolean> {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await input.question(question);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    input.close();
  }
}
