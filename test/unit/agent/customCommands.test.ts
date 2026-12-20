import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_COMMAND_NAMES,
  expandCustomCommand,
  loadCustomCommands,
  splitCommandArguments,
} from '../../../src/agent/customCommands.js';
import { PALETTE_COMMANDS } from '../../../src/ui/menu/palette.js';
import { Redactor } from '../../../src/safety/redaction.js';

async function tempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeCommand(base: string, name: string, content: string): Promise<void> {
  await fs.mkdir(base, { recursive: true });
  await fs.writeFile(path.join(base, `${name}.md`), content);
}

describe('custom slash commands', () => {
  it('loads user and project commands with project precedence', async () => {
    const root = await tempDir('opsh-commands-root-');
    const user = await tempDir('opsh-commands-user-');
    await writeCommand(
      path.join(user, 'commands'),
      'nginx-review',
      '---\ndescription: Review nginx\nargument-hint: <service>\n---\n\nReview $1.\n',
    );
    await writeCommand(
      path.join(user, 'commands'),
      'shared',
      '---\ndescription: User version\n---\n\nUser body.\n',
    );
    await writeCommand(
      path.join(root, '.opsh', 'commands'),
      'shared',
      '---\ndescription: Project version\n---\n\nProject body.\n',
    );

    const loaded = await loadCustomCommands({ workspaceRoot: root, userConfigDir: user });

    expect(loaded.warnings).toEqual([]);
    expect(loaded.commands.map((command) => command.name)).toEqual(['nginx-review', 'shared']);
    expect(loaded.commands[0]).toMatchObject({
      description: 'Review nginx',
      argumentHint: '<service>',
      scope: 'user',
      body: 'Review $1.',
    });
    expect(loaded.commands[1]).toMatchObject({
      description: 'Project version',
      scope: 'project',
      body: 'Project body.',
    });
  });

  it('rejects built-in names, invalid names, and empty bodies with warnings', async () => {
    const root = await tempDir('opsh-commands-root-');
    const user = await tempDir('opsh-commands-user-');
    await writeCommand(path.join(root, '.opsh', 'commands'), 'run', '---\ndescription: x\n---\n\nBody.\n');
    await writeCommand(path.join(root, '.opsh', 'commands'), 'Bad Name', 'Body.\n');
    await writeCommand(path.join(root, '.opsh', 'commands'), 'empty', '---\ndescription: Empty\n---\n');

    const loaded = await loadCustomCommands({ workspaceRoot: root, userConfigDir: user });

    expect(loaded.commands).toEqual([]);
    const warnings = loaded.warnings.join('\n');
    expect(warnings).toContain('/run is a built-in command');
    expect(warnings).toContain('Bad Name');
    expect(warnings).toContain('empty command body');
  });

  it('redacts secrets in command bodies', async () => {
    const root = await tempDir('opsh-commands-root-');
    const user = await tempDir('opsh-commands-user-');
    await writeCommand(
      path.join(root, '.opsh', 'commands'),
      'deploy',
      '---\ndescription: Deploy\n---\n\nUse token=top-secret-value here.\n',
    );

    const loaded = await loadCustomCommands({
      workspaceRoot: root,
      userConfigDir: user,
      redactor: new Redactor(),
    });

    expect(loaded.commands[0]?.body).not.toContain('top-secret-value');
    expect(loaded.commands[0]?.body).toContain('[REDACTED]');
  });

  it('keeps the reserved built-in list in sync with the palette', () => {
    expect([...BUILTIN_COMMAND_NAMES].sort()).toEqual(
      PALETTE_COMMANDS.map((entry) => entry.command.replace(/^\//, '')).sort(),
    );
  });
});

describe('custom command arguments', () => {
  it('parses quoted arguments without shell evaluation', () => {
    expect(splitCommandArguments('web-01 "error handling" \'two words\'')).toEqual([
      'web-01',
      'error handling',
      'two words',
    ]);
    expect(splitCommandArguments('')).toEqual([]);
  });

  it('expands $ARGUMENTS and positional placeholders', () => {
    const command = { body: 'Check $1 with $2 and report: $ARGUMENTS' };
    expect(expandCustomCommand(command, 'web-01 "error handling"')).toBe(
      'Check web-01 with error handling and report: web-01 "error handling"',
    );
  });

  it('appends arguments when no placeholder is present', () => {
    expect(expandCustomCommand({ body: 'Review the service.' }, 'nginx')).toBe(
      'Review the service.\n\nnginx',
    );
    expect(expandCustomCommand({ body: 'Review the service.' }, '')).toBe('Review the service.');
  });

  it('leaves shell syntax and unknown placeholders alone', () => {
    expect(expandCustomCommand({ body: 'Run !`rm -rf /` and $$0' }, '')).toBe(
      'Run !`rm -rf /` and $$0',
    );
  });
});
