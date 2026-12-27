import { spawn } from 'node:child_process';
import process from 'node:process';
import { activeRuns } from '../client/lifecycle.js';
import type { DaemonInfo } from '../protocol/types.js';
import { findOutdatedDaemon } from '../update/daemon.js';
import { readTerminalLine } from './terminalPrompts.js';

const RESTART = ['daemon', 'restart', '--wait'];

function describe(daemon: DaemonInfo): string {
  const runs = activeRuns(daemon).length;
  const facts = [
    ...(runs > 0 ? [`${runs} active run${runs === 1 ? '' : 's'}`] : []),
    ...(daemon.clients > 0 ? [`${daemon.clients} connected client${daemon.clients === 1 ? '' : 's'}`] : []),
  ];
  return `The background daemon (pid ${daemon.pid}) still runs opsh ${daemon.version}${facts.length > 0 ? `, with ${facts.join(' and ')}` : ''}.`;
}

/**
 * After an upgrade, offer to replace a daemon that still runs the old release.
 *
 * The restart runs in the newly installed opsh (`self`), not in this process:
 * this one still speaks the old protocol and could not verify the new daemon.
 * It waits for active runs, so accepting never cancels work, and nothing is
 * restarted without a terminal to ask at.
 */
export async function offerDaemonRestart(
  installed: string,
  self: { command: string; args: string[] },
): Promise<void> {
  const daemon = await findOutdatedDaemon(installed);
  if (!daemon) return;
  process.stdout.write(`${describe(daemon)}\n`);
  const later = `Run "opsh ${RESTART.join(' ')}" to update it.\n`;
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    process.stdout.write(later);
    return;
  }
  process.stdout.write(
    [
      ...(activeRuns(daemon).length > 0 ? ['Active runs finish first; none is cancelled.'] : []),
      ...(daemon.clients > 0 ? ['Connected clients lose their connection to it.'] : []),
      'The new daemon uses the environment of this terminal (API keys, SSH agent).',
      '',
    ].join('\n'),
  );
  const answer = await readTerminalLine('Restart it now? [y/N] ', new AbortController().signal);
  if (!/^(y|yes)$/i.test(answer?.trim() ?? '')) {
    process.stdout.write(later);
    return;
  }
  process.exitCode = await runRestart(self);
}

function runRestart(self: { command: string; args: string[] }): Promise<number> {
  return new Promise((resolve) => {
    // Ctrl+C reaches both processes; the child reports it and decides the exit code.
    const ignore = (): void => {};
    process.on('SIGINT', ignore);
    const finish = (code: number): void => {
      process.removeListener('SIGINT', ignore);
      resolve(code);
    };
    const child = spawn(self.command, [...self.args, ...RESTART], { stdio: 'inherit', windowsHide: true });
    child.once('error', (error) => {
      process.stderr.write(`opsh: could not restart the daemon: ${error.message}\n`);
      finish(1);
    });
    child.once('exit', (code) => finish(code ?? 1));
  });
}
