import process from 'node:process';
import { formatMcpConfigIssues, loadMcpConfig, validateMcpServerDefinition, type McpServerConfig } from '../../config/mcp.js';
import {
  hasMcpServer,
  mcpConfigFile,
  removeMcpServer,
  saveMcpServer,
  type McpConfigSource,
  type McpServerEntryInput,
} from '../../config/mcpFile.js';
import { checkProjectTrust } from '../../config/projectTrust.js';
import { fail } from '../../startup.js';
import { loadConfig } from '../../config/loader.js';
import { Redactor } from '../../safety/redaction.js';
import { McpManager } from '../../tools/mcp/manager.js';
import { parseArgs } from '../args.js';

function parsePairs(values: readonly string[] | undefined, label: string): Record<string, string> {
  const record: Record<string, string> = {};
  for (const item of values ?? []) {
    const index = item.indexOf('=');
    if (index <= 0) fail(`opsh: --${label} must be KEY=VALUE, got "${item}"`);
    const key = item.slice(0, index).trim();
    const value = item.slice(index + 1);
    if (!key) fail(`opsh: --${label} requires a key`);
    record[key] = value;
  }
  return record;
}

function flagString(flags: Map<string, string | true>, name: string): string | undefined {
  const value = flags.get(name);
  return typeof value === 'string' ? value : undefined;
}

async function cliRedactor(): Promise<Redactor> {
  try {
    const loaded = await loadConfig({ initialize: false });
    return new Redactor(loaded.config.app.redactionPatterns);
  } catch {
    return new Redactor();
  }
}

function createManager(
  servers: readonly McpServerConfig[],
  redactor: Redactor,
  cwd = process.cwd(),
): McpManager {
  return new McpManager({ servers, workspaceRoot: cwd, redactor });
}

function printIssues(issues: readonly string[]): void {
  for (const issue of issues) process.stderr.write(`opsh: MCP warning: ${issue}\n`);
}

async function cmdMcpAdd(args: string[]): Promise<void> {
  const { flags, positional, repeatable } = parseArgs(args, {
    repeatable: ['arg', 'env', 'header', 'read-only-tool'],
  });
  const name = positional[0];
  if (!name) {
    fail(
      'opsh: usage: opsh mcp add <name> -- <command> [args...] | --url <url> [--header KEY=VALUE]',
    );
  }
  const source: McpConfigSource = flags.has('project') ? 'project' : 'user';
  const cwd = process.cwd();
  if (await hasMcpServer(name, source, cwd) && !flags.has('force')) {
    fail(`opsh: MCP server "${name}" already exists in ${mcpConfigFile(source, cwd)}. Use --force to replace it.`);
  }
  const url = flagString(flags, 'url');
  const flagCommand = flagString(flags, 'command');
  const commandPositional = positional.slice(1);
  if (url && (flagCommand || commandPositional.length > 0)) {
    fail('opsh: mcp add accepts either --url or a command, not both.');
  }
  const timeoutFlag = flags.get('timeout');
  let timeoutMs: number | undefined;
  if (timeoutFlag !== undefined) {
    const seconds = typeof timeoutFlag === 'string' ? Number(timeoutFlag) : NaN;
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 600) {
      fail('opsh: --timeout must be a number of seconds between 0 and 600.');
    }
    timeoutMs = Math.max(100, Math.round(seconds * 1_000));
  }
  const readOnlyTools = [...(repeatable.get('read-only-tool') ?? [])];
  const description = flagString(flags, 'description');
  const common: Pick<McpServerEntryInput, 'timeoutMs' | 'readOnlyTools' | 'description' | 'enabled'> = {
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(readOnlyTools.length > 0 ? { readOnlyTools } : {}),
    ...(description ? { description } : {}),
    ...(flags.has('disabled') ? { enabled: false } : {}),
  };
  let entry: McpServerEntryInput;
  if (url) {
    if (repeatable.has('env') || repeatable.has('arg')) {
      fail('opsh: HTTP MCP servers accept --header, not --env or --arg.');
    }
    const headers = parsePairs(repeatable.get('header'), 'header');
    entry = {
      transport: 'http',
      url,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...common,
    };
  } else {
    if (repeatable.has('header')) fail('opsh: stdio MCP servers accept --env, not --header.');
    const command = flagCommand ?? commandPositional[0];
    if (!command) {
      fail('opsh: mcp add requires a command after --, or --command, or --url.');
    }
    const extraArgs = flagCommand
      ? [...(repeatable.get('arg') ?? [])]
      : [...(commandPositional.slice(1)), ...(repeatable.get('arg') ?? [])];
    if (flagCommand && commandPositional.length > 1) {
      fail('opsh: use either --command/--arg or -- <command> [args...], not both.');
    }
    const env = parsePairs(repeatable.get('env'), 'env');
    entry = {
      transport: 'stdio',
      command,
      ...(extraArgs.length > 0 ? { args: extraArgs } : {}),
      ...(Object.keys(env).length > 0 ? { env } : {}),
      ...common,
    };
  }
  const validation = validateMcpServerDefinition(name, entry);
  if (validation) fail(`opsh: invalid MCP server "${name}": ${validation}`);
  const file = await saveMcpServer(name, entry, {
    source,
    cwd,
    ...(flags.has('force') ? { force: true } : {}),
  });
  process.stdout.write(`opsh: added MCP server "${name}" to ${file}\n`);
  if (source === 'project') {
    const trust = await checkProjectTrust(cwd);
    if (trust.state !== 'trusted') {
      process.stdout.write(
        `opsh: project MCP config is not trusted (${trust.state}); run "opsh trust ${cwd}" before using it.\n`,
      );
    }
  }
}

function sanitizedServer(server: McpServerConfig): Record<string, unknown> {
  return {
    name: server.name,
    source: server.source,
    transport: server.transport,
    enabled: server.enabled,
    timeoutMs: server.timeoutMs,
    readOnlyTools: server.readOnlyTools,
    ...(server.description ? { description: server.description } : {}),
    ...(server.transport === 'stdio'
      ? { command: server.command, args: server.args }
      : { url: server.url }),
  };
}

async function cmdMcpList(args: string[]): Promise<void> {
  if (args.some((arg) => arg !== '--json')) fail('opsh: usage: opsh mcp list [--json]');
  const json = args.includes('--json');
  const loaded = await loadMcpConfig({ cwd: process.cwd() });
  const issues = formatMcpConfigIssues(loaded);
  if (!json) printIssues(issues);
  const mcp = createManager(loaded.servers, await cliRedactor(), process.cwd());
  try {
    const statuses = await mcp.connectAll();
    const byName = new Map(statuses.map((status) => [status.name, status]));
    const rows: Array<Record<string, unknown>> = loaded.servers.map((server) => {
      const status = byName.get(server.name);
      return {
        ...sanitizedServer(server),
        ...(status
          ? {
              state: status.state,
              toolCount: status.toolCount,
              ...(status.error ? { error: status.error } : {}),
            }
          : {}),
      };
    });
    if (json) {
      process.stdout.write(
        `${JSON.stringify({ servers: rows, problems: loaded.problems, warnings: loaded.warnings }, null, 2)}\n`,
      );
    } else if (rows.length === 0) {
      process.stdout.write(
        `opsh: no MCP servers configured in ${loaded.userFile}${loaded.projectFile ? ` or ${loaded.projectFile}` : ''}.\n`,
      );
    } else {
      for (const row of rows) {
        const rawArgs = row.args;
        const argText =
          Array.isArray(rawArgs) && rawArgs.length > 0 ? ` ${rawArgs.map(String).join(' ')}` : '';
        const endpoint =
          row.transport === 'stdio'
            ? `${String(row.command)}${argText}`
            : String(row.url);
        const state = row.state ? `${String(row.state)} tools=${String(row.toolCount ?? 0)}` : 'not loaded';
        process.stdout.write(
          `  ${String(row.name).padEnd(16)} ${String(row.source).padEnd(7)} ${String(row.transport).padEnd(5)} ${state.padEnd(20)} ${endpoint}\n`,
        );
        if (typeof row.error === 'string') process.stdout.write(`      error: ${row.error}\n`);
      }
    }
    if (loaded.problems.length > 0 || rows.some((row) => typeof row.error === 'string')) {
      process.exitCode = 1;
    }
  } finally {
    await mcp.close();
  }
  if (json) for (const issue of issues) process.stderr.write(`opsh: MCP warning: ${issue}\n`);
}

async function requireServer(name: string): Promise<McpServerConfig> {
  const loaded = await loadMcpConfig({ cwd: process.cwd() });
  const server = loaded.servers.find((entry) => entry.name === name);
  if (!server) {
    const issues = formatMcpConfigIssues(loaded);
    printIssues(issues);
    fail(`opsh: MCP server "${name}" is not configured (or was skipped because of configuration errors).`);
  }
  return server;
}

async function cmdMcpTools(args: string[]): Promise<void> {
  const { flags, positional } = parseArgs(args);
  const name = positional[0];
  if (!name) fail('opsh: usage: opsh mcp tools <name> [--json]');
  const server = await requireServer(name);
  const json = flags.has('json');
  const mcp = createManager([server], await cliRedactor(), process.cwd());
  try {
    let status;
    try {
      status = await mcp.ensureConnected(name);
    } catch (error) {
      process.stderr.write(`opsh: ${(error as Error).message}\n`);
      process.exitCode = 1;
      return;
    }
    if (json) {
      process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
      return;
    }
    const tools = mcp.tools();
    if (tools.length === 0) {
      process.stdout.write(`opsh: MCP server "${name}" exposes no tools.\n`);
      return;
    }
    for (const tool of tools) {
      const access = tool.readOnly ? 'read-only' : 'asks';
      process.stdout.write(
        `  ${tool.tool.padEnd(28)} ${access.padEnd(9)} ${tool.description || '(no description)'}\n`,
      );
    }
  } finally {
    await mcp.close();
  }
}

async function cmdMcpTest(args: string[]): Promise<void> {
  const { positional } = parseArgs(args);
  const name = positional[0];
  if (!name) fail('opsh: usage: opsh mcp test <name>');
  const server = await requireServer(name);
  const mcp = createManager([server], await cliRedactor(), process.cwd());
  try {
    try {
      const status = await mcp.ensureConnected(name);
      process.stdout.write(
        `opsh: MCP server "${name}" connected (${status.toolCount} tool${status.toolCount === 1 ? '' : 's'}).\n`,
      );
      for (const tool of status.tools) {
        process.stdout.write(
          `  ${tool.name}  ${tool.readOnly ? 'read-only' : 'requires approval'}${tool.description ? `  ${tool.description}` : ''}\n`,
        );
      }
    } catch (error) {
      process.stderr.write(`opsh: MCP server "${name}" failed: ${(error as Error).message}\n`);
      process.exitCode = 1;
    }
  } finally {
    await mcp.close();
  }
}

async function cmdMcpRemove(args: string[]): Promise<void> {
  const { flags, positional } = parseArgs(args);
  const name = positional[0];
  if (!name) fail('opsh: usage: opsh mcp remove <name> [--project]');
  const source: McpConfigSource = flags.has('project') ? 'project' : 'user';
  const cwd = process.cwd();
  const result = await removeMcpServer(name, { source, cwd });
  if (!result.removed) {
    const other: McpConfigSource = source === 'project' ? 'user' : 'project';
    if (await hasMcpServer(name, other, cwd)) {
      fail(`opsh: MCP server "${name}" is not in ${result.file}; it is defined in ${mcpConfigFile(other, cwd)}.`);
    }
    fail(`opsh: MCP server "${name}" was not found in ${result.file}.`);
  }
  process.stdout.write(`opsh: removed MCP server "${name}" from ${result.file}\n`);
  if (source === 'project') {
    process.stdout.write(`opsh: project MCP config changed; run "opsh trust ${cwd}" to re-approve it.\n`);
  }
}

export async function cmdMcp(args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  switch (sub) {
    case 'add':
      return cmdMcpAdd(rest);
    case 'list':
    case undefined:
      return cmdMcpList(rest);
    case 'remove':
    case 'rm':
      return cmdMcpRemove(rest);
    case 'tools':
      return cmdMcpTools(rest);
    case 'test':
      return cmdMcpTest(rest);
    default:
      fail(`opsh: unknown mcp subcommand "${sub}". See "opsh --help".`);
  }
}
