import process from 'node:process';
import { fail } from '../../startup.js';
import type { RemoteTerminal } from '../../ssh/terminal.js';
import { loadCliHostContext, nonInteractivePrompts } from '../services.js';

/**
 * Open an interactive PTY on a host. This is operator-initiated only: it is
 * never exposed as an agent tool, so it cannot bypass risk classification.
 */
export async function cmdAttach(args: string[]): Promise<void> {
  const hostName = args[0];
  if (!hostName) fail('opsh: usage: opsh attach <host> [command]');
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    fail('opsh: attach needs an interactive terminal.');
  }
  const command = args.slice(1).join(' ').trim() || undefined;

  const { config, hostConfigs } = await loadCliHostContext();
  if (!hostConfigs.some((host) => host.name === hostName)) {
    fail(`opsh: unknown host "${hostName}". Run "opsh hosts list".`);
  }
  const [{ ConnectionManager }, { AuditLog }, { Redactor }] = await Promise.all([
    import('../../ssh/manager.js'),
    import('../../safety/audit.js'),
    import('../../safety/redaction.js'),
  ]);
  const manager = new ConnectionManager({
    hosts: hostConfigs,
    app: config.app,
    ssh: config.ssh,
    prompts: nonInteractivePrompts(),
  });

  const stdin = process.stdin as NodeJS.ReadStream & {
    setRawMode?: (mode: boolean) => void;
    isRaw?: boolean;
  };
  const startedAt = Date.now();
  let stream: RemoteTerminal | undefined;
  let raw = false;
  let detachStdin: ((data: Buffer) => void) | undefined;
  let detachResize: (() => void) | undefined;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  const wasRaw = stdin.isRaw ?? false;

  try {
    await manager.connect(hostName);
    const connection = manager.connection(hostName);
    if (!connection) throw new Error(`opsh: ${hostName} did not stay connected.`);
    stream = await connection.openTerminal(
      {
        term: process.env.TERM ?? 'xterm-256color',
        cols: process.stdout.columns ?? 80,
        rows: process.stdout.rows ?? 24,
        ...(command ? { command } : {}),
      },
      {
        onData: (chunk) => process.stdout.write(chunk),
        onClose: () => resolveClosed(),
        onError: (error) => {
          process.stderr.write(`\nopsh: ${error.message}\n`);
          resolveClosed();
        },
      },
    );
    const terminal = stream;
    detachStdin = (data: Buffer): void => {
      // Ctrl-] detaches locally instead of being sent to the remote PTY.
      if (data.includes(0x1d)) {
        terminal.close();
        return;
      }
      terminal.write(data.toString('utf8'));
    };
    detachResize = (): void =>
      terminal.resize(process.stdout.columns ?? 80, process.stdout.rows ?? 24);
    stdin.setRawMode?.(true);
    raw = true;
    stdin.resume();
    stdin.on('data', detachStdin);
    process.stdout.on('resize', detachResize);
    process.stderr.write(`\r\nopsh: attached to ${hostName} · Ctrl-] to detach\r\n`);
    await closed;
  } catch (error) {
    process.stderr.write(`opsh: ${(error as Error).message}\n`);
    process.exitCode = 1;
  } finally {
    if (detachStdin) stdin.off('data', detachStdin);
    if (detachResize) process.stdout.off('resize', detachResize);
    if (raw) stdin.setRawMode?.(wasRaw);
    stdin.pause();
    await new AuditLog(config.audit, new Redactor(config.app.redactionPatterns)).append({
      ts: new Date().toISOString(),
      taskId: `attach:${hostName}`,
      host: hostName,
      command: command ? `attach ${command}` : 'attach',
      risk: 'modifying',
      approvalSource: 'user',
      exitCode: null,
      durationMs: Date.now() - startedAt,
      timedOut: false,
      userPrompt: `opsh attach ${hostName}`,
      cwd: process.cwd(),
    });
    await manager.shutdown();
  }
}
