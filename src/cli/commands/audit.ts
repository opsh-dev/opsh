import process from 'node:process';
import { ensureInitialConfigFiles } from '../../config/loader.js';
import { auditPath } from '../../util/paths.js';
import { terminalVisible } from '../../util/terminalText.js';
import { tailAuditFile, verifyAuditFile } from '../../safety/audit.js';
import { fail } from '../../startup.js';

export async function cmdAudit(args: string[]): Promise<void> {
  await ensureInitialConfigFiles();
  if (args[0] === 'verify') {
    const json = args.includes('--json');
    const result = await verifyAuditFile(auditPath());
    if (json) {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } else if (result.ok) {
      const legacy = result.legacy > 0 ? `, ${result.legacy} legacy record(s)` : '';
      process.stdout.write(
        `opsh: audit log verified (${result.entries} signed record(s)${legacy}).\n`,
      );
    } else {
      process.stdout.write(
        `opsh: audit verification failed:\n${result.errors.map((error) => `  ${error}`).join('\n')}\n`,
      );
    }
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (args[0] !== 'tail') fail('opsh: usage: opsh audit tail [--follow] [--json] | opsh audit verify [--json]');
  const follow = args.includes('--follow');
  const json = args.includes('--json');
  let count = 0;
  for await (const line of tailAuditFile(auditPath(), follow)) {
    count++;
    if (json) {
      process.stdout.write(`${line}\n`);
    } else {
      try {
        const entry = JSON.parse(line) as Record<string, unknown>;
        process.stdout.write(
          terminalVisible(
            `${String(entry.ts)}  ${String(entry.host).padEnd(16)} ${String(entry.risk).padEnd(12)} exit=${String(entry.exitCode)} ${String(
              entry.durationMs,
            )}ms  task=${String(entry.taskId)}\n    $ ${String(entry.command)}`,
          ) + '\n',
        );
      } catch {
        process.stdout.write(`${terminalVisible(line)}\n`);
      }
    }
  }
  if (!follow && count === 0) process.stdout.write(`opsh: no audit entries yet (${auditPath()}).\n`);
}
