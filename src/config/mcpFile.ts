import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { MCP_FORMAT, validateMcpServerDefinition } from './mcp.js';
import { mcpPath, projectMcpPath } from '../util/paths.js';
import { UserError } from '../util/errors.js';

export type McpConfigSource = 'user' | 'project';

export interface McpServerEntryInput {
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  readOnlyTools?: string[];
  description?: string;
  enabled?: boolean;
}

export function mcpConfigFile(source: McpConfigSource, cwd = process.cwd()): string {
  return source === 'project' ? projectMcpPath(cwd) : mcpPath();
}

async function readDocument(file: string): Promise<YAML.Document> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return YAML.parseDocument('version: 1\nservers: {}\n');
    }
    throw new UserError(`opsh: could not read ${file}: ${(error as Error).message}`);
  }
  const doc = YAML.parseDocument(text);
  if (doc.errors.length > 0) {
    throw new UserError(`opsh: could not parse ${file}: ${doc.errors[0]!.message}`);
  }
  if (!YAML.isMap(doc.contents)) {
    throw new UserError(`opsh: invalid MCP config ${file}: expected an object`);
  }
  const version = doc.get('version');
  if (version !== undefined && version !== MCP_FORMAT.current) {
    throw new UserError(
      `opsh: ${file} is MCP config version ${String(version)}, but this opsh writes version ${MCP_FORMAT.current}.`,
    );
  }
  if (version === undefined) doc.set('version', MCP_FORMAT.current);
  const servers = doc.get('servers');
  if (servers === undefined) {
    doc.set('servers', doc.createNode({}));
  } else if (!YAML.isMap(servers)) {
    throw new UserError(`opsh: invalid MCP config ${file}: "servers" must be a mapping`);
  }
  return doc;
}

async function writeDocument(file: string, doc: YAML.Document): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  await fs.writeFile(tmp, doc.toString(), { mode: 0o600 });
  await fs.chmod(tmp, 0o600).catch(() => {});
  await fs.rename(tmp, file);
}

export async function hasMcpServer(
  name: string,
  source: McpConfigSource,
  cwd = process.cwd(),
): Promise<boolean> {
  const file = mcpConfigFile(source, cwd);
  let doc: YAML.Document;
  try {
    doc = await readDocument(file);
  } catch (error) {
    if ((error as UserError).message.includes('ENOENT')) return false;
    throw error;
  }
  return doc.hasIn(['servers', name]);
}

/** Add or replace one server entry while preserving unrelated YAML and comments. */
export async function saveMcpServer(
  name: string,
  entry: McpServerEntryInput,
  options: { source: McpConfigSource; cwd?: string; force?: boolean },
): Promise<string> {
  const cwd = options.cwd ?? process.cwd();
  const file = mcpConfigFile(options.source, cwd);
  const validation = validateMcpServerDefinition(name, entry);
  if (validation) throw new UserError(`opsh: invalid MCP server "${name}": ${validation}`);
  const doc = await readDocument(file);
  if (doc.hasIn(['servers', name]) && !options.force) {
    throw new UserError(`opsh: MCP server "${name}" already exists in ${file}. Use --force to replace it.`);
  }
  const clean: Record<string, unknown> = { transport: entry.transport };
  if (entry.transport === 'stdio') {
    clean.command = entry.command;
    if (entry.args && entry.args.length > 0) clean.args = entry.args;
    if (entry.env && Object.keys(entry.env).length > 0) clean.env = entry.env;
  } else {
    clean.url = entry.url;
    if (entry.headers && Object.keys(entry.headers).length > 0) clean.headers = entry.headers;
  }
  if (entry.enabled === false) clean.enabled = false;
  if (entry.timeoutMs !== undefined) clean.timeoutMs = entry.timeoutMs;
  if (entry.readOnlyTools && entry.readOnlyTools.length > 0) {
    clean.readOnlyTools = [...new Set(entry.readOnlyTools)];
  }
  if (entry.description) clean.description = entry.description;
  doc.setIn(['servers', name], doc.createNode(clean));
  await writeDocument(file, doc);
  return file;
}

/** Remove one server entry; returns false when the entry was not present. */
export async function removeMcpServer(
  name: string,
  options: { source: McpConfigSource; cwd?: string },
): Promise<{ removed: boolean; file: string }> {
  const cwd = options.cwd ?? process.cwd();
  const file = mcpConfigFile(options.source, cwd);
  let exists = true;
  try {
    await fs.access(file);
  } catch {
    exists = false;
  }
  if (!exists) return { removed: false, file };
  const doc = await readDocument(file);
  if (!doc.hasIn(['servers', name])) return { removed: false, file };
  doc.deleteIn(['servers', name]);
  await writeDocument(file, doc);
  return { removed: true, file };
}
