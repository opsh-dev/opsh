import { liveRegistration } from '../client/discovery.js';
import { inspectDaemon } from '../client/lifecycle.js';
import type { DaemonInfo } from '../protocol/types.js';
import { compareVersions } from './upgrade.js';

/** The shared daemon, when it answers and runs a release older than `installed`. */
export async function findOutdatedDaemon(installed: string): Promise<DaemonInfo | undefined> {
  const registration = await liveRegistration();
  if (!registration) return undefined;
  const info = await inspectDaemon(registration);
  return info && compareVersions(info.version, installed) < 0 ? info : undefined;
}
