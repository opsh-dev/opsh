import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { OPSH_VERSION } from '../../config/defaults.js';
import type { McpServerConfig } from '../../config/mcp.js';
import type { Redactor } from '../../safety/redaction.js';
import { assignMcpToolNames, mcpToolKey } from './names.js';

export type McpConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface McpToolDescriptor {
  server: string;
  tool: string;
  modelName: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
}

export interface McpToolSummary {
  name: string;
  description: string;
  readOnly: boolean;
}

export interface McpServerStatus {
  name: string;
  source: McpServerConfig['source'];
  transport: McpServerConfig['transport'];
  enabled: boolean;
  state: McpConnectionState;
  toolCount: number;
  tools: McpToolSummary[];
  description?: string;
  error?: string;
}

export interface McpCallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Maximum UTF-8 bytes of normalized text returned to the caller. */
  maxBytes?: number;
}

export interface McpCallOutcome {
  ok: boolean;
  text: string;
  isError: boolean;
  truncated: boolean;
  originalBytes: number;
  durationMs: number;
}

interface RawTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

interface ServerRuntime {
  config: McpServerConfig;
  state: McpConnectionState;
  error?: string;
  client?: Client;
  transport?: Transport;
  tools: RawTool[];
  stderrTail: string;
  connecting?: Promise<void>;
}

export interface McpManagerOptions {
  servers: readonly McpServerConfig[];
  /** Launch workspace used for stdio server cwd and relative project config. */
  workspaceRoot?: string;
  redactor?: Redactor;
}

const MAX_STDERR_TAIL = 16_000;
const DEFAULT_MAX_RESULT_BYTES = 1_048_576;

/** Exact configured env/header values that must be masked from MCP diagnostics. */
export function mcpSecretValues(servers: readonly McpServerConfig[]): string[] {
  const values = new Set<string>();
  for (const config of servers) {
    const entries = config.transport === 'stdio' ? config.env : config.headers;
    for (const value of Object.values(entries)) {
      if (value.length >= 4) values.add(value);
    }
  }
  return [...values];
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function timeoutError(timeoutMs: number): Error {
  return new Error(`MCP request timed out after ${timeoutMs}ms`);
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new Error('MCP request cancelled');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (ok: boolean, value: T | Error): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      if (ok) resolve(value as T);
      else reject(value as Error);
    };
    timer = setTimeout(() => finish(false, timeoutError(timeoutMs)), timeoutMs);
    timer.unref?.();
    if (signal) {
      onAbort = () => finish(false, new Error('MCP request cancelled'));
      signal.addEventListener('abort', onAbort, { once: true });
    }
    promise.then(
      (value) => finish(true, value),
      (error) => finish(false, error instanceof Error ? error : new Error(String(error))),
    );
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeInputSchema(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return { type: 'object', properties: {} };
  const schema: Record<string, unknown> = { ...value };
  // Metadata unsupported by several model providers' tool schemas.
  delete schema.$schema;
  if (schema.type !== 'object') {
    return { type: 'object', properties: {}, ...(schema.properties ? { properties: schema.properties } : {}) };
  }
  if (!isRecord(schema.properties)) schema.properties = {};
  return schema;
}

function normalizeToolResult(result: unknown): { text: string; isError: boolean } {
  const value = isRecord(result) ? result : {};
  const blocks = Array.isArray(value.content) ? value.content : [];
  const parts: string[] = [];
  for (const block of blocks) {
    if (!isRecord(block)) continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    } else if (block.type === 'image') {
      const mime = typeof block.mimeType === 'string' ? block.mimeType : 'unknown';
      const size = typeof block.data === 'string' ? block.data.length : 0;
      parts.push(`[image content omitted (${mime}, ${size} base64 chars)]`);
    } else if (block.type === 'audio') {
      const mime = typeof block.mimeType === 'string' ? block.mimeType : 'unknown';
      const size = typeof block.data === 'string' ? block.data.length : 0;
      parts.push(`[audio content omitted (${mime}, ${size} base64 chars)]`);
    } else if (block.type === 'resource') {
      const resource = isRecord(block.resource) ? block.resource : {};
      if (typeof resource.text === 'string') parts.push(resource.text);
      else if (typeof resource.blob === 'string') {
        parts.push(
          `[binary resource omitted (${typeof resource.mimeType === 'string' ? resource.mimeType : 'unknown'}, ${resource.blob.length} base64 chars)]`,
        );
      } else {
        parts.push(`[resource ${typeof resource.uri === 'string' ? resource.uri : '(unknown)'}]`);
      }
    } else if (block.type === 'resource_link') {
      const name = typeof block.name === 'string' ? block.name : typeof block.uri === 'string' ? block.uri : 'resource';
      const uri = typeof block.uri === 'string' ? ` (${block.uri})` : '';
      parts.push(`[resource link: ${name}${uri}]`);
    } else {
      const serialized = JSON.stringify(block);
      parts.push(serialized.length > 4_000 ? `${serialized.slice(0, 4_000)}…` : serialized);
    }
  }
  if (value.structuredContent !== undefined) {
    let structured: string;
    try {
      structured = JSON.stringify(value.structuredContent, null, 2);
    } catch {
      structured = String(value.structuredContent);
    }
    if (structured && structured !== '{}' && structured !== 'null') {
      parts.push(parts.length > 0 ? `\nStructured content:\n${structured}` : structured);
    }
  }
  if (parts.length === 0) parts.push('(MCP tool returned no text content)');
  return { text: parts.join('\n'), isError: value.isError === true };
}

function capBytes(text: string, maxBytes: number): { text: string; truncated: boolean; originalBytes: number } {
  const originalBytes = Buffer.byteLength(text, 'utf8');
  const cap = Math.max(256, Math.floor(maxBytes));
  if (originalBytes <= cap) return { text, truncated: false, originalBytes };
  const buffer = Buffer.from(text, 'utf8');
  const marker = `\n[... ${originalBytes - cap} bytes omitted]\n`;
  const markerBytes = Buffer.byteLength(marker, 'utf8');
  const bodyBudget = Math.max(0, cap - markerBytes);
  const head = Math.floor(bodyBudget * 0.7);
  const tail = bodyBudget - head;
  const headText = buffer.subarray(0, head).toString('utf8');
  const tailText = tail > 0 ? buffer.subarray(buffer.length - tail).toString('utf8') : '';
  return { text: `${headText}${marker}${tailText}`, truncated: true, originalBytes };
}

/** Owns MCP server connections and exposes discovered tools and calls. */
export class McpManager {
  private readonly workspaceRoot?: string;
  private readonly redactor?: Redactor;
  private readonly states = new Map<string, ServerRuntime>();

  constructor(options: McpManagerOptions) {
    this.workspaceRoot = options.workspaceRoot;
    const secretValues = mcpSecretValues(options.servers);
    this.redactor =
      options.redactor && secretValues.length > 0
        ? options.redactor.withSecrets(secretValues)
        : options.redactor;
    for (const config of options.servers) {
      this.states.set(config.name, {
        config,
        state: 'disconnected',
        tools: [],
        stderrTail: '',
      });
    }
  }

  private safeMessage(error: unknown): string {
    const message = messageOf(error);
    return this.redactor ? this.redactor.redact(message) : message;
  }

  private async createTransport(config: McpServerConfig, stderrTail: (chunk: string) => void): Promise<Transport> {
    if (config.transport === 'stdio') {
      const transport = new StdioClientTransport({
        command: config.command,
        args: config.args,
        env: { ...getDefaultEnvironment(), ...config.env },
        ...(this.workspaceRoot ? { cwd: this.workspaceRoot } : {}),
        stderr: 'pipe',
      });
      const stderr = transport.stderr;
      if (stderr) {
        stderr.on('data', (chunk: Buffer | string) => stderrTail(String(chunk)));
      }
      return transport;
    }
    return new StreamableHTTPClientTransport(new URL(config.url), {
      requestInit: { headers: config.headers },
    });
  }

  private async listServerTools(state: ServerRuntime): Promise<RawTool[]> {
    const client = state.client;
    if (!client) throw new Error('MCP client is not connected');
    const tools: RawTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 100; page++) {
      const result = await withTimeout(
        client.listTools(cursor ? { cursor } : undefined, { timeout: state.config.timeoutMs }),
        state.config.timeoutMs + 1_000,
      );
      for (const tool of result.tools ?? []) {
        if (typeof tool.name !== 'string' || !tool.name) continue;
        tools.push({
          name: tool.name,
          ...(typeof tool.title === 'string' ? { title: tool.title } : {}),
          ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
          inputSchema: normalizeInputSchema(tool.inputSchema),
        });
      }
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }
    return tools;
  }

  private async connectState(state: ServerRuntime): Promise<void> {
    if (!state.config.enabled) throw new Error(`MCP server "${state.config.name}" is disabled`);
    if (state.state === 'connected' && state.client) return;
    if (state.connecting) return state.connecting;
    const work = (async () => {
      state.state = 'connecting';
      state.error = undefined;
      let client: Client | undefined;
      let transport: Transport | undefined;
      try {
        client = new Client(
          { name: 'opsh', version: OPSH_VERSION },
          { capabilities: {} },
        );
        transport = await this.createTransport(state.config, (chunk) => {
          state.stderrTail = `${state.stderrTail}${chunk}`.slice(-MAX_STDERR_TAIL);
        });
        await withTimeout(
          client.connect(transport, { timeout: state.config.timeoutMs }),
          state.config.timeoutMs + 1_000,
        );
        state.client = client;
        state.transport = transport;
        state.tools = await this.listServerTools(state);
        state.state = 'connected';
        state.error = undefined;
      } catch (error) {
        const tail = state.stderrTail.trim();
        const base = this.safeMessage(error);
        const serverStderr = tail ? this.redactor?.redact(tail) ?? tail : '';
        const detail = serverStderr
          ? `${base}${base.endsWith('.') ? '' : '.'} Server stderr: ${serverStderr}`
          : base;
        try {
          await client?.close();
        } catch {
          // Best-effort cleanup.
        }
        try {
          await transport?.close();
        } catch {
          // Best-effort cleanup.
        }
        state.client = undefined;
        state.transport = undefined;
        state.tools = [];
        state.state = 'error';
        state.error = detail;
        throw new Error(detail);
      }
    })();
    state.connecting = work.finally(() => {
      state.connecting = undefined;
    });
    return state.connecting;
  }

  /** Connect every enabled server, collecting per-server errors. */
  async connectAll(options: { signal?: AbortSignal } = {}): Promise<McpServerStatus[]> {
    const enabled = [...this.states.values()].filter((state) => state.config.enabled);
    await Promise.all(
      enabled.map(async (state) => {
        if (options.signal?.aborted) return;
        if (state.state === 'connected' || state.state === 'connecting') return;
        try {
          await this.connectState(state);
        } catch {
          // Error is retained on the server status.
        }
      }),
    );
    return this.serverStatuses();
  }

  private requireState(server: string): ServerRuntime {
    const state = this.states.get(server);
    if (!state) throw new Error(`Unknown MCP server "${server}"`);
    if (!state.config.enabled) throw new Error(`MCP server "${server}" is disabled`);
    return state;
  }

  /** Ensure one server is connected, retrying after a prior error. */
  async ensureConnected(server: string): Promise<McpServerStatus> {
    const state = this.requireState(server);
    if (state.state !== 'connected' || !state.client) {
      if (state.state === 'error') {
        state.state = 'disconnected';
        state.error = undefined;
      }
      await this.connectState(state);
    }
    return this.statusFor(state);
  }

  private statusFor(state: ServerRuntime): McpServerStatus {
    return {
      name: state.config.name,
      source: state.config.source,
      transport: state.config.transport,
      enabled: state.config.enabled,
      state: state.state,
      toolCount: state.tools.length,
      tools: state.tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? '',
        readOnly: state.config.readOnlyTools.includes(tool.name),
      })),
      ...(state.config.description ? { description: state.config.description } : {}),
      ...(state.error ? { error: state.error } : {}),
    };
  }

  serverStatuses(): McpServerStatus[] {
    return [...this.states.values()].map((state) => this.statusFor(state));
  }

  /** Discovered tools across connected servers, with unique model-facing names. */
  tools(): McpToolDescriptor[] {
    const connected = [...this.states.values()].filter(
      (state) => state.state === 'connected' && state.config.enabled,
    );
    const refs = connected.flatMap((state) =>
      state.tools.map((tool) => ({ server: state.config.name, tool: tool.name })),
    );
    const names = assignMcpToolNames(refs);
    const descriptors: McpToolDescriptor[] = [];
    for (const state of connected) {
      for (const tool of state.tools) {
        const key = mcpToolKey(state.config.name, tool.name);
        descriptors.push({
          server: state.config.name,
          tool: tool.name,
          modelName: names.get(key) ?? `mcp__${state.config.name}__${tool.name}`,
          ...(tool.title ? { title: tool.title } : {}),
          description: tool.description ?? '',
          inputSchema: tool.inputSchema,
          readOnly: state.config.readOnlyTools.includes(tool.name),
        });
      }
    }
    return descriptors;
  }

  resolveTool(modelName: string): McpToolDescriptor | undefined {
    return this.tools().find((tool) => tool.modelName === modelName);
  }

  /** Call one MCP tool. The caller owns approval, auditing, and redaction of arguments/results. */
  async callTool(
    server: string,
    tool: string,
    args: Record<string, unknown>,
    options: McpCallOptions = {},
  ): Promise<McpCallOutcome> {
    const state = this.requireState(server);
    if (options.signal?.aborted) throw new Error('MCP request cancelled');
    if (state.state !== 'connected' || !state.client) {
      try {
        await this.connectState(state);
      } catch (error) {
        if (options.signal?.aborted) throw new Error('MCP request cancelled');
        throw error;
      }
      if (options.signal?.aborted) throw new Error('MCP request cancelled');
    }
    const client = state.client;
    if (!client) throw new Error(`MCP server "${server}" is not connected`);
    const timeoutMs = options.timeoutMs ?? state.config.timeoutMs;
    const started = Date.now();
    let result: unknown;
    try {
      result = await withTimeout(
        client.callTool({ name: tool, arguments: args }, undefined, {
          timeout: timeoutMs,
          ...(options.signal ? { signal: options.signal } : {}),
        }),
        timeoutMs + 1_000,
        options.signal,
      );
    } catch (error) {
      throw new Error(this.safeMessage(error));
    }
    const normalized = normalizeToolResult(result);
    const redacted = this.redactor ? this.redactor.redact(normalized.text) : normalized.text;
    const capped = capBytes(redacted, options.maxBytes ?? DEFAULT_MAX_RESULT_BYTES);
    return {
      ok: !normalized.isError,
      text: capped.text,
      isError: normalized.isError,
      truncated: capped.truncated,
      originalBytes: capped.originalBytes,
      durationMs: Date.now() - started,
    };
  }

  /** Drop cached connections/tools; the next task reconnects. */
  async reset(options: { server?: string } = {}): Promise<void> {
    const targets = options.server
      ? [...this.states.values()].filter((state) => state.config.name === options.server)
      : [...this.states.values()];
    for (const state of targets) {
      const client = state.client;
      state.client = undefined;
      state.transport = undefined;
      state.tools = [];
      state.state = 'disconnected';
      state.error = undefined;
      if (client) {
        try {
          await client.close();
        } catch {
          // Best-effort shutdown.
        }
      }
    }
  }

  async close(): Promise<void> {
    await this.reset();
  }
}
