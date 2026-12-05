import process from 'node:process';
import { SessionStore } from '../../agent/session.js';
import { sessionsDir } from '../../util/paths.js';
import { fail } from '../../startup.js';

export async function cmdSessions(args: string[]): Promise<void> {
  const store = new SessionStore();
  const sub = args[0] ?? 'list';
  if (sub === 'list') {
    const sessions = await store.list();
    if (sessions.length === 0) {
      process.stdout.write(`opsh: no saved sessions (${sessionsDir()}).\n`);
      return;
    }
    for (const [index, session] of sessions.entries()) {
      const when = session.updatedAt.slice(0, 16).replace('T', ' ');
      const turns = `${session.turns} turn${session.turns === 1 ? '' : 's'}`.padEnd(9);
      process.stdout.write(
        `${index === 0 ? '*' : ' '} ${session.id.padEnd(26)} ${when}  ${turns} ${session.title}\n`,
      );
    }
    process.stdout.write(`opsh: ${sessions.length} session${sessions.length === 1 ? '' : 's'} in ${sessionsDir()}\n`);
    return;
  }
  if (sub === 'export') {
    const id = args[1];
    if (!id) fail('opsh: usage: opsh sessions export <id>');
    const session = await store.load(id);
    if (!session) fail(`opsh: session "${id}" was not found.`);
    process.stdout.write(`${JSON.stringify(session, null, 2)}\n`);
    return;
  }
  if (sub === 'remove' || sub === 'rm') {
    const id = args[1];
    if (!id) fail('opsh: usage: opsh sessions remove <id>');
    if (!(await store.remove(id))) fail(`opsh: session "${id}" was not found.`);
    process.stdout.write(`opsh: removed session ${id}\n`);
    return;
  }
  fail('opsh: usage: opsh sessions [list|export <id>|remove <id>]');
}
