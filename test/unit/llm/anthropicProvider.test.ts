import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  AnthropicProvider,
  anthropicUsageOf,
  buildAnthropicMessages,
  buildAnthropicSystem,
  buildAnthropicTools,
} from '../../../src/llm/anthropic.js';
import type { LLMRequest } from '../../../src/llm/types.js';
import type { LlmModelConfig } from '../../../src/llm/config.js';

let server: http.Server | undefined;

afterEach(async () => {
  delete process.env.OPSH_TEST_ANTHROPIC_KEY;
  if (!server) return;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = undefined;
});

function model(baseURL: string): LlmModelConfig {
  return {
    id: 'claude',
    provider: 'anthropic',
    model: 'claude-test',
    baseURL,
    apiKeyEnv: 'OPSH_TEST_ANTHROPIC_KEY',
    requestTimeoutMs: 5_000,
    streamIdleTimeoutMs: 100,
  };
}

const request: LLMRequest = {
  system: 'be careful',
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'check disk' }] },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'checking' },
        { type: 'tool_use', id: 'call_1', name: 'run_command', input: { command: 'df -h' } },
      ],
    },
    {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'ok' }],
    },
  ],
  tools: [
    {
      name: 'run_command',
      description: 'run',
      input_schema: { type: 'object', properties: { command: { type: 'string' } } },
    },
  ],
  maxTokens: 128,
};

describe('Anthropic prompt caching', () => {
  it('adds a cache breakpoint to the system prompt', () => {
    expect(buildAnthropicSystem('be careful', true)).toEqual([
      { type: 'text', text: 'be careful', cache_control: { type: 'ephemeral' } },
    ]);
    expect(buildAnthropicSystem('be careful', false)).toBe('be careful');
  });

  it('caches the last tool definition', () => {
    const tools = buildAnthropicTools(request, true);
    expect(tools[0]).toMatchObject({ name: 'run_command', cache_control: { type: 'ephemeral' } });
    expect(buildAnthropicTools(request, false)[0]).not.toHaveProperty('cache_control');
  });

  it('caches the newest message block', () => {
    const messages = buildAnthropicMessages(request.messages, true);
    expect(messages[messages.length - 1]?.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'call_1',
        content: 'ok',
        cache_control: { type: 'ephemeral' },
      },
    ]);
    const uncached = buildAnthropicMessages(request.messages, false);
    expect(uncached[uncached.length - 1]?.content).toEqual([
      { type: 'tool_result', tool_use_id: 'call_1', content: 'ok' },
    ]);
  });

  it('normalizes cache tokens into total input usage', () => {
    expect(
      anthropicUsageOf({
        input_tokens: 10,
        output_tokens: 5,
        cache_read_input_tokens: 2,
        cache_creation_input_tokens: 3,
      } as never),
    ).toEqual({
      inputTokens: 15,
      outputTokens: 5,
      cacheReadTokens: 2,
      cacheWriteTokens: 3,
    });
  });

  it('does not duplicate /v1 when the base URL includes it', async () => {
    process.env.OPSH_TEST_ANTHROPIC_KEY = 'anthropic-test-key';
    let requestPath: string | undefined;
    server = http.createServer((req, res) => {
      requestPath = req.url;
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'nope' } }));
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    const provider = new AnthropicProvider(model(`http://127.0.0.1:${address.port}/anthropic/v1`));
    await provider.stream(request, () => undefined).catch(() => undefined);
    expect(requestPath).toBe('/anthropic/v1/messages');
  });

  it('cancels a stream that stalls after response headers', async () => {
    process.env.OPSH_TEST_ANTHROPIC_KEY = 'anthropic-test-key';
    server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      // Keep the connection open without sending a body.
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    const provider = new AnthropicProvider(model(`http://127.0.0.1:${address.port}`));
    const started = Date.now();
    const error = await provider
      .stream(request, () => undefined)
      .catch((caught: unknown) => caught as { kind?: string; message: string });
    expect(error.kind).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
