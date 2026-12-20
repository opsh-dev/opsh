import process from 'node:process';
import { createInterface } from 'node:readline/promises';
import {
  checkProjectTrust,
  reviewFingerprints,
  reviewProjectTrust,
  trustProject,
  untrustProject,
  type ProjectTrustReview,
} from '../../config/projectTrust.js';
import { fail } from '../../startup.js';
import { terminalVisible } from '../../util/terminalText.js';
import { parseArgs } from '../args.js';

const TRUST_USAGE = 'opsh: usage: opsh trust [path] [--yes]';

/** Exact contents of every covered file, with control characters made visible. */
export function formatTrustReview(review: ProjectTrustReview): string {
  const lines = [`opsh: project ${terminalVisible(review.project)}`];
  if (review.state === 'changed') {
    lines.push('opsh: project configuration changed since it was last trusted.');
  }
  lines.push(
    'opsh: trusting lets these files start local MCP server processes, connect to MCP endpoints, and install and load packages.',
  );
  for (const file of review.files) {
    lines.push('', `── ${terminalVisible(file.relative)}`);
    if (file.content === undefined) {
      lines.push('(not present; creating it later invalidates trust)');
      continue;
    }
    const body = terminalVisible(file.content).replace(/\n$/, '');
    lines.push(body.length > 0 ? body : '(empty)');
  }
  return `${lines.join('\n')}\n`;
}

async function confirm(question: string): Promise<boolean> {
  const input = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await input.question(question);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    input.close();
  }
}

export async function cmdTrust(args: string[]): Promise<void> {
  const { flags, positional } = parseArgs(args);
  for (const key of flags.keys()) {
    if (key !== 'yes') fail(TRUST_USAGE);
  }
  // `--yes <path>`: the parser reads the path as the flag's value.
  const yes = flags.get('yes');
  if (typeof yes === 'string') positional.push(yes);
  if (positional.length > 1) fail(TRUST_USAGE);
  const target = positional[0] ?? process.cwd();
  const review = await reviewProjectTrust(target);
  if (review.state === 'trusted') {
    process.stdout.write(`opsh: project ${review.project} is already trusted and unchanged\n`);
    return;
  }
  const hasFiles = review.files.some((file) => file.content !== undefined);
  if (hasFiles) {
    process.stdout.write(formatTrustReview(review));
    if (!flags.has('yes')) {
      if (!process.stdin.isTTY) {
        fail('opsh: trust requires --yes when stdin is not a terminal; review the files above first.');
      }
      if (!(await confirm('Trust this project configuration? [y/N] '))) {
        process.stdout.write('opsh: not trusted\n');
        return;
      }
    }
  }
  const entry = await trustProject(review.project, reviewFingerprints(review));
  process.stdout.write(
    `opsh: trusted project ${review.project} (${Object.keys(entry.files).length} config file(s))\n`,
  );
}

export async function cmdUntrust(args: string[]): Promise<void> {
  if (args.length > 1) fail('opsh: usage: opsh untrust [path]');
  const target = args[0] ?? process.cwd();
  const removed = await untrustProject(target);
  const project = await checkProjectTrust(target);
  if (!removed) {
    process.stdout.write(`opsh: project ${project.project} was not trusted\n`);
    return;
  }
  process.stdout.write(`opsh: removed trust for ${project.project}\n`);
}
