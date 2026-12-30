import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { DEFAULT_CONFIG, DEFAULT_RISK_RULES, CONFIG_TEMPLATE, CONFIG_FORMAT, HOSTS_FORMAT } from './defaults.js';
import { isHostKeyAlias } from './hostKeyAlias.js';
import {
  configDir,
  configPath,
  dataDir,
  expandHome,
  hostsPath,
  projectConfigPath,
  rulesDir,
  tasksDir,
} from '../util/paths.js';
import {
  HOST_PLATFORMS,
  TARGET_SHELLS,
  type HostConfig,
  type HostsFile,
  type LoadedConfig,
  type OpshConfig,
  type RiskRule,
} from './types.js';
import { deepMerge } from '../util/deepMerge.js';
import { UserError } from '../util/errors.js';
import { migrateVersioned } from '../util/formatVersion.js';
import { LLM_PROVIDER_KINDS } from '../llm/config.js';
import { PROVIDER_PRESETS } from '../llm/presets.js';
import { findCatalogModel } from '../llm/catalog.js';

const authSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('agent') }).strict(),
  z
    .object({
      type: z.literal('key'),
      keyPath: z.string().min(1),
      passphraseEnv: z.string().min(1).optional(),
    })
    .strict(),
  z.object({ type: z.literal('password') }).strict(),
  z.object({ type: z.literal('keyboard-interactive') }).strict(),
]);

const providerKindSchema = z.enum(LLM_PROVIDER_KINDS);

const llmModelSchema = z
  .object({
    id: z.string().min(1).regex(/^[A-Za-z0-9._-]+$/, 'use only letters, numbers, dot, underscore, or dash'),
    label: z.string().min(1).optional(),
    provider: providerKindSchema,
    model: z.string().min(1),
    preset: z
      .string()
      .min(1)
      .superRefine((value, ctx) => {
        if (!Object.hasOwn(PROVIDER_PRESETS, value)) {
          ctx.addIssue({
            code: 'custom',
            message: `unknown model preset "${value}"; use one of: ${Object.keys(PROVIDER_PRESETS).sort().join(', ')}`,
          });
        }
      })
      .optional(),
    apiKeyEnv: z.string().min(1).optional(),
    baseURL: z.string().url().optional(),
    apiKeyHeader: z.string().min(1).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    streamUsage: z.boolean().optional(),
    maxTokensField: z.enum(['max_tokens', 'max_completion_tokens']).optional(),
    temperature: z.number().min(0).max(2).nullable().optional(),
    maxOutputTokens: z.number().int().positive().optional(),
    contextWindow: z.number().int().positive().optional(),
    supportsTools: z.boolean().optional(),
    supportsVision: z.boolean().optional(),
    supportsThinking: z.boolean().optional(),
    promptCaching: z.boolean().optional(),
    requestTimeoutMs: z.number().int().positive().optional(),
    streamIdleTimeoutMs: z.number().int().positive().optional(),
    maxRetries: z.number().int().min(0).max(10).optional(),
    retryBaseDelayMs: z.number().int().min(0).optional(),
    retryMaxDelayMs: z.number().int().min(1).optional(),
    retryMaxElapsedMs: z.number().int().positive().optional(),
    inputCostPerMTok: z.number().nonnegative().optional(),
    outputCostPerMTok: z.number().nonnegative().optional(),
    cacheReadCostPerMTok: z.number().nonnegative().optional(),
    cacheWriteCostPerMTok: z.number().nonnegative().optional(),
  })
  .strict();

const configSchema = z
  .object({
    llm: z
      .object({
        provider: providerKindSchema,
        model: z.string(),
        apiKeyEnv: z.string().min(1),
        baseURL: z.string().url().optional(),
        active: z.string().optional(),
        models: z.array(llmModelSchema),
        maxTokens: z.number().int().positive(),
        // Accepted for configs written before the cumulative task token cap
        // was removed; ignored.
        maxTokensPerTask: z.number().int().nonnegative().optional(),
        maxCostUsd: z.number().nonnegative(),
        inputCostPerMTok: z.number().nonnegative(),
        outputCostPerMTok: z.number().nonnegative(),
        cacheReadCostPerMTok: z.number().nonnegative().optional(),
        cacheWriteCostPerMTok: z.number().nonnegative().optional(),
        temperature: z.number().min(0).max(2),
        requestTimeoutMs: z.number().int().positive(),
        streamIdleTimeoutMs: z.number().int().positive(),
        maxRetries: z.number().int().min(0).max(10),
        retryBaseDelayMs: z.number().int().min(0),
        retryMaxDelayMs: z.number().int().min(1),
        retryMaxElapsedMs: z.number().int().positive(),
        promptCaching: z.boolean(),
      })
      .strict(),
    app: z
      .object({
        connectMode: z.enum(['eager', 'lazy']),
        concurrency: z.number().int().min(1).max(200),
        // Accepted for configs written before the multi-host confirmation was
        // removed; ignored.
        confirmThreshold: z.number().int().min(0).optional(),
        commandTimeoutMs: z.number().int().min(1000),
        maxToolIterations: z.number().int().min(0).max(200),
        maxOutputBytes: z.number().int().min(1024),
        maxCaptureBytes: z.number().int().min(1024),
        maxToolResultChars: z.number().int().min(1024),
        maxContextChars: z.number().int().min(4096),
        compactionKeepTokens: z.number().int().min(0),
        autoTitle: z.boolean(),
        failFast: z.boolean(),
        reconnect: z
          .object({
            enabled: z.boolean(),
            initialDelayMs: z.number().int().min(100),
            maxDelayMs: z.number().int().min(100),
            maxAttempts: z.number().int().min(1),
          })
          .strict(),
        redactionPatterns: z.array(z.string().min(1)),
      })
      .strict(),
    ssh: z
      .object({
        knownHostsFile: z.string().min(1),
        hostKeyPolicy: z.enum(['strict', 'accept-new']),
        keepaliveIntervalMs: z.number().int().min(1000),
        keepaliveCountMax: z.number().int().min(1),
        connectTimeoutMs: z.number().int().min(1000),
      })
      .strict(),
    approval: z
      .object({
        profile: z.enum(['plan', 'build']),
      })
      .strict(),
    safety: z
      .object({
        egress: z.enum(['inventory', 'allowlist', 'any']),
        egressAllowlist: z.array(z.string().min(1)),
      })
      .strict(),
    audit: z
      .object({
        enabled: z.literal(true),
        path: z.string().min(1),
        fsync: z.boolean(),
      })
      .strict(),
    ui: z
      .object({
        color: z.boolean(),
        terminalTitle: z.boolean(),
        checkForUpdates: z.boolean(),
        // Accepted for configs written before /thinking was removed.
        thinking: z.boolean().optional(),
      })
      .strict(),
    daemon: z
      .object({
        use: z.enum(['auto', 'never']),
        idleTimeoutMinutes: z.number().int().min(0).max(10_080),
        approvalTimeoutMinutes: z.number().int().min(1).max(1_440),
        retainRunsMinutes: z.number().int().min(1).max(43_200),
      })
      .strict(),
  })
  .strict();

const hostSchema = z
  .object({
    name: z.string().min(1),
    address: z.string().min(1),
    port: z.number().int().min(1).max(65535).default(22),
    user: z.string().min(1),
    auth: authSchema,
    proxyJump: z.string().min(1).optional(),
    proxyCommand: z
      .string()
      .min(1)
      .regex(/^[^\r\n\0]*$/, 'must be one line')
      .optional(),
    hostKeyAlias: z.string().refine(isHostKeyAlias, 'must be a plain name, without spaces or wildcards').optional(),
    tags: z.array(z.string().min(1)).default([]),
    group: z.string().min(1).optional(),
    connect: z.enum(['eager', 'lazy']).optional(),
    platform: z.enum(HOST_PLATFORMS).optional(),
    shell: z.enum(TARGET_SHELLS).optional(),
    commandAllowlist: z.array(z.string().min(1)).optional(),
  })
  .strict()
  .refine((host) => !(host.proxyJump && host.proxyCommand), {
    path: ['proxyCommand'],
    message: 'use either proxyJump or proxyCommand, not both',
  });

const hostsFileSchema = z
  .object({
    hosts: z.array(hostSchema),
    groups: z.array(z.string().min(1)).optional(),
  })
  .strict();

function formatZodError(error: z.ZodError, file: string): UserError {
  const lines = error.issues.map((issue) => {
    const key = issue.path.length > 0 ? issue.path.join('.') : '(root)';
    return `  ${key}: ${issue.message}`;
  });
  return new UserError(`opsh: invalid config in ${file}\n${lines.join('\n')}`);
}

async function ensureDirectories(): Promise<void> {
  await fs.mkdir(configDir(), { recursive: true });
  await fs.mkdir(rulesDir(), { recursive: true });
  await fs.mkdir(dataDir(), { recursive: true });
  await fs.mkdir(tasksDir(), { recursive: true });
}

async function ensureDefaultRules(): Promise<void> {
  const file = path.join(rulesDir(), '00-builtin.yaml');
  try {
    await fs.access(file);
  } catch {
    const body = YAML.stringify({
      rules: DEFAULT_RISK_RULES.map((rule) => ({
        ...rule,
        enabled: rule.enabled ?? true,
      })),
    });
    await fs.writeFile(
      file,
      `# Built-in opsh risk rules. Add your own *.yaml files in this directory.\n# Highest matching risk wins. Patterns are JavaScript regular expressions.\n${body}`,
      { mode: 0o600 },
    );
  }
}

export async function ensureInitialConfigFiles(): Promise<void> {
  await ensureDirectories();
  try {
    await fs.access(configPath());
  } catch {
    await fs.writeFile(configPath(), CONFIG_TEMPLATE, { mode: 0o600 });
  }
  try {
    await fs.access(hostsPath());
  } catch {
    await fs.writeFile(
      hostsPath(),
      `# opsh hosts. Passwords and passphrases are NEVER stored here.
# Auth types: agent, key, password, keyboard-interactive.
# Optional per host: platform (auto|linux|darwin|freebsd|windows|esxi|ios|junos|generic),
# shell (sh|bash|powershell|cmd|vendor), and commandAllowlist (vendor profiles).
version: ${HOSTS_FORMAT.current}
hosts: []
`,
      { mode: 0o600 },
    );
  }
  await ensureDefaultRules();
}

function resolveConfigPaths(config: OpshConfig, configFile: string): OpshConfig {
  const base = path.dirname(configFile);
  const resolve = (value: string): string => {
    const expanded = expandHome(value);
    return path.isAbsolute(expanded) ? expanded : path.resolve(base, expanded);
  };
  return {
    ...config,
    ssh: {
      ...config.ssh,
      knownHostsFile: resolve(config.ssh.knownHostsFile),
    },
    audit: {
      ...config.audit,
      path: resolve(config.audit.path),
    },
  };
}

export async function loadConfig(options: { cwd?: string; initialize?: boolean } = {}): Promise<LoadedConfig> {
  const cwd = options.cwd ?? process.cwd();
  if (options.initialize !== false) {
    await ensureInitialConfigFiles();
  }

  const userFile = configPath();
  let raw: unknown;
  try {
    raw = YAML.parse(await fs.readFile(userFile, 'utf8')) ?? {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      raw = {};
    } else {
      throw new UserError(`opsh: could not read ${userFile}: ${(error as Error).message}`);
    }
  }
  raw = migrateVersioned(raw, CONFIG_FORMAT, userFile);

  const warnings: string[] = [];
  const projectFile = projectConfigPath(cwd);
  let projectRaw: unknown;
  try {
    projectRaw = YAML.parse(await fs.readFile(projectFile, 'utf8')) ?? {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new UserError(`opsh: could not read ${projectFile}: ${(error as Error).message}`);
    }
  }
  if (projectRaw !== undefined) projectRaw = migrateVersioned(projectRaw, CONFIG_FORMAT, projectFile);

  let merged = deepMerge(DEFAULT_CONFIG, raw);
  if (projectRaw !== undefined) {
    const project = projectRaw as Record<string, unknown>;
    if (project.hosts !== undefined) {
      warnings.push(
        `${projectFile}: project-local "hosts" are merged by name with ${hostsPath()} (project entries win).`,
      );
    }
    const { hosts: _hosts, ...projectConfig } = project;
    merged = deepMerge(merged, projectConfig);
  }

  // Redaction is defense in depth: configured patterns extend the built-ins rather than replacing them.
  (merged as OpshConfig).app.redactionPatterns = [
    ...new Set([...DEFAULT_CONFIG.app.redactionPatterns, ...(merged as OpshConfig).app.redactionPatterns]),
  ];

  const parsed = configSchema.safeParse(merged);
  if (!parsed.success) throw formatZodError(parsed.error, projectRaw !== undefined ? `${userFile} + ${projectFile}` : userFile);

  const config = resolveConfigPaths(parsed.data as OpshConfig, userFile);
  // The cumulative token cap was removed. Drop a value from an older config
  // instead of letting it look like a supported setting.
  delete (config.llm as { maxTokensPerTask?: number }).maxTokensPerTask;
  delete (config.app as { confirmThreshold?: number }).confirmThreshold;
  const modelIds = new Set<string>();
  for (const model of config.llm.models) {
    if (modelIds.has(model.id)) {
      throw new UserError(`opsh: invalid config in ${userFile}: duplicate llm.models id "${model.id}"`);
    }
    modelIds.add(model.id);
  }
  const modelCount = config.llm.models.length || (config.llm.model ? 1 : 0);
  if (modelCount === 0) {
    warnings.push(
      `opsh: no AI models are configured in ${userFile}${projectRaw !== undefined ? ` or ${projectFile}` : ''}. Host management and /run work, but LLM tasks need a model. Use /models in the TUI to pick a provider preset.`,
    );
  } else if (
    config.llm.active &&
    !modelIds.has(config.llm.active) &&
    !findCatalogModel(config.llm.active) &&
    config.llm.models.length > 0
  ) {
    warnings.push(`opsh: llm.active "${config.llm.active}" does not match any configured or preset model id.`);
  }
  return { config, configFile: userFile, projectFile: projectRaw !== undefined ? projectFile : undefined, warnings };
}

export async function loadHostsFile(): Promise<HostsFile> {
  let raw: unknown;
  try {
    raw = YAML.parse(await fs.readFile(hostsPath(), 'utf8')) ?? { hosts: [], groups: [] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: HOSTS_FORMAT.current, hosts: [], groups: [] };
    }
    throw new UserError(`opsh: could not read ${hostsPath()}: ${(error as Error).message}`);
  }
  const parsed = hostsFileSchema.safeParse(migrateVersioned(raw, HOSTS_FORMAT, hostsPath()));
  if (!parsed.success) throw formatZodError(parsed.error, hostsPath());
  const seen = new Set<string>();
  for (const host of parsed.data.hosts) {
    if (seen.has(host.name)) {
      throw new UserError(`opsh: invalid hosts file ${hostsPath()}: duplicate host name "${host.name}"`);
    }
    seen.add(host.name);
  }
  const seenGroups = new Set<string>();
  for (const group of parsed.data.groups ?? []) {
    if (seenGroups.has(group)) {
      throw new UserError(`opsh: invalid hosts file ${hostsPath()}: duplicate group "${group}"`);
    }
    seenGroups.add(group);
  }
  return { version: HOSTS_FORMAT.current, ...parsed.data, groups: parsed.data.groups ?? [] };
}

/** Refuses hosts that `loadHostsFile` would refuse, so one bad entry cannot lock the user out of the others. */
export async function saveHostsFile(hosts: HostConfig[], groups: string[] = []): Promise<void> {
  const trimmed = groups.map((group) => group.trim()).filter(Boolean);
  const content = { ...(trimmed.length > 0 ? { groups: trimmed } : {}), hosts };
  const parsed = hostsFileSchema.safeParse(content);
  if (!parsed.success) throw formatZodError(parsed.error, `${hostsPath()}; nothing was saved`);
  const body = YAML.stringify({ version: HOSTS_FORMAT.current, ...content });
  const tmp = `${hostsPath()}.tmp`;
  await fs.writeFile(
    tmp,
    `# opsh hosts. Passwords and passphrases are NEVER stored here.\n# See README.md for the format.\n${body}`,
    { mode: 0o600 },
  );
  await fs.rename(tmp, hostsPath());
}

export function mergeHosts(
  base: HostConfig[],
  override: HostConfig[] | undefined,
): HostConfig[] {
  if (!override?.length) return base;
  const byName = new Map(base.map((host) => [host.name, host]));
  for (const host of override) byName.set(host.name, host);
  return [...byName.values()];
}

/**
 * The part of a merged inventory that belongs in `hosts.yaml`: no project
 * host, and the user's own entries that project hosts replace (`shadowed`)
 * as they were loaded.
 */
export function userHosts(
  merged: HostConfig[],
  projectNames: ReadonlySet<string>,
  shadowed: readonly HostConfig[],
): HostConfig[] {
  const kept = new Map(shadowed.map((host) => [host.name, host]));
  const hosts: HostConfig[] = [];
  for (const host of merged) {
    const own = projectNames.has(host.name) ? kept.get(host.name) : host;
    if (own) hosts.push(own);
    kept.delete(host.name);
  }
  // A project host removed from the list for this session still hides its entry.
  return [...hosts, ...kept.values()];
}

export async function loadProjectHosts(cwd = process.cwd()): Promise<HostConfig[]> {
  const file = projectConfigPath(cwd);
  let raw: unknown;
  try {
    raw = YAML.parse(await fs.readFile(file, 'utf8')) ?? {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new UserError(`opsh: could not read ${file}: ${(error as Error).message}`);
  }
  raw = migrateVersioned(raw, CONFIG_FORMAT, file);
  const hosts = (raw as { hosts?: unknown }).hosts;
  if (hosts === undefined) return [];
  const parsed = z.array(hostSchema).safeParse(hosts);
  if (!parsed.success) throw formatZodError(parsed.error, file);
  // A project comes from someone else: it must not run local commands when a
  // host connects, or record a key under another host's name.
  for (const host of parsed.data) {
    const field = host.proxyCommand ? 'proxyCommand' : host.hostKeyAlias ? 'hostKeyAlias' : undefined;
    if (field) {
      throw new UserError(`opsh: ${file}: host "${host.name}" sets ${field}, which is only allowed in ${hostsPath()}.`);
    }
  }
  return parsed.data;
}

/** Load risk rules from the user rules directory, falling back to built-ins. */
export async function loadRiskRules(): Promise<RiskRule[]> {
  const rules: RiskRule[] = [];
  let files: string[];
  try {
    files = (await fs.readdir(rulesDir())).filter((file) => /\.(ya?ml|json)$/i.test(file)).sort();
  } catch {
    files = [];
  }
  for (const file of files) {
    const full = path.join(rulesDir(), file);
    let raw: unknown;
    try {
      raw = YAML.parse(await fs.readFile(full, 'utf8'));
    } catch (error) {
      throw new UserError(`opsh: invalid risk rules file ${full}: ${(error as Error).message}`);
    }
    const list = (raw as { rules?: unknown })?.rules ?? raw;
    if (!Array.isArray(list)) {
      throw new UserError(`opsh: invalid risk rules file ${full}: expected a "rules" array`);
    }
    for (const [index, entry] of list.entries()) {
      const rule = entry as Partial<RiskRule>;
      if (!rule.id || !rule.pattern || !rule.risk) {
        throw new UserError(
          `opsh: invalid risk rule in ${full} (entry ${index + 1}): id, pattern and risk are required`,
        );
      }
      if (!['read-only', 'modifying', 'destructive'].includes(rule.risk)) {
        throw new UserError(`opsh: invalid risk in ${full} (rule ${rule.id}): ${rule.risk}`);
      }
      try {
        new RegExp(rule.pattern, rule.flags ?? 'i');
      } catch (error) {
        throw new UserError(`opsh: invalid regex in ${full} (rule ${rule.id}): ${(error as Error).message}`);
      }
      rules.push({
        id: rule.id,
        description: rule.description ?? rule.id,
        risk: rule.risk,
        pattern: rule.pattern,
        flags: rule.flags,
        reason: rule.reason,
        enabled: rule.enabled !== false,
      });
    }
  }
  if (rules.length === 0) return DEFAULT_RISK_RULES;
  return rules;
}

