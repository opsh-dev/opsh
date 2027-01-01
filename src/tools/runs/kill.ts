import type { ExecOptions, ExecResult, RunRecord, SudoPrompt } from '../../core/types.js';
import { elapsedCommand, killScript, parseElapsed } from '../../ssh/remoteKill.js';

const KILL_TIMEOUT_MS = 10_000;
/** A process may start a little after its record, while sudo checks the password. */
const START_DELAY_SECONDS = 60;
const CLOCK_SLACK_SECONDS = 5;

export type KillOutcome =
  | { status: 'killed' | 'survived'; result: ExecResult }
  /** Nothing was signalled. */
  | { status: 'gone' }
  | { status: 'reused' };

/**
 * Kill the process group of a recorded run. A sudo run needs root, and root may
 * signal anything, so first make sure the pid still belongs to that run and was
 * not reused by a newer or older process.
 */
export async function killRecordedRun(
  exec: (command: string, options: ExecOptions) => Promise<ExecResult>,
  record: RunRecord & { pid: number },
  sudo: SudoPrompt,
  now = Date.now(),
): Promise<KillOutcome> {
  if (record.sudo) {
    const listed = await exec(elapsedCommand(record.pid), { timeoutMs: KILL_TIMEOUT_MS });
    // Without a working `ps` the list is empty, which must not read as "gone".
    if (listed.exitCode !== 0) {
      throw new Error(`opsh: could not list processes on ${record.host}; the command may still be running (is ps installed?)`);
    }
    const elapsed = parseElapsed(listed.stdout, record.pid);
    if (elapsed === undefined) return { status: 'gone' };
    const expected = (now - Date.parse(record.startedAt)) / 1000;
    if (!(elapsed <= expected + CLOCK_SLACK_SECONDS && elapsed >= expected - START_DELAY_SECONDS)) {
      return { status: 'reused' };
    }
  }
  const result = await exec(killScript(record.pid, record.platform), {
    timeoutMs: KILL_TIMEOUT_MS,
    ...(record.sudo ? { sudo: await sudo.access(record.host) } : {}),
  });
  return { status: result.exitCode === 0 ? 'killed' : 'survived', result };
}
