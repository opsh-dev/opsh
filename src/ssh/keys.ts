import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const PRIVATE_KEY_HEADER = /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/;
const PREFERRED_NAMES = ['id_ed25519', 'id_ecdsa', 'id_rsa', 'id_dsa'];
const NON_KEY_FILES = new Set([
  'authorized_keys',
  'authorized_keys2',
  'config',
  'known_hosts',
  'known_hosts.old',
]);

function displayPath(file: string): string {
  const home = os.homedir();
  return file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file;
}

function preferredRank(file: string): number {
  const index = PREFERRED_NAMES.indexOf(path.basename(file));
  return index >= 0 ? index : PREFERRED_NAMES.length;
}

/**
 * Find private keys in an SSH directory. Files are identified by their PEM
 * header, so unusual key names work while config files and public keys are
 * ignored. Paths are returned in the form used in hosts.yaml (`~/...`).
 */
export async function discoverPrivateKeys(
  sshDir = path.join(os.homedir(), '.ssh'),
): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(sshDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const keys: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    const name = entry.name;
    if (
      NON_KEY_FILES.has(name) ||
      name.endsWith('.pub') ||
      name.endsWith('.cert') ||
      name.includes('.sock')
    ) {
      continue;
    }

    const full = path.join(sshDir, name);
    try {
      const handle = await fs.open(full, 'r');
      try {
        const buffer = Buffer.alloc(128);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (PRIVATE_KEY_HEADER.test(buffer.subarray(0, bytesRead).toString('utf8'))) {
          keys.push(displayPath(full));
        }
      } finally {
        await handle.close();
      }
    } catch {
      // Unreadable or non-regular file; ignore it.
    }
  }

  return keys.sort(
    (left, right) => preferredRank(left) - preferredRank(right) || left.localeCompare(right),
  );
}

/** Next key path while cycling a picker. Returns undefined when there are no keys. */
export function nextKeyPath(
  options: readonly string[],
  current: string,
  delta: number,
): string | undefined {
  if (options.length === 0) return undefined;
  const found = options.indexOf(current);
  const start = found < 0 ? 0 : found;
  return options[(start + delta + options.length) % options.length];
}
