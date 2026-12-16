import { basicAuth } from './auth.js';
import { requestFor } from './routes.js';
import { requestHttp } from './transport.js';
import type { DaemonInfo, DaemonRegistration } from './types.js';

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
    const request = requestFor('daemon.info', {});
    const result = await requestHttp(new URL(request.path, registration.url).toString(), {
      method: request.http,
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
