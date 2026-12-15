import process from 'node:process';
import { OPSH_VERSION } from '../../config/defaults.js';
import { fail } from '../../startup.js';
import { createUpgradeProgress } from '../progress.js';
import { upgrade } from '../../update/upgrade.js';

const HELP = `Usage: opsh upgrade [options]

  --check   report whether a newer release exists and exit 1 when outdated
  --force   reinstall the latest release even when already up to date
  -h, --help
`;

export async function cmdUpgrade(args: string[]): Promise<void> {
  let check = false;
  let force = false;

  for (const arg of args) {
    switch (arg) {
      case '--check':
        check = true;
        break;
      case '--force':
        force = true;
        break;
      case '--help':
      case '-h':
        process.stdout.write(HELP);
        return;
      default:
        fail(`opsh: unknown upgrade option "${arg}". See "opsh --help".`);
    }
  }

  const reporter = check ? undefined : createUpgradeProgress();
  const log = (line: string): void => {
    reporter?.clear();
    process.stdout.write(`${line}\n`);
  };
  try {
    const result = await upgrade({
      currentVersion: OPSH_VERSION,
      check,
      force,
      log,
      ...(reporter ? { onProgress: reporter.update } : {}),
    });
    if (check && result.outdated) process.exitCode = 1;
  } finally {
    reporter?.finish();
  }
}
