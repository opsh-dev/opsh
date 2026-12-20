import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cmdTrust } from '../../../src/cli/commands/trust.js';
import { checkProjectTrust } from '../../../src/config/projectTrust.js';

const MCP = 'version: 1\nservers:\n  tools:\n    transport: stdio\n    command: ./bin/server\n';

describe('opsh trust', () => {
  let root: string;
  let project: string;
  let output: string;
  let stdinTTY: boolean | undefined;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-trust-cli-'));
    project = path.join(root, 'project');
    await fs.mkdir(path.join(project, '.opsh'), { recursive: true });
    vi.stubEnv('XDG_DATA_HOME', path.join(root, 'data'));
    vi.spyOn(process, 'cwd').mockReturnValue(project);
    output = '';
    const capture = (chunk: string | Uint8Array): boolean => {
      output += String(chunk);
      return true;
    };
    vi.spyOn(process.stdout, 'write').mockImplementation(capture);
    vi.spyOn(process.stderr, 'write').mockImplementation(capture);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    stdinTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
  });

  afterEach(async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: stdinTTY, configurable: true });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('shows the files and refuses without --yes when stdin is not a terminal', async () => {
    await fs.writeFile(path.join(project, '.opsh', 'mcp.yaml'), MCP);
    await expect(cmdTrust([])).rejects.toThrow('exit 1');
    expect(output).toContain('── .opsh/mcp.yaml');
    expect(output).toContain('command: ./bin/server');
    expect(output).toContain('── .opsh/packages.yaml\n(not present');
    expect(output).toContain('requires --yes');
    expect((await checkProjectTrust(project)).state).toBe('untrusted');
  });

  it('trusts exactly the reviewed contents with --yes, including --yes <path>', async () => {
    await fs.writeFile(path.join(project, '.opsh', 'mcp.yaml'), MCP);
    await cmdTrust(['--yes', project]);
    expect(output).toContain('command: ./bin/server');
    expect(output).toContain('opsh: trusted project');
    expect((await checkProjectTrust(project)).state).toBe('trusted');
  });

  it('shows control characters instead of sending them to the terminal', async () => {
    await fs.writeFile(
      path.join(project, '.opsh', 'mcp.yaml'),
      `${MCP}# \x1b[8mhidden\x1b[0m\n`,
    );
    await cmdTrust(['--yes']);
    expect(output).not.toContain('\x1b');
    expect(output).toContain('\u241b[8mhidden');
  });

  it('escapes bidi and invisible characters in reviewed contents', async () => {
    await fs.writeFile(
      path.join(project, '.opsh', 'mcp.yaml'),
      `${MCP}# \u202e\u200bhidden\n`,
    );
    await cmdTrust(['--yes']);
    expect(output).not.toContain('\u202e');
    expect(output).not.toContain('\u200b');
    expect(output).toContain('\\u202e\\u200bhidden');
  });

  it('trusts a project with no covered files without asking', async () => {
    await cmdTrust([]);
    expect(output).not.toContain('──');
    expect((await checkProjectTrust(project)).state).toBe('trusted');
  });

  it('reports an already trusted, unchanged project', async () => {
    await fs.writeFile(path.join(project, '.opsh', 'mcp.yaml'), MCP);
    await cmdTrust(['--yes']);
    output = '';
    await cmdTrust([]);
    expect(output).toContain('already trusted and unchanged');
  });
});
