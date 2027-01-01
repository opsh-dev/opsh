import { readFileSync } from 'node:fs';

/** `process.kill(pid, 0)` is a liveness probe; EPERM still means the process exists. */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** A process, told apart from a later one that got the same pid. */
export interface ProcessIdentity {
  pid: number;
  /** Boot and start time; only known on Linux. */
  start?: string;
}

export function processIdentity(pid = process.pid): ProcessIdentity {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // The name in parentheses may hold spaces; the start time is the 20th field after it.
    const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').slice(0, 8);
    return ticks ? { pid, start: `${ticks}-${boot}` } : { pid };
  } catch {
    return { pid };
  }
}

/** Whether that same process still runs. Without start times, any process with the pid counts. */
export function isSameProcessAlive(identity: ProcessIdentity): boolean {
  if (!isProcessAlive(identity.pid)) return false;
  const { start } = processIdentity(identity.pid);
  return identity.start === undefined || start === undefined || identity.start === start;
}
