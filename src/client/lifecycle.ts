import type { DaemonInfo, DaemonRegistration, RunInfo } from '../protocol/types.js';
import { basicAuth, clientHeaders } from '../protocol/auth.js';
import { probeDaemon } from '../protocol/health.js';
import { requestFor } from '../protocol/routes.js';
import { requestHttp } from '../protocol/transport.js';
import { isProcessAlive } from '../util/process.js';
import { terminalSafeDeep } from '../util/terminalText.js';
import { clientIdentity } from './client.js';

/**
 * Stopping a daemon that may come from another opsh release. `DaemonClient`
 * refuses a different protocol, but an upgrade must still be able to look at
 * the old daemon and stop it, so this module uses only the info and stop
 * routes. Keep both routes compatible across protocol versions.
 */

const STOP_TIMEOUT_MS = 20_000;
const POLL_MS = 1_000;
/** Unanswered probes in a row before a waiting restart gives up. */
const MAX_MISSED_PROBES = 5;

/**
 * - `stopping`: the daemon accepted the request.
 * - `busy`: it refused because runs are active.
 * - `unanswered`: it does not support the request, or did not answer.
 */
export type StopAnswer = 'stopping' | 'busy' | 'unanswered';

/** Ask a registered daemon who it is, whatever protocol it speaks. */
export async function inspectDaemon(
  registration: DaemonRegistration,
  timeoutMs = 2_000,
): Promise<DaemonInfo | undefined> {
  const info = await probeDaemon(registration, timeoutMs);
  return info && terminalSafeDeep(info);
}

/** Active runs a daemon reports; another release may report them differently. */
export function activeRuns(info: DaemonInfo): RunInfo[] {
  return Array.isArray(info.runs) ? info.runs : [];
}

/** Without `force`, the daemon itself refuses while any run is active. */
export async function requestStop(registration: DaemonRegistration, force: boolean): Promise<StopAnswer> {
  const request = requestFor('daemon.stop', { force });
  try {
    const result = await requestHttp(new URL(request.path, registration.url).toString(), {
      method: request.http,
      headers: {
        ...clientHeaders(clientIdentity('cli')),
        authorization: basicAuth(registration.password),
        'content-type': 'application/json',
      },
      body: request.body,
      timeoutMs: 5_000,
    });
    if (result.status >= 200 && result.status < 300) return 'stopping';
    const answer = JSON.parse(result.body.toString('utf8')) as { error?: { code?: string } };
    return answer.error?.code === 'busy' ? 'busy' : 'unanswered';
  } catch {
    return 'unanswered';
  }
}

export async function waitForExit(pid: number, timeoutMs = STOP_TIMEOUT_MS): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return !isProcessAlive(pid);
}

export interface IdleStopOptions {
  /** Called when the set of runs being waited for, or their prompts, changes. */
  onWaiting?: (runs: RunInfo[]) => void;
  pollMs?: number;
}

/**
 * Stop a daemon once no run is active, never cancelling one. The daemon makes
 * the final check, so a run that starts between the poll and the request is
 * waited for as well.
 */
export async function requestStopWhenIdle(
  registration: DaemonRegistration,
  options: IdleStopOptions = {},
): Promise<StopAnswer> {
  let shown = '';
  let missed = 0;
  for (;;) {
    const info = await inspectDaemon(registration);
    if (!info) {
      if (!isProcessAlive(registration.pid)) return 'stopping';
      missed += 1;
      if (missed >= MAX_MISSED_PROBES) return 'unanswered';
    } else {
      missed = 0;
      const runs = activeRuns(info);
      if (runs.length === 0) {
        const answer = await requestStop(registration, false);
        if (answer !== 'busy') return answer;
      } else {
        const key = runs.map((run) => `${run.id}:${run.pending}`).join(' ');
        if (key !== shown) options.onWaiting?.(runs);
        shown = key;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? POLL_MS));
  }
}
