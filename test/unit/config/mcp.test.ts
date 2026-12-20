import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatMcpConfigIssues, loadMcpConfig } from '../../../src/config/mcp.js';
import { trustProject } from '../../../src/config/projectTrust.js';
import { mcpPath, projectMcpPath } from '../../../src/util/paths.js';

describe('MCP configuration', () => {
  let root: string;
  let configHome: string;
  let project: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-mcp-config-'));
    configHome = path.join(root, 'config');
    project = path.join(root, 'project');
    await fs.mkdir(path.join(configHome, 'opsh'), { recursive: true });
    await fs.mkdir(path.join(project, '.opsh'), { recursive: true });
    vi.stubEnv('XDG_CONFIG_HOME', configHome);
    vi.stubEnv('XDG_DATA_HOME', path.join(root, 'data'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('loads user stdio and http servers and expands env references', async () => {
    await fs.writeFile(
      mcpPath(),
      [
        'version: 1',
        'servers:',
        '  docs:',
        '    transport: stdio',
        '    command: uvx',
        '    args: [docs-mcp]',
        '    env:',
        '      DOCS_TOKEN: "${DOCS_TOKEN}"',
        '    readOnlyTools: [search]',
        '  metrics:',
        '    transport: http',
        '    url: https://mcp.example.test/mcp',
        '    headers:',
        '      Authorization: "Bearer ${METRICS_TOKEN}"',
        '    timeoutMs: 5000',
      ].join('\n'),
    );
    const loaded = await loadMcpConfig({
      cwd: project,
      env: { DOCS_TOKEN: 'docs-secret', METRICS_TOKEN: 'metrics-secret' },
    });
    expect(loaded.problems).toEqual([]);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.servers).toHaveLength(2);
    const docs = loaded.servers.find((server) => server.name === 'docs');
    expect(docs).toMatchObject({
      source: 'user',
      transport: 'stdio',
      command: 'uvx',
      args: ['docs-mcp'],
      env: { DOCS_TOKEN: 'docs-secret' },
      readOnlyTools: ['search'],
      timeoutMs: 60_000,
    });
    const metrics = loaded.servers.find((server) => server.name === 'metrics');
    expect(metrics).toMatchObject({
      transport: 'http',
      url: 'https://mcp.example.test/mcp',
      headers: { Authorization: 'Bearer metrics-secret' },
      timeoutMs: 5000,
    });
  });

  it('skips enabled servers with missing env references without exposing values', async () => {
    await fs.writeFile(
      mcpPath(),
      [
        'version: 1',
        'servers:',
        '  broken:',
        '    transport: stdio',
        '    command: node',
        '    env:',
        '      TOKEN: "${MISSING_TOKEN}"',
        '  healthy:',
        '    transport: stdio',
        '    command: node',
      ].join('\n'),
    );
    const loaded = await loadMcpConfig({ cwd: project, env: {} });
    expect(loaded.servers.map((server) => server.name)).toEqual(['healthy']);
    expect(loaded.problems).toEqual([
      { name: 'broken', source: 'user', error: 'missing environment variable(s): MISSING_TOKEN' },
    ]);
    expect(formatMcpConfigIssues(loaded).join('\n')).not.toContain('${MISSING_TOKEN}');
  });

  it('keeps disabled servers without expanding templates', async () => {
    await fs.writeFile(
      mcpPath(),
      [
        'version: 1',
        'servers:',
        '  off:',
        '    transport: stdio',
        '    command: node',
        '    enabled: false',
        '    env:',
        '      TOKEN: "${MISSING_TOKEN}"',
      ].join('\n'),
    );
    const loaded = await loadMcpConfig({ cwd: project, env: {} });
    expect(loaded.servers[0]).toMatchObject({
      name: 'off',
      enabled: false,
      env: { TOKEN: '${MISSING_TOKEN}' },
    });
    expect(loaded.problems).toEqual([]);
  });

  it('reports invalid per-server entries and keeps valid ones', async () => {
    await fs.writeFile(
      mcpPath(),
      [
        'version: 1',
        'servers:',
        '  good:',
        '    transport: stdio',
        '    command: node',
        '  bad:',
        '    transport: http',
        '    command: nope',
        '  "bad name":',
        '    transport: stdio',
        '    command: node',
      ].join('\n'),
    );
    const loaded = await loadMcpConfig({ cwd: project, env: {} });
    expect(loaded.servers.map((server) => server.name)).toEqual(['good']);
    expect(loaded.problems).toHaveLength(2);
  });

  it('does not load project MCP config until the project is trusted', async () => {
    await fs.writeFile(
      projectMcpPath(project),
      ['version: 1', 'servers:', '  shared:', '    transport: stdio', '    command: node'].join('\n'),
    );
    const untrusted = await loadMcpConfig({ cwd: project, env: {} });
    expect(untrusted.servers).toEqual([]);
    expect(untrusted.projectTrust).toBe('untrusted');
    expect(untrusted.warnings.join('\n')).toContain('opsh trust');

    await trustProject(project);
    const trusted = await loadMcpConfig({ cwd: project, env: {} });
    expect(trusted.projectTrust).toBe('trusted');
    expect(trusted.servers.map((server) => server.name)).toEqual(['shared']);
    expect(trusted.servers[0]?.source).toBe('project');
  });

  it('rejects project config that changes after trust', async () => {
    await fs.writeFile(
      projectMcpPath(project),
      ['version: 1', 'servers:', '  shared:', '    transport: stdio', '    command: node'].join('\n'),
    );
    await trustProject(project);
    await fs.writeFile(
      projectMcpPath(project),
      ['version: 1', 'servers:', '  shared:', '    transport: stdio', '    command: other'].join('\n'),
    );
    const loaded = await loadMcpConfig({ cwd: project, env: {} });
    expect(loaded.servers).toEqual([]);
    expect(loaded.projectTrust).toBe('changed');
  });

  it('merges project entries over user entries by name', async () => {
    await fs.writeFile(
      mcpPath(),
      [
        'version: 1',
        'servers:',
        '  shared:',
        '    transport: stdio',
        '    command: node',
        '    args: [user]',
      ].join('\n'),
    );
    await fs.writeFile(
      projectMcpPath(project),
      [
        'version: 1',
        'servers:',
        '  shared:',
        '    transport: stdio',
        '    command: node',
        '    args: [project]',
      ].join('\n'),
    );
    await trustProject(project);
    const loaded = await loadMcpConfig({ cwd: project, env: {} });
    expect(loaded.servers).toHaveLength(1);
    expect(loaded.servers[0]).toMatchObject({ source: 'project', args: ['project'] });
  });

  it('refuses a newer file format version', async () => {
    await fs.writeFile(mcpPath(), 'version: 2\nservers: {}\n');
    await expect(loadMcpConfig({ cwd: project, env: {} })).rejects.toThrow('version 2');
  });
});
