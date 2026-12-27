import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, createHmac } from 'node:crypto';
import type { HostKeyPolicy } from '../config/types.js';
import { expandHome } from '../util/paths.js';

type HostKeyStatus = 'match' | 'mismatch' | 'unknown' | 'revoked';

export interface HostKeyVerification {
  status: HostKeyStatus;
  expectedFingerprints: string[];
  message?: string;
}

export interface KnownHostEntry {
  patterns: string[];
  revoked: boolean;
  keyType: string;
  key: Buffer;
}

export function parseKnownHosts(text: string): KnownHostEntry[] {
  const entries: KnownHostEntry[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    let revoked = false;
    let marker: string | undefined;
    if (parts[0]?.startsWith('@')) {
      marker = parts.shift();
      revoked = marker === '@revoked';
      if (marker === '@cert-authority') continue;
    }
    if (parts.length < 3) continue;
    const [hostField, keyType, keyBase64, ...rest] = parts;
    if (!hostField || !keyType || !keyBase64) continue;
    // Comments can contain anything; ignore 'rest'.
    void rest;
    const patterns = hostField.split(',').filter(Boolean);
    try {
      entries.push({ patterns, revoked, keyType, key: Buffer.from(keyBase64, 'base64') });
    } catch {
      // Ignore malformed lines.
    }
  }
  return entries;
}

function sha256Fingerprint(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

function globMatch(pattern: string, host: string, port: number): boolean {
  let candidate = host;
  if (port !== 22) candidate = `[${host}]:${port}`;
  if (pattern.startsWith('|1|')) {
    const [, , saltB64, hashB64] = pattern.split('|');
    if (!saltB64 || !hashB64) return false;
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const actual = createHmac('sha1', salt).update(candidate).digest();
    return actual.length === expected.length && actual.equals(expected);
  }
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i').test(candidate);
}

function entryMatches(entry: KnownHostEntry, host: string, port: number): boolean {
  let matched = false;
  for (const pattern of entry.patterns) {
    if (pattern.startsWith('!')) {
      if (globMatch(pattern.slice(1), host, port)) return false;
    } else if (globMatch(pattern, host, port)) {
      matched = true;
    }
  }
  return matched;
}

export function keyTypeFromBlob(key: Buffer): string {
  try {
    const length = key.readUInt32BE(0);
    return key.subarray(4, 4 + length).toString('ascii');
  } catch {
    return 'ssh-ed25519';
  }
}

export class KnownHosts {
  private cache: { version: string; entries: KnownHostEntry[] } | undefined;

  constructor(
    readonly file: string,
    readonly policy: HostKeyPolicy = 'strict',
  ) {}

  /** Parsed again whenever the file changes, so an edit applies without a restart. */
  private async load(): Promise<KnownHostEntry[]> {
    const file = expandHome(this.file);
    try {
      const { ino, size, mtimeMs } = await fs.stat(file);
      const version = `${ino}:${size}:${mtimeMs}`;
      if (this.cache?.version !== version) {
        this.cache = { version, entries: parseKnownHosts(await fs.readFile(file, 'utf8')) };
      }
      return this.cache.entries;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  /** Key types listed for a host, without revoked keys. */
  async keyTypes(host: string, port: number): Promise<string[]> {
    const entries = await this.load();
    return [
      ...new Set(
        entries
          .filter((entry) => !entry.revoked && entryMatches(entry, host, port))
          .map((entry) => entry.keyType),
      ),
    ];
  }

  /** `proxied`: ssh-keyscan cannot fetch this key, because the host has an alias or a proxy command. */
  async verify(host: string, port: number, key: Buffer, proxied = false): Promise<HostKeyVerification> {
    const entries = await this.load();
    const matches = entries.filter((entry) => entryMatches(entry, host, port));
    // As in OpenSSH, a revoked key is refused even when another line lists it.
    if (matches.some((entry) => entry.revoked && entry.key.equals(key))) {
      return {
        status: 'revoked',
        expectedFingerprints: [],
        message: `REVOKED HOST KEY for ${host}:${port}. Refusing to connect. ${this.file} marks the presented key ${sha256Fingerprint(key)} as @revoked.`,
      };
    }
    // A revoked line only bans its own key. It says nothing about which key is expected.
    const candidates = matches.filter((entry) => !entry.revoked);
    if (candidates.length === 0) {
      return {
        status: 'unknown',
        expectedFingerprints: [],
        message:
          this.policy === 'strict' && proxied
            ? `Host key for ${host}${port === 22 ? '' : `:${port}`} is not in ${this.file}. The server presented ${sha256Fingerprint(key)}. After verifying it out of band, record it by connecting once with ssh.`
            : this.policy === 'strict'
              ? `Host key for ${host}:${port} is not in ${this.file}. Add it with "ssh-keyscan -p ${port} ${host} >> ${this.file}" after verifying it out of band.`
              : `First-seen host key for ${host}:${port} will be trusted (accept-new).`,
      };
    }
    const matching = candidates.filter((entry) => entry.key.equals(key));
    if (matching.length > 0) return { status: 'match', expectedFingerprints: [sha256Fingerprint(key)] };
    return {
      status: 'mismatch',
      expectedFingerprints: [...new Set(candidates.map((entry) => sha256Fingerprint(entry.key)))],
      message: `HOST KEY MISMATCH for ${host}:${port}. Refusing to connect. The presented key was ${sha256Fingerprint(key)}; known key(s): ${[
        ...new Set(candidates.map((entry) => sha256Fingerprint(entry.key))),
      ].join(', ')}. Investigate a possible MITM or server reinstall; update ${this.file} manually only after verification.`,
    };
  }

  async trust(host: string, port: number, key: Buffer, keyType = 'ssh-ed25519'): Promise<void> {
    const target = expandHome(this.file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const hostField = port === 22 ? host : `[${host}]:${port}`;
    await fs.appendFile(target, `${hostField} ${keyType} ${key.toString('base64')}\n`, { mode: 0o600 });
    this.cache = undefined;
  }
}

export function hostKeyErrorMessage(verification: HostKeyVerification): string {
  return verification.message ?? 'Host key verification failed';
}
