import process from 'node:process';
import { fail } from '../../startup.js';
import { uninstall } from '../uninstall.js';

const HELP = `Usage: opsh uninstall [options]

  --purge    also delete configuration, sessions, tasks, audit logs, and cache
  --yes, -y  skip the confirmation prompt for --purge
  --dry-run  show what would be removed
  -h, --help
`;

export async function cmdUninstall(args: string[]): Promise<void> {
  let purge = false;
  let yes = false;
  let dryRun = false;

  for (const arg of args) {
    switch (arg) {
      case '--purge':
        purge = true;
        break;
      case '--yes':
      case '-y':
        yes = true;
        break;
      case '--dry-run':
        dryRun = true;
        break;
      case '--help':
      case '-h':
        process.stdout.write(HELP);
        return;
      default:
        fail(`opsh: unknown uninstall option "${arg}". See "opsh --help".`);
    }
  }

  await uninstall({ purge, yes, dryRun });
}
