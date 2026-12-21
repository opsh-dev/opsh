import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { Redactor } from '../../../../src/safety/redaction.js';
import type { McpServerConfig } from '../../../../src/config/mcp.js';
import { McpManager } from '../../../../src/tools/mcp/manager.js';

const fixture = fileURLToPath(new URL('../../../fixtures/fake-mcp-server.mjs', import.meta.url));

function stdioConfig(name = 'fake', patch: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    name,
    source: 'user',
    enabled: true,
    timeoutMs: 2_000,
    readOnlyTools: ['echo'],
    transport: 'stdio',
    command: process.execPath,
    args: [fixture],
    env: {},
    ...patch,
  } as McpServerConfig;
}

const managers: McpManager[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.close()));
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
});

function manager(options: ConstructorParameters<typeof McpManager>[0]): McpManager {
  const instance = new McpManager(options);
  managers.push(instance);
  return instance;
}

describe('McpManager', () => {
  it('connects over stdio, lists tools, and calls them', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-mcp-manager-'));
    const mcp = manager({ servers: [stdioConfig()], workspaceRoot: root });
    const statuses = await mcp.connectAll();
    expect(statuses[0]).toMatchObject({ name: 'fake', state: 'connected', toolCount: 4 });
    expect(mcp.tools().map((tool) => tool.modelName)).toEqual([
      'mcp__fake__echo',
      'mcp__fake__fail',
      'mcp__fake__slow',
      'mcp__fake__image',
    ]);
    expect(mcp.tools()[0]?.readOnly).toBe(true);
    expect(mcp.tools()[1]?.readOnly).toBe(false);

    const outcome = await mcp.callTool('fake', 'echo', { text: 'hello' });
    expect(outcome).toMatchObject({ ok: true, isError: false, text: 'echo:hello', truncated: false });

    const failed = await mcp.callTool('fake', 'fail', {});
    expect(failed.ok).toBe(false);
    expect(failed.isError).toBe(true);
    expect(failed.text).toContain('boom');
    await fs.rm(root, { recursive: true, force: true });
  });

  it('normalizes image and structured content blocks', async () => {
    const mcp = manager({ servers: [stdioConfig()] });
    await mcp.connectAll();
    const outcome = await mcp.callTool('fake', 'image', {});
    expect(outcome.text).toContain('image content omitted');
    expect(outcome.text).toContain('caption');
    expect(outcome.text).toContain('Structured content');
    expect(outcome.text).not.toContain('AAAA');
  });

  it('times out a slow tool and cancels on abort', async () => {
    const mcp = manager({ servers: [stdioConfig()] });
    const statuses = await mcp.connectAll();
    expect(statuses[0]).toMatchObject({ name: 'fake', state: 'connected' });
    await expect(mcp.callTool('fake', 'slow', { ms: 500 }, { timeoutMs: 150 })).rejects.toThrow('timed out');
    const controller = new AbortController();
    const pending = mcp.callTool('fake', 'slow', { ms: 500 }, { signal: controller.signal, timeoutMs: 5_000 });
    controller.abort();
    await expect(pending).rejects.toThrow('cancelled');
  });

  it('caps large results and reports truncation', async () => {
    const mcp = manager({ servers: [stdioConfig()] });
    await mcp.connectAll();
    const outcome = await mcp.callTool('fake', 'echo', { text: 'x'.repeat(2_000) }, { maxBytes: 512 });
    expect(outcome.truncated).toBe(true);
    expect(outcome.originalBytes).toBeGreaterThan(512);
    expect(Buffer.byteLength(outcome.text, 'utf8')).toBeLessThanOrEqual(512);
    expect(outcome.text).toContain('bytes omitted');
  });

  it('redacts configured secrets from connection errors', async () => {
    const mcp = manager({
      servers: [
        stdioConfig('broken', {
          command: '/definitely/missing/opsh-secret-command',
          env: { SECRET_TOKEN: 'super-secret-value-12345' },
        }),
      ],
      redactor: new Redactor(),
    });
    const status = await mcp.connectAll();
    expect(status[0]?.state).toBe('error');
    expect(status[0]?.error).not.toContain('super-secret-value-12345');
  });

  it('redacts configured secrets from tool results and call errors', async () => {
    const secret = 'super-secret-value-12345';
    const mcp = manager({
      servers: [stdioConfig('fake', { env: { SECRET_TOKEN: secret } })],
      redactor: new Redactor(),
    });
    await mcp.connectAll();
    const echoed = await mcp.callTool('fake', 'echo', { text: secret });
    expect(echoed.text).not.toContain(secret);
    expect(echoed.text).toContain('[REDACTED]');
    const failure = await mcp.callTool('fake', secret, {}).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).not.toContain(secret);
    expect((failure as Error).message).toContain('[REDACTED]');
  });

  it('reports disabled servers and refuses calls to them', async () => {
    const mcp = manager({ servers: [stdioConfig('off', { enabled: false })] });
    const statuses = await mcp.connectAll();
    expect(statuses[0]).toMatchObject({ name: 'off', enabled: false, state: 'disconnected' });
    await expect(mcp.callTool('off', 'echo', {})).rejects.toThrow('disabled');
  });

  it('connects over streamable HTTP with headers', async () => {
    let authorization = '';
    const httpServer = http.createServer((request, response) => {
      if (request.method !== 'POST') {
        response.writeHead(405).end();
        return;
      }
      authorization = String(request.headers.authorization ?? '');
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        const message = JSON.parse(body) as { id?: number; method?: string; params?: Record<string, unknown> };
        if (message.id === undefined) {
          response.writeHead(202).end();
          return;
        }
        const reply = (result: unknown): void => {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
        };
        if (message.method === 'initialize') {
          reply({
            protocolVersion: (message.params?.protocolVersion as string | undefined) ?? '2025-11-25',
            capabilities: { tools: {} },
            serverInfo: { name: 'fake-http', version: '1.0.0' },
          });
          return;
        }
        if (message.method === 'tools/list') {
          reply({
            tools: [
              {
                name: 'status',
                description: 'Get status',
                inputSchema: { type: 'object', properties: {} },
              },
            ],
          });
          return;
        }
        if (message.method === 'tools/call') {
          reply({ content: [{ type: 'text', text: 'status:ok' }] });
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: -32601, message: 'unknown method' },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    servers.push(httpServer);
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    const config: McpServerConfig = {
      name: 'remote',
      source: 'user',
      enabled: true,
      timeoutMs: 2_000,
      readOnlyTools: ['status'],
      transport: 'http',
      url: `http://127.0.0.1:${address.port}/mcp`,
      headers: { Authorization: 'Bearer test-token' },
    };
    const mcp = manager({ servers: [config] });
    const statuses = await mcp.connectAll();
    expect(statuses[0]).toMatchObject({ name: 'remote', state: 'connected', toolCount: 1 });
    expect(authorization).toBe('Bearer test-token');
    const outcome = await mcp.callTool('remote', 'status', {});
    expect(outcome).toMatchObject({ ok: true, text: 'status:ok' });
  });

  it('reconnects after reset', async () => {
    const mcp = manager({ servers: [stdioConfig()] });
    await mcp.connectAll();
    expect(mcp.tools()).toHaveLength(4);
    await mcp.reset();
    expect(mcp.tools()).toEqual([]);
    const statuses = await mcp.connectAll();
    expect(statuses[0]?.state).toBe('connected');
    expect(mcp.tools()).toHaveLength(4);
  });
});
