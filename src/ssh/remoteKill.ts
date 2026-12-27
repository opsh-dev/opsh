import type { TargetPlatform } from '../config/types.js';

/**
 * TERM, then KILL, then check. Exits 0 only when the process is gone. Any other
 * answer, such as "not permitted" for a root process, counts as alive.
 *
 * There is no `--` before the group: dash rejects it and would leave the
 * children running.
 *
 * Linux commands lead their own process group. macOS and BSD have no util-linux
 * `setsid`, so only the visible children are killed there, and a daemon that
 * creates a new process group can escape.
 */
export function killScript(pid: number, platform?: TargetPlatform): string {
  const group = platform === undefined || platform === 'linux';
  const send = (signal: string): string =>
    group
      ? `kill -${signal} -${pid} 2>/dev/null || kill -${signal} ${pid} 2>/dev/null`
      : `pkill -${signal} -P ${pid} 2>/dev/null; kill -${signal} ${pid} 2>/dev/null`;
  return `LC_ALL=C; export LC_ALL
${send('TERM')}; sleep 0.3; ${send('KILL')}
for i in 1 2 3 4 5; do
  e=$(kill -0 ${group ? `-${pid}` : pid} 2>&1) || case "$e" in *'o such process'*) exit 0;; esac
  sleep 0.1
done
exit 3`;
}

/** Print pid and elapsed time. BusyBox `ps` has no `-p`, so it lists everything. */
export function elapsedCommand(pid: number): string {
  return `ps -o pid,etime -p ${pid} 2>/dev/null || ps -o pid,etime`;
}

/** Seconds the process has been running, from `[[dd-]hh:]mm:ss`; undefined when it is not listed. */
export function parseElapsed(output: string, pid: number): number | undefined {
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s*$/.exec(line);
    if (!match || Number(match[1]) !== pid) continue;
    const [days, hours, minutes, seconds] = match.slice(2).map((part) => Number(part ?? 0));
    return ((days! * 24 + hours!) * 60 + minutes!) * 60 + seconds!;
  }
  return undefined;
}
