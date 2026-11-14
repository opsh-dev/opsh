import type { SudoPrompt } from '../core/types.js';

export type PasswordPrompt = (host: string, signal?: AbortSignal) => Promise<string>;

/**
 * Sudo credentials live in memory for the current process only.
 * They are never written to disk, transcript, audit log, or LLM messages.
 */
export class InMemorySudo implements SudoPrompt {
  private readonly passwords = new Map<string, string>();

  constructor(private readonly prompt: PasswordPrompt) {}

  async getPassword(host: string, signal?: AbortSignal): Promise<string> {
    const existing = this.passwords.get(host);
    if (existing !== undefined) return existing;
    const password = await this.prompt(host, signal);
    if (!password) throw new Error(`opsh: no sudo password supplied for ${host}`);
    this.passwords.set(host, password);
    return password;
  }

  setPassword(host: string, password: string): void {
    this.passwords.set(host, password);
  }

  clear(host?: string): void {
    if (host) this.passwords.delete(host);
    else this.passwords.clear();
  }
}
