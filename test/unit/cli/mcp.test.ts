import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { cmdMcp } from '../../../src/cli/commands/mcp.js';
import { mcpPath, projectMcpPath } from '../../../src/util/paths.js';

const fixture = fileURLToPath(new URL('../../fixtures/fake-mcp-server.mjs', import.meta.url));

describe('MCP CLI', () => {
  let root: string;
  let project: string;
  let output: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-mcp-cli-'));
    project = path.join(root, 'project');
    await fs.mkdir(project, { recursive: true });
    vi.stubEnv('XDG_CONFIG_HOME', path.join(root, 'config'));
    vi.stubEnv('XDG_DATA_HOME', path.join(root, 'data'));
    vi.spyOn(process, 'cwd').mockReturnValue(project);
    output = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      output += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      output += String(chunk);
      return true;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
    await fs.rm(root, { recursive: true, force: true });
  });

  async function storedServers(file = mcpPath()): Promise<Record<string, unknown>> {
    const document = parse(await fs.readFile(file, 'utf8')) as {
      version?: number;
      servers?: Record<string, unknown>;
    };
    expect(document.version).toBe(1);
    return document.servers ?? {};
  }

  it('adds, lists, tests, inspects, and removes a stdio server', async () => {
    await cmdMcp(['add', 'docs', '--', process.execPath, fixture, '--mode', 'test']);
    const servers = await storedServers();
    expect(servers.docs).toMatchObject({
      transport: 'stdio',
      command: process.execPath,
      args: [fixture, '--mode', 'test'],
    });

    output = '';
    await cmdMcp(['list', '--json']);
    const listed = JSON.parse(output) as { servers: Array<Record<string, unknown>> };
    expect(listed.servers[0]).toMatchObject({
      name: 'docs',
      source: 'user',
      transport: 'stdio',
      state: 'connected',
      toolCount: 4,
    });

    output = '';
    await cmdMcp(['tools', 'docs']);
    expect(output).toContain('echo');
    expect(output).toContain('asks');

    output = '';
    await cmdMcp(['test', 'docs']);
    expect(output).toContain('MCP server "docs" connected (4 tools)');

    output = '';
    await cmdMcp(['remove', 'docs']);
    expect(output).toContain('removed MCP server "docs"');
    expect(await storedServers()).toEqual({});
  });

  it('stores templates and read-only allowlists without printing secrets', async () => {
    await cmdMcp([
      'add',
      'monitoring',
      '--url',
      'https://mcp.example.test/mcp',
      '--header',
      'Authorization=Bearer ${MONITORING_TOKEN}',
      '--read-only-tool',
      'query_alerts',
      '--timeout',
      '30',
      '--description',
      'Monitoring tools',
    ]);
    const servers = await storedServers();
    expect(servers.monitoring).toMatchObject({
      transport: 'http',
      url: 'https://mcp.example.test/mcp',
      headers: { Authorization: 'Bearer ${MONITORING_TOKEN}' },
      readOnlyTools: ['query_alerts'],
      timeoutMs: 30_000,
      description: 'Monitoring tools',
    });

    vi.stubEnv('MONITORING_TOKEN', 'top-secret-token');
    output = '';
    await cmdMcp(['list', '--json']);
    expect(output).not.toContain('top-secret-token');
    expect(output).not.toContain('Bearer');
  });

  it('redacts configured secrets from connection errors in CLI output', async () => {
    const secret = 'cli-secret-value-12345';
    vi.stubEnv('SECRET_TOKEN', secret);
    await fs.mkdir(path.dirname(mcpPath()), { recursive: true });
    const script = "process.stderr.write('leak ' + process.env.SECRET_TOKEN, () => process.exit(1))";
    await fs.writeFile(
      mcpPath(),
      [
        'version: 1',
        'servers:',
        '  broken:',
        '    transport: stdio',
        `    command: ${JSON.stringify(process.execPath)}`,
        `    args: [${JSON.stringify('-e')}, ${JSON.stringify(script)}]`,
        '    env:',
        '      SECRET_TOKEN: "${SECRET_TOKEN}"',
        '    timeoutMs: 2000',
      ].join('\n'),
    );
    output = '';
    await cmdMcp(['list', '--json']);
    expect(output).not.toContain(secret);
    expect(output).toContain('[REDACTED]');
    output = '';
    await cmdMcp(['test', 'broken']);
    expect(output).not.toContain(secret);
    expect(output).toContain('[REDACTED]');
  });

  it('preserves comments and unrelated entries when editing mcp.yaml', async () => {
    await fs.mkdir(path.dirname(mcpPath()), { recursive: true });
    await fs.writeFile(
      mcpPath(),
      `# keep this comment
version: 1
servers:
  first:
    transport: stdio
    command: node
`,
    );
    await cmdMcp(['add', 'second', '--', 'node', 'server.js']);
    const body = await fs.readFile(mcpPath(), 'utf8');
    expect(body).toContain('# keep this comment');
    expect(body).toContain('first:');
    expect(body).toContain('second:');
    expect((await fs.stat(mcpPath())).mode & 0o777).toBe(0o600);
  });

  it('writes project entries and reports that trust is required', async () => {
    await cmdMcp(['add', 'shared', '--project', '--', 'node', 'server.js']);
    expect(await storedServers(projectMcpPath(project))).toHaveProperty('shared');
    expect(output).toContain('opsh trust');

    output = '';
    await cmdMcp(['remove', 'shared', '--project']);
    expect(output).toContain('opsh trust');
  });

  it('rejects replacing an existing server without --force', async () => {
    await cmdMcp(['add', 'docs', '--', process.execPath, fixture]);
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    await expect(cmdMcp(['add', 'docs', '--', process.execPath, fixture])).rejects.toThrow('exit 1');
    expect(exit).toHaveBeenCalledWith(1);
    await cmdMcp(['add', 'docs', '--force', '--', process.execPath, fixture]);
  });
});
