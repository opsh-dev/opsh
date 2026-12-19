import process from 'node:process';
import { runsDir } from '../../util/paths.js';
import { terminalVisible } from '../../util/terminalText.js';
import { fail } from '../../startup.js';
import { parseArgs } from '../args.js';
import { loadCliHostContext, nonInteractivePrompts } from '../services.js';

export async function cmdRuns(args: string[]): Promise<void> {
  const { RunJournal } = await import('../../tools/runs/journal.js');
  const journal = new RunJournal();
  await journal.reconcile();
  await journal.prune();
  const sub = args[0] ?? 'list';
  if (sub === 'list') {
    const records = await journal.list();
    if (records.length === 0) {
      process.stdout.write(`opsh: no recorded runs (${runsDir()}).\n`);
      return;
    }
    for (const record of records) {
      const when = record.startedAt.slice(0, 19).replace('T', ' ');
      const pid = record.pid === undefined ? '-' : String(record.pid);
      process.stdout.write(
        `${record.id.padEnd(28)} ${when}  ${record.status.padEnd(11)} ${terminalVisible(record.host).padEnd(16)} pid=${pid.padEnd(7)} ${terminalVisible(record.command)}\n`,
      );
    }
    process.stdout.write(`opsh: ${records.length} run${records.length === 1 ? '' : 's'} in ${runsDir()}\n`);
    return;
  }
  if (sub === 'show') {
    const id = args[1];
    if (!id) fail('opsh: usage: opsh runs show <id>');
    const record = (await journal.list()).find((entry) => entry.id === id);
    if (!record) fail(`opsh: run "${id}" was not found.`);
    process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
    return;
  }
  if (sub === 'kill') {
    const id = args[1];
    if (!id) fail('opsh: usage: opsh runs kill <id> --yes');
    const { flags } = parseArgs(args.slice(2));
    const record = (await journal.list()).find((entry) => entry.id === id);
    if (!record) fail(`opsh: run "${id}" was not found.`);
    if (
      record.status === 'exited' ||
      record.status === 'failed' ||
      record.status === 'timeout' ||
      record.status === 'killed'
    ) {
      process.stdout.write(`opsh: run ${id} already ended with status ${record.status}.\n`);
      return;
    }
    if (record.pid === undefined) fail(`opsh: run ${id} has no recorded pid; it cannot be killed safely.`);
    if (!flags.has('yes')) {
      process.stdout.write(
        `opsh: would kill run ${id} on ${record.host} (pid ${record.pid}).\n  $ ${record.command}\n  re-run with --yes to confirm.\n`,
      );
      return;
    }
    const { config, hostConfigs } = await loadCliHostContext();
    if (!hostConfigs.some((entry) => entry.name === record.host)) {
      fail(`opsh: host "${record.host}" is not configured; cannot reach the run.`);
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
    const pid = record.pid;
    const killCommand = `kill -TERM -- -${pid} 2>/dev/null || kill -TERM ${pid} 2>/dev/null; sleep 0.3; kill -KILL -- -${pid} 2>/dev/null || kill -KILL ${pid} 2>/dev/null`;
    const result = await (async () => {
      try {
        await manager.connect(record.host);
        return await manager.exec(record.host, killCommand, { timeoutMs: 10_000 });
      } finally {
        await manager.disconnect(record.host);
      }
    })();
    const endedAt = new Date().toISOString();
    await journal.record({
      ...record,
      status: 'killed',
      stopReason: 'killed',
      remoteKilled: true,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      endedAt,
    });
    const redactor = new Redactor(config.app.redactionPatterns);
    await new AuditLog(config.audit, redactor).append({
      ts: endedAt,
      taskId: `run:${record.id}`,
      host: record.host,
      command: `kill run ${record.id}`,
      risk: 'modifying',
      approvalSource: 'user',
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      timedOut: result.timedOut,
      userPrompt: `opsh runs kill ${record.id}`,
      cwd: process.cwd(),
    });
    process.stdout.write(`opsh: killed run ${id} on ${record.host}.\n`);
    return;
  }
  fail('opsh: usage: opsh runs [list|show <id>|kill <id> --yes]');
}
