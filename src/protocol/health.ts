import { requestHttp } from './httpClient.js';
import type { ClientIdentity, DaemonInfo, DaemonRegistration } from './types.js';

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

/**
 * Ask a registered daemon for its health and identity. Discovery uses this
 * instead of a socket probe: a registration whose pid or health does not
 * answer is stale, and a different protocol is reported to the caller.
 */
export async function probeDaemon(
  registration: DaemonRegistration,
  timeoutMs = 1_000,
): Promise<DaemonInfo | undefined> {
  try {
    const result = await requestHttp(new URL('/api/info', registration.url).toString(), {
      method: 'GET',
      headers: { authorization: basicAuth(registration.password) },
      timeoutMs,
    });
    if (result.status !== 200) return undefined;
    const info = JSON.parse(result.body.toString('utf8')) as DaemonInfo;
    if (info.pid !== registration.pid) return undefined;
    return info;
  } catch {
    return undefined;
  }
}
