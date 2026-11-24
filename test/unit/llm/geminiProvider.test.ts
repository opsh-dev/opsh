import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { GeminiProvider } from '../../../src/llm/gemini.js';
import type { LLMRequest } from '../../../src/llm/types.js';
import type { LlmModelConfig } from '../../../src/llm/config.js';

let server: http.Server | undefined;

async function startServer(handler: http.RequestListener): Promise<string> {
  server = http.createServer(handler);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}/v1beta`;
}

afterEach(async () => {
  delete process.env.OPSH_TEST_GEMINI_KEY;
  if (!server) return;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = undefined;
});

const request: LLMRequest = {
  system: 'be careful',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'check disk' }] }],
  tools: [
    {
      name: 'run_command',
      description: 'run a command',
      input_schema: {
        type: 'object',
        properties: {
          hosts: { type: 'array', items: { type: 'string' } },
          command: { type: 'string' },
        },
        required: ['hosts', 'command'],
        additionalProperties: false,
      },
    },
  ],
  maxTokens: 128,
  temperature: 0,
  reasoningEffort: 'high',
};

function model(baseURL: string, patch: Partial<LlmModelConfig> = {}): LlmModelConfig {
  return {
    id: 'gemini',
    provider: 'gemini',
    model: 'gemini-2.5-pro',
    baseURL,
    apiKeyEnv: 'OPSH_TEST_GEMINI_KEY',
    ...patch,
  };
}

describe('Gemini provider', () => {
  it('maps the request and streams text, thinking, and tool calls', async () => {
    process.env.OPSH_TEST_GEMINI_KEY = 'gemini-test-key';
    let received: Record<string, unknown> | undefined;
    let apiKeyHeader: string | undefined;
    let requestUrl: string | undefined;
    const baseURL = await startServer((req, res) => {
      requestUrl = req.url;
      apiKeyHeader = req.headers['x-goog-api-key'] as string | undefined;
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received = JSON.parse(body) as Record<string, unknown>;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const chunks = [
          {
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'Plan the check. ', thought: true, thoughtSignature: 'sig-1' }],
                },
              },
            ],
          },
          { candidates: [{ content: { parts: [{ text: 'Checking ' }] } }] },
          {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      functionCall: {
                        name: 'run_command',
                        args: { hosts: ['web-01'], command: 'df -h' },
                      },
                    },
                  ],
                },
                finishReason: 'STOP',
              },
            ],
            usageMetadata: {
              promptTokenCount: 20,
              candidatesTokenCount: 7,
              thoughtsTokenCount: 3,
              cachedContentTokenCount: 5,
            },
          },
        ];
        for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        res.end();
      });
    });

    const provider = new GeminiProvider(model(baseURL));
    const text: string[] = [];
    const thinking: string[] = [];
    const response = await provider.stream(request, (event) => {
      if (event.type === 'text-delta') text.push(event.text);
      else thinking.push(event.text);
    });

    expect(requestUrl).toContain('/models/gemini-2.5-pro:streamGenerateContent?alt=sse');
    expect(apiKeyHeader).toBe('gemini-test-key');
    expect(text.join('')).toBe('Checking ');
    expect(thinking.join('')).toBe('Plan the check. ');
    expect(response.content).toEqual([
      { type: 'text', text: 'Checking ' },
      { type: 'thinking', thinking: 'Plan the check. ', signature: 'sig-1' },
      {
        type: 'tool_use',
        id: 'call_0',
        name: 'run_command',
        input: { hosts: ['web-01'], command: 'df -h' },
      },
    ]);
    expect(response.usage).toEqual({
      inputTokens: 20,
      outputTokens: 10,
      cacheReadTokens: 5,
      reasoningTokens: 3,
    });
    expect(response.stopReason).toBe('STOP');

    const body = received!;
    expect((body.systemInstruction as { parts: Array<{ text: string }> }).parts[0]?.text).toBe(
      'be careful',
    );
    const contents = body.contents as Array<{ role: string; parts: unknown[] }>;
    expect(contents[0]).toMatchObject({ role: 'user', parts: [{ text: 'check disk' }] });
    const declarations = (body.tools as Array<{ functionDeclarations: Array<Record<string, unknown>> }>)[0]
      ?.functionDeclarations;
    expect(declarations?.[0]).toMatchObject({ name: 'run_command' });
    expect(declarations?.[0]).not.toHaveProperty('additionalProperties');
    expect((body.generationConfig as { thinkingConfig: { thinkingBudget: number } }).thinkingConfig)
      .toEqual({ includeThoughts: true, thinkingBudget: 8192 });
  });

  it('maps tool results back by tool name', async () => {
    process.env.OPSH_TEST_GEMINI_KEY = 'gemini-test-key';
    let received: Record<string, unknown> | undefined;
    const baseURL = await startServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received = JSON.parse(body) as Record<string, unknown>;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end('data: {"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}]}\n\n');
      });
    });
    const provider = new GeminiProvider(model(baseURL));
    await provider.stream(
      {
        ...request,
        messages: [
          {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 'call_1', name: 'run_command', input: { command: 'df' } }],
          },
          {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'disk ok' }],
          },
        ],
      },
      () => undefined,
    );
    const contents = received!.contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
    expect(contents[1]).toEqual({
      role: 'user',
      parts: [
        {
          functionResponse: {
            name: 'run_command',
            response: { result: 'disk ok' },
          },
        },
      ],
    });
  });

  it('classifies a rate-limit error frame inside a 200 SSE stream', async () => {
    process.env.OPSH_TEST_GEMINI_KEY = 'gemini-test-key';
    const baseURL = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        `data: ${JSON.stringify({
          error: {
            code: 429,
            message: 'Too Many Requests',
            status: 'RESOURCE_EXHAUSTED',
          },
        })}\n\n`,
      );
    });
    const provider = new GeminiProvider(model(baseURL));
    const error = await provider
      .stream(request, () => undefined)
      .catch((caught: unknown) => caught as { kind?: string; status?: number; message: string });
    expect(error.kind).toBe('rate_limit');
    expect(error.status).toBe(429);
    expect(error.message).toContain('Too Many Requests');
  });

  it('cancels a stream that stops sending data', async () => {
    process.env.OPSH_TEST_GEMINI_KEY = 'gemini-test-key';
    const baseURL = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"candidates":[]}\n\n');
      // Keep the connection open without sending further chunks.
    });
    const provider = new GeminiProvider(
      model(baseURL, { streamIdleTimeoutMs: 100, requestTimeoutMs: 5_000 }),
    );
    const started = Date.now();
    const error = await provider
      .stream(request, () => undefined)
      .catch((caught: unknown) => caught as { kind?: string; message: string });
    expect(error.kind).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('bounds a keepalive-only stream with the total request timeout', async () => {
    process.env.OPSH_TEST_GEMINI_KEY = 'gemini-test-key';
    const baseURL = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const timer = setInterval(() => res.write('data: {"candidates":[]}\n\n'), 20);
      res.on('close', () => clearInterval(timer));
    });
    const provider = new GeminiProvider(
      model(baseURL, { streamIdleTimeoutMs: 1_000, requestTimeoutMs: 300 }),
    );
    const started = Date.now();
    const error = await provider
      .stream(request, () => undefined)
      .catch((caught: unknown) => caught as { kind?: string; message: string });
    expect(error.kind).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
