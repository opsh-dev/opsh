import type { SudoAccess, SudoPrompt } from '../core/types.js';

export type PasswordPrompt = (host: string, signal?: AbortSignal) => Promise<string>;
/** Whether the login user may run sudo on the host without a password. */
export type PasswordlessCheck = (host: string, signal?: AbortSignal) => Promise<boolean>;

/** Whether sudo refused to run because of its password, rather than the command failing. */
export function isSudoPasswordError(stderr: string): boolean {
  return /^(?:opsh: sudo failed on .*: )?sudo: (?:a password is required|no password was provided|\d+ incorrect password attempts?)/m.test(
    stderr,
  );
}

/**
 * Sudo credentials live in memory for the current process only.
 * They are never written to disk, transcript, audit log, or LLM messages.
 */
export class InMemorySudo implements SudoPrompt {
  private readonly passwords = new Map<string, string>();
  private readonly passwordless = new Map<string, boolean>();

  constructor(
    private readonly prompt: PasswordPrompt,
    private readonly check: PasswordlessCheck = async () => false,
  ) {}

  async probe(host: string, signal?: AbortSignal): Promise<void> {
    if (this.passwords.has(host) || this.passwordless.has(host)) return;
    let passwordless: boolean;
    try {
      passwordless = await this.check(host, signal);
    } catch {
      // Unknown, so ask for the password and check again next time.
      return;
    }
    if (!signal?.aborted) this.passwordless.set(host, passwordless);
  }

  async access(host: string, signal?: AbortSignal): Promise<SudoAccess> {
    const existing = this.passwords.get(host);
    if (existing !== undefined) return { password: existing };
    await this.probe(host, signal);
    if (this.passwordless.get(host)) return {};
    const password = await this.prompt(host, signal);
    if (!password) throw new Error(`opsh: no sudo password supplied for ${host}`);
    this.passwords.set(host, password);
    return { password };
  }

  clear(host?: string): void {
    if (host) {
      this.passwords.delete(host);
      this.passwordless.delete(host);
    } else {
      this.passwords.clear();
      this.passwordless.clear();
    }
  }
}
