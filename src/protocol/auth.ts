import type { ClientIdentity } from './types.js';

/** HTTP Basic credentials for the daemon password. */
export function basicAuth(password: string): string {
  return `Basic ${Buffer.from(`opsh:${password}`).toString('base64')}`;
}

/** Headers a client sends so the daemon can route prompts and events to it. */
export function clientHeaders(identity: ClientIdentity): Record<string, string> {
  return {
    'x-opsh-client-id': identity.id,
    'x-opsh-client-kind': identity.kind,
    'x-opsh-client-pid': String(identity.pid),
    'x-opsh-client-version': identity.version,
  };
}
