// Child process for the cross-process audit test: append `count` records to `file`.
import { AuditLog } from '../../src/safety/audit.js';
import { Redactor } from '../../src/safety/redaction.js';

const [file, name, count] = process.argv.slice(2);
const log = new AuditLog({ enabled: true, path: file! }, new Redactor());
for (let index = 0; index < Number(count); index++) {
  await log.append({
    ts: new Date().toISOString(),
    taskId: name!,
    host: 'web-01',
    command: `${name} ${index}`,
    risk: 'read-only',
    approvalSource: 'auto',
    exitCode: 0,
    durationMs: 1,
    timedOut: false,
    userPrompt: 'race',
    cwd: '/tmp',
  });
}
