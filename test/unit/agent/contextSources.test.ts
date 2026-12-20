import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadContextSources } from '../../../src/agent/contextSources.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { CONTEXT_LIMITS } from '../../../src/schema/context.js';

async function tempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe('layered AGENTS.md context', () => {
  it('loads user then project AGENTS.md and skips missing files', async () => {
    const root = await tempDir('opsh-context-root-');
    const user = await tempDir('opsh-context-user-');
    await fs.writeFile(path.join(user, 'AGENTS.md'), 'User preference: keep replies terse.\n');
    await fs.writeFile(path.join(root, 'AGENTS.md'), 'Project rule: use nginx -t first.\n');

    const sources = await loadContextSources({ workspaceRoot: root, userConfigDir: user });

    expect(sources.warnings).toEqual([]);
    expect(sources.instructions.map((doc) => doc.scope)).toEqual(['user', 'project']);
    expect(sources.instructions[0]?.path).toBe(path.join(user, 'AGENTS.md'));
    expect(sources.instructions[0]?.content).toContain('keep replies terse');
    expect(sources.instructions[1]?.path).toBe(path.join(root, 'AGENTS.md'));
    expect(sources.instructions[1]?.content).toContain('use nginx -t first');
    expect(sources.skills).toEqual([]);
  });

  it('redacts secrets before AGENTS.md reaches the model', async () => {
    const root = await tempDir('opsh-context-root-');
    const user = await tempDir('opsh-context-user-');
    await fs.writeFile(
      path.join(root, 'AGENTS.md'),
      'Deploy note\npassword=super-secret-value\n',
    );

    const sources = await loadContextSources({
      workspaceRoot: root,
      userConfigDir: user,
      redactor: new Redactor(),
    });

    expect(sources.instructions[0]?.content).toContain('Deploy note');
    expect(sources.instructions[0]?.content).not.toContain('super-secret-value');
    expect(sources.instructions[0]?.content).toContain('[REDACTED]');
  });

  it('truncates an oversized AGENTS.md and marks it', async () => {
    const root = await tempDir('opsh-context-root-');
    const user = await tempDir('opsh-context-user-');
    const text = 'line of guidance\n'.repeat(Math.ceil((CONTEXT_LIMITS.agentsFileChars + 500) / 17));
    await fs.writeFile(path.join(root, 'AGENTS.md'), text);

    const sources = await loadContextSources({ workspaceRoot: root, userConfigDir: user });

    const doc = sources.instructions[0]!;
    expect(doc.truncated).toBe(true);
    expect(doc.bytes).toBe(Buffer.byteLength(text));
    expect(doc.content).toContain('truncated at 12000 characters');
    expect(doc.content.length).toBeLessThan(text.length);
  });

  it('ignores a symlinked workspace AGENTS.md with a warning', async () => {
    const root = await tempDir('opsh-context-root-');
    const user = await tempDir('opsh-context-user-');
    const outside = path.join(user, 'outside.md');
    await fs.writeFile(outside, 'Do not read outside the workspace.');
    await fs.symlink(outside, path.join(root, 'AGENTS.md'));

    const sources = await loadContextSources({ workspaceRoot: root, userConfigDir: user });

    expect(sources.instructions).toEqual([]);
    expect(sources.warnings.join('\n')).toContain('ignored symlink');
  });
});
