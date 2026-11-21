import fs from 'node:fs/promises';
import path from 'node:path';
import { authPath } from '../config/paths.js';

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FILE_VERSION = 1;

export type CredentialSource = 'env' | 'stored';

let keys: Record<string, string> = {};
let loadPromise: Promise<void> | undefined;
let writeQueue: Promise<void> = Promise.resolve();

/**
 * Validate an auth file without trusting arbitrary JSON. The current format is
 * `{ version, keys: { ENV_NAME: "secret" } }`; a bare map is accepted so an
 * auth file can be written by hand.
 */
export function parseCredentials(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const source =
    record.keys && typeof record.keys === 'object' && !Array.isArray(record.keys)
      ? (record.keys as Record<string, unknown>)
      : record;
  const parsed: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (!ENV_NAME.test(name)) continue;
    if (typeof value !== 'string' || value.length === 0) continue;
    parsed[name] = value;
  }
  return parsed;
}

/** Read and cache `auth.json`. Missing or malformed files yield no keys. */
export async function loadCredentials(): Promise<void> {
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const raw = JSON.parse(await fs.readFile(authPath(), 'utf8')) as unknown;
        keys = parseCredentials(raw);
      } catch {
        keys = {};
      }
    })();
  }
  await loadPromise;
}

/** Environment variables take precedence over stored keys. */
export function credentialFor(env: string): string | undefined {
  const fromEnv = process.env[env];
  if (fromEnv) return fromEnv;
  return keys[env];
}

export function credentialSource(env: string): CredentialSource | undefined {
  if (process.env[env]) return 'env';
  if (keys[env]) return 'stored';
  return undefined;
}

async function writeCredentials(): Promise<void> {
  const file = authPath();
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  const body = `${JSON.stringify({ version: FILE_VERSION, keys: { ...keys } }, null, 2)}\n`;
  await fs.writeFile(tmp, body, { mode: 0o600 });
  await fs.rename(tmp, file);
  // Older files may have been created before this mode was enforced.
  await fs.chmod(file, 0o600).catch(() => {});
}

/**
 * Save a key by its environment-variable name. The in-memory cache is updated
 * before the write so the model can be used for the rest of this session even
 * if persisting fails.
 */
export async function storeCredential(env: string, key: string): Promise<void> {
  if (!ENV_NAME.test(env)) throw new Error(`opsh: invalid credential name "${env}"`);
  const trimmed = key.trim();
  if (!trimmed) throw new Error('opsh: an API key cannot be empty');
  keys = { ...keys, [env]: trimmed };
  const write = (): Promise<void> => writeCredentials();
  writeQueue = writeQueue.then(write, write);
  await writeQueue;
}

/**
 * Remove a stored key. Returns false when the key was not stored (environment
 * variables are owned by the shell and are never touched). The auth file keeps
 * mode 0600 after every write.
 */
export async function deleteCredential(env: string): Promise<boolean> {
  if (!ENV_NAME.test(env)) throw new Error(`opsh: invalid credential name "${env}"`);
  if (!Object.hasOwn(keys, env)) return false;
  const next = { ...keys };
  delete next[env];
  keys = next;
  const write = (): Promise<void> => writeCredentials();
  writeQueue = writeQueue.then(write, write);
  await writeQueue;
  return true;
}

/** Test-only reset so suites do not share credential state. */
export function resetCredentialCacheForTests(): void {
  keys = {};
  loadPromise = undefined;
  writeQueue = Promise.resolve();
}
