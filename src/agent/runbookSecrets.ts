import { execFile } from 'node:child_process';
import { UserError } from '../util/errors.js';
import { SHELL_UNSAFE, shellQuoteFor, type RunbookDocument } from './runbooks.js';

const MAX_SECRET_OUTPUT = 64 * 1024;
const DEFAULT_COMMAND_TIMEOUT_MS = 10_000;

export interface SecretPromptRequest {
  runbook: string;
  name: string;
  description?: string;
}

export interface SecretCommandRequest extends SecretPromptRequest {
  command: readonly string[];
}

export interface SecretResolutionDeps {
  /** Environment to read for source: env. Defaults to this process's environment. */
  env?: NodeJS.ProcessEnv;
  /** Hidden prompt for source: prompt. Absent in headless commands. */
  prompt?: (request: SecretPromptRequest) => Promise<string>;
  /** Explicit confirmation before running source: command. */
  authorizeCommand?: (request: SecretCommandRequest) => Promise<boolean> | boolean;
  signal?: AbortSignal;
  commandTimeoutMs?: number;
}

function runSecretCommand(
  command: readonly string[],
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<string> {
  const [file, ...args] = command;
  if (!file) return Promise.reject(new UserError('runbook secret source command is empty'));
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: MAX_SECRET_OUTPUT,
        windowsHide: true,
        ...(signal ? { signal } : {}),
      },
      (error, stdout) => {
        if (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (signal?.aborted || error.name === 'AbortError') {
            reject(new UserError('runbook secret source command was cancelled'));
          } else if (error.killed || code === 'ETIMEDOUT') {
            reject(new UserError(`runbook secret source command timed out after ${timeoutMs} ms`));
          } else if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
            reject(new UserError('runbook secret source command returned too much output'));
          } else if (typeof code === 'number') {
            reject(new UserError(`runbook secret source command exited with code ${code}`));
          } else {
            reject(new UserError('runbook secret source command could not be run'));
          }
          return;
        }
        resolve(String(stdout).replace(/[\r\n]+$/, ''));
      },
    );
  });
}

/**
 * Resolve every declared secret variable from its configured source. This runs
 * on the invoking client so env, hidden prompts, and local password-manager
 * commands use the operator's environment, not an older daemon's.
 */
export async function resolveSecretVariables(
  runbook: RunbookDocument,
  deps: SecretResolutionDeps = {},
): Promise<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const [name, variable] of Object.entries(runbook.variables)) {
    if (variable.secret !== true) continue;
    const description = variable.description;
    const metadata = {
      runbook: runbook.id,
      name,
      ...(description !== undefined ? { description } : {}),
    };
    let value: string;
    switch (variable.source) {
      case 'env': {
        const envName = variable.env ?? '';
        const env = deps.env ?? process.env;
        const raw = env[envName];
        if (raw === undefined || raw === '') {
          throw new UserError(
            `runbook "${runbook.id}" secret variable "${name}" requires environment variable ${envName}`,
          );
        }
        value = raw;
        break;
      }
      case 'prompt': {
        if (!deps.prompt) {
          throw new UserError(
            `runbook "${runbook.id}" secret variable "${name}" needs a hidden prompt; run it from the TUI`,
          );
        }
        value = await deps.prompt(metadata);
        if (!value) {
          throw new UserError(`runbook "${runbook.id}" secret variable "${name}" was not provided`);
        }
        break;
      }
      case 'command': {
        const command = variable.command ?? [];
        if (!deps.authorizeCommand) {
          throw new UserError(
            `runbook "${runbook.id}" secret variable "${name}" runs a local command; confirm it interactively or pass --allow-secret-command`,
          );
        }
        if (!(await deps.authorizeCommand({ ...metadata, command }))) {
          throw new UserError(
            `runbook "${runbook.id}" secret source command for "${name}" was not approved`,
          );
        }
        value = await runSecretCommand(
          command,
          deps.signal,
          deps.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
        );
        if (!value) {
          throw new UserError(
            `runbook "${runbook.id}" secret source command for "${name}" returned an empty value`,
          );
        }
        break;
      }
      default:
        throw new UserError(`runbook "${runbook.id}" secret variable "${name}" has no valid source`);
    }
    if (SHELL_UNSAFE.test(value)) {
      throw new UserError(`runbook secret variable "${name}" contains a newline or NUL`);
    }
    values[name] = value;
  }
  return values;
}

/** Validate secret values received from a client and keep only declared secret variables. */
export function validateSecretVariables(
  runbook: Pick<RunbookDocument, 'id' | 'variables'>,
  provided: Readonly<Record<string, string>> = {},
): Record<string, string> {
  for (const name of Object.keys(provided)) {
    if (runbook.variables[name]?.secret !== true) {
      throw new UserError(`runbook "${runbook.id}" has no secret variable "${name}"`);
    }
  }
  const values: Record<string, string> = {};
  for (const [name, variable] of Object.entries(runbook.variables)) {
    if (variable.secret !== true) continue;
    const value = provided[name];
    if (value === undefined || value === '') {
      throw new UserError(`runbook "${runbook.id}" requires secret variable "${name}"`);
    }
    if (SHELL_UNSAFE.test(value)) {
      throw new UserError(`runbook secret variable "${name}" contains a newline or NUL`);
    }
    values[name] = value;
  }
  return values;
}

/**
 * Literal forms a secret can take in commands, outputs, and quoted shell
 * arguments. Longest first so a quoted argument is masked as one token.
 */
export function secretRedactionValues(
  secrets: Readonly<Record<string, string>>,
): string[] {
  const values = new Set<string>();
  for (const secret of Object.values(secrets)) {
    if (!secret) continue;
    values.add(secret);
    for (const shell of ['sh', 'powershell', 'vendor'] as const) {
      try {
        values.add(shellQuoteFor(secret, shell));
      } catch {
        // Vendor quoting rejects some characters; the POSIX/PowerShell forms remain.
      }
    }
  }
  return [...values].sort((left, right) => right.length - left.length);
}
