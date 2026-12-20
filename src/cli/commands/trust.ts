import process from 'node:process';
import { checkProjectTrust, trustProject, untrustProject } from '../../config/projectTrust.js';
import { fail } from '../../startup.js';

export async function cmdTrust(args: string[]): Promise<void> {
  if (args.length > 1) fail('opsh: usage: opsh trust [path]');
  const target = args[0] ?? process.cwd();
  const entry = await trustProject(target);
  const project = await checkProjectTrust(target);
  process.stdout.write(
    `opsh: trusted project ${project.project} (${Object.keys(entry.files).length} config file(s))\n`,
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
