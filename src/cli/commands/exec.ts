import process from 'node:process';
import { isApprovalMode } from '../../safety/modes.js';
import { fail } from '../../startup.js';
import { splitArgs } from '../args.js';

/**
 * Run one agent task without a TUI, in the shared daemon or a private server.
 * Read-only commands run under the normal policy; modifying, destructive,
 * write, and plan approvals are denied unless the matching flag is passed.
 * Sudo and encrypted keys fail rather than prompt.
 */
export async function cmdExec(args: string[]): Promise<void> {
  const { flags, positional } = splitArgs(args);
  const prompt = positional.join(' ').trim();
  if (!prompt) fail('opsh: usage: opsh exec --target <expr> [options] "<prompt>"');
  const targetFlag = flags.get('target');
  if (typeof targetFlag !== 'string') {
    fail('opsh: exec requires --target <expr>, for example --target web or --target "prod and not db".');
  }
  const modeFlag = flags.get('mode');
  if (modeFlag !== undefined && (typeof modeFlag !== 'string' || !isApprovalMode(modeFlag))) {
    fail('opsh: --mode must be plan or build.');
  }
  const sessionFlag = flags.get('session');
  if (sessionFlag !== undefined && typeof sessionFlag !== 'string') {
    fail('opsh: --session requires a session id. Run "opsh sessions list".');
  }

  if (flags.has('detach') && flags.has('no-daemon')) fail('opsh: --detach needs the daemon; drop --no-daemon.');
  const modelFlag = flags.get('model');
  if (modelFlag !== undefined && typeof modelFlag !== 'string') fail('opsh: --model requires a model id.');

  const [{ runExec }, { connectTaskServer }, { loadConfig }] = await Promise.all([
    import('./execRun.js'),
    import('../taskServer.js'),
    import('../../config/loader.js'),
  ]);
  await runExec(
    {
      task: { kind: 'prompt', prompt },
      target: targetFlag,
      ...(typeof modeFlag === 'string' ? { mode: modeFlag } : {}),
      ...(typeof modelFlag === 'string' ? { modelId: modelFlag } : {}),
      ...(typeof sessionFlag === 'string' ? { sessionId: sessionFlag } : {}),
      approvals: {
        kind: 'headless',
        allowModifying: flags.has('allow-modifying'),
        allowDestructive: flags.has('allow-destructive'),
        allowPlan: flags.has('allow-plan'),
        allowSensitiveRead: flags.has('allow-sensitive-read'),
      },
      json: flags.has('json'),
      detach: flags.has('detach'),
    },
    async () =>
      connectTaskServer('exec', {
        use: flags.has('no-daemon') ? 'never' : (await loadConfig()).config.daemon.use,
        start: flags.has('daemon') || flags.has('detach'),
        warn: (message) => process.stderr.write(`${message}\n`),
      }),
  );
}
