import fs from 'node:fs/promises';
import YAML from 'yaml';
import { z } from 'zod';
import { checkProjectTrust } from './projectTrust.js';
import { mcpPath, projectMcpPath } from '../util/paths.js';
import { UserError } from '../util/errors.js';
import { migrateVersioned, type VersionedFormat } from '../util/formatVersion.js';

export const MCP_FORMAT: VersionedFormat = { name: 'MCP config', current: 1 };

export const DEFAULT_MCP_TIMEOUT_MS = 60_000;
export const MAX_MCP_TIMEOUT_MS = 600_000;

const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export type McpServerSource = 'user' | 'project';

interface McpServerBase {
  name: string;
  source: McpServerSource;
  enabled: boolean;
  timeoutMs: number;
  /** Exact MCP tool names the operator explicitly treats as read-only. */
  readOnlyTools: string[];
  description?: string;
}

export interface McpStdioServerConfig extends McpServerBase {
  transport: 'stdio';
  command: string;
  args: string[];
  /** Environment overrides with `${VAR}` templates already expanded. */
  env: Record<string, string>;
}

export interface McpHttpServerConfig extends McpServerBase {
  transport: 'http';
  url: string;
  /** Header values with `${VAR}` templates already expanded. */
  headers: Record<string, string>;
}

export type McpServerConfig = McpStdioServerConfig | McpHttpServerConfig;

export interface McpServerProblem {
  name: string;
  source: McpServerSource;
  error: string;
}

export interface LoadedMcpConfig {
  servers: McpServerConfig[];
  problems: McpServerProblem[];
  warnings: string[];
  userFile: string;
  projectFile: string;
  projectTrust?: 'trusted' | 'untrusted' | 'changed';
}

const common = {
  enabled: z.boolean().optional(),
  timeoutMs: z.number().int().min(100).max(MAX_MCP_TIMEOUT_MS).optional(),
  readOnlyTools: z.array(z.string().min(1)).optional(),
  description: z.string().min(1).optional(),
};

const serverSchema = z.discriminatedUnion('transport', [
  z
    .object({
      transport: z.literal('stdio'),
      command: z.string().min(1),
      args: z.array(z.string()).optional(),
      env: z.record(z.string(), z.string()).optional(),
      ...common,
    })
    .strict(),
  z
    .object({
      transport: z.literal('http'),
      url: z
        .string()
        .url()
        .refine((value) => {
          const protocol = new URL(value).protocol;
          return protocol === 'http:' || protocol === 'https:';
        }, 'must use http or https'),
      headers: z.record(z.string(), z.string()).optional(),
      ...common,
    })
    .strict(),
]);

const documentSchema = z
  .object({
    servers: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

/** Validate one server entry before writing it to mcp.yaml. */
export function validateMcpServerDefinition(name: string, raw: unknown): string | undefined {
  if (!SERVER_NAME.test(name)) {
    return 'server name must be 1-64 letters, digits, underscore, or dash, starting with a letter or digit';
  }
  const parsed = serverSchema.safeParse(raw);
  if (!parsed.success) return zodIssues(parsed.error);
  return undefined;
}

function zodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : '(root)'}: ${issue.message}`)
    .join('; ');
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

async function readDocument(file: string, label: string): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = YAML.parse(await fs.readFile(file, 'utf8')) ?? {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new UserError(`opsh: could not read ${label} ${file}: ${(error as Error).message}`);
  }
  const migrated = migrateVersioned(raw, MCP_FORMAT, file);
  if (!migrated || typeof migrated !== 'object' || Array.isArray(migrated)) {
    throw new UserError(`opsh: invalid ${label} ${file}: expected an object`);
  }
  const parsed = documentSchema.safeParse(migrated);
  if (!parsed.success) {
    throw new UserError(`opsh: invalid ${label} ${file}: ${zodIssues(parsed.error)}`);
  }
  return parsed.data as Record<string, unknown>;
}

function expandTemplate(value: string, env: NodeJS.ProcessEnv): { value: string; missing: string[] } {
  const missing: string[] = [];
  const expanded = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
    const replacement = env[name];
    if (replacement === undefined) {
      missing.push(name);
      return '';
    }
    return replacement;
  });
  return { value: expanded, missing };
}

function expandRecord(
  values: Record<string, string> | undefined,
  env: NodeJS.ProcessEnv,
): { values: Record<string, string>; missing: string[] } {
  const expanded: Record<string, string> = {};
  const missing = new Set<string>();
  for (const [key, template] of Object.entries(values ?? {})) {
    const result = expandTemplate(template, env);
    expanded[key] = result.value;
    for (const name of result.missing) missing.add(name);
  }
  return { values: expanded, missing: [...missing] };
}

function parseServer(
  name: string,
  source: McpServerSource,
  raw: unknown,
  env: NodeJS.ProcessEnv,
): { server?: McpServerConfig; problem?: string } {
  if (!SERVER_NAME.test(name)) {
    return {
      problem: 'server name must be 1-64 letters, digits, underscore, or dash, starting with a letter or digit',
    };
  }
  const parsed = serverSchema.safeParse(raw);
  if (!parsed.success) return { problem: zodIssues(parsed.error) };
  const value = parsed.data;
  const base: McpServerBase = {
    name,
    source,
    enabled: value.enabled !== false,
    timeoutMs: value.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS,
    readOnlyTools: value.readOnlyTools ?? [],
    ...(value.description !== undefined ? { description: value.description } : {}),
  };
  if (!base.enabled) {
    // Disabled entries still validate structurally, but their secret templates
    // are not expanded or connected.
    if (value.transport === 'stdio') {
      return {
        server: {
          ...base,
          transport: 'stdio',
          command: value.command,
          args: value.args ?? [],
          env: value.env ?? {},
        },
      };
    }
    return {
      server: {
        ...base,
        transport: 'http',
        url: value.url,
        headers: value.headers ?? {},
      },
    };
  }
  if (value.transport === 'stdio') {
    const resolved = expandRecord(value.env, env);
    if (resolved.missing.length > 0) {
      return { problem: `missing environment variable(s): ${resolved.missing.join(', ')}` };
    }
    return {
      server: {
        ...base,
        transport: 'stdio',
        command: value.command,
        args: value.args ?? [],
        env: resolved.values,
      },
    };
  }
  const resolved = expandRecord(value.headers, env);
  if (resolved.missing.length > 0) {
    return { problem: `missing environment variable(s): ${resolved.missing.join(', ')}` };
  }
  return {
    server: {
      ...base,
      transport: 'http',
      url: value.url,
      headers: resolved.values,
    },
  };
}

function parseFileServers(
  doc: Record<string, unknown>,
  source: McpServerSource,
  env: NodeJS.ProcessEnv,
  problems: McpServerProblem[],
  map: Map<string, McpServerConfig>,
): void {
  const servers = (doc.servers ?? {}) as Record<string, unknown>;
  for (const [name, raw] of Object.entries(servers)) {
    const result = parseServer(name, source, raw, env);
    if (result.problem || !result.server) {
      problems.push({ name, source, error: result.problem ?? 'invalid server configuration' });
      // An invalid project override must not silently fall back to a user entry.
      if (source === 'project') map.delete(name);
      continue;
    }
    if (source === 'project') map.delete(name);
    map.set(name, result.server);
  }
}

export interface LoadMcpConfigOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * Load user MCP servers, then merge trusted project entries over them.
 * Invalid entries and servers with missing env references are skipped and
 * reported without preventing the remaining servers from loading.
 */
export async function loadMcpConfig(options: LoadMcpConfigOptions = {}): Promise<LoadedMcpConfig> {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const userFile = mcpPath();
  const projectFile = projectMcpPath(cwd);
  const warnings: string[] = [];
  const problems: McpServerProblem[] = [];
  const map = new Map<string, McpServerConfig>();

  const userDoc = await readDocument(userFile, 'MCP config');
  parseFileServers(userDoc, 'user', env, problems, map);

  let projectTrust: LoadedMcpConfig['projectTrust'];
  if (await fileExists(projectFile)) {
    const trust = await checkProjectTrust(cwd);
    projectTrust = trust.state;
    if (trust.state === 'untrusted') {
      warnings.push(
        `${projectFile}: project MCP configuration is untrusted and was not loaded. Run "opsh trust ${cwd}" to allow it.`,
      );
    } else if (trust.state === 'changed') {
      warnings.push(
        `${projectFile}: project MCP configuration changed since it was trusted and was not loaded. Run "opsh trust ${cwd}" to review and trust it again.`,
      );
    } else {
      const projectDoc = await readDocument(projectFile, 'project MCP config');
      parseFileServers(projectDoc, 'project', env, problems, map);
    }
  }

  return {
    servers: [...map.values()],
    problems,
    warnings,
    userFile,
    projectFile,
    ...(projectTrust ? { projectTrust } : {}),
  };
}

/** Summarize problems and warnings for operator output. */
export function formatMcpConfigIssues(config: LoadedMcpConfig): string[] {
  return [
    ...config.problems.map(
      (problem) => `${problem.name} (${problem.source}): ${problem.error}`,
    ),
    ...config.warnings,
  ];
}
