import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { OpenAICompatibleProvider } from '../../../src/llm/openai.js';
import { policyFromConfig, runModelCall } from '../../../src/llm/retry.js';
import type { LLMRequest } from '../../../src/llm/types.js';
import type { LlmModelConfig } from '../../../src/llm/config.js';

let server: http.Server | undefined;

async function startServer(handler: http.RequestListener): Promise<string> {
  server = http.createServer(handler);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}/v1`;
}

afterEach(async () => {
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
        properties: { hosts: { type: 'array' }, command: { type: 'string' } },
        required: ['hosts', 'command'],
      },
    },
  ],
  maxTokens: 128,
  temperature: 0,
};

function model(baseURL: string, patch: Partial<LlmModelConfig> = {}): LlmModelConfig {
  return {
    id: 'local',
    provider: 'openai-compatible',
    model: 'test-model',
    baseURL,
    ...patch,
  };
}

describe('OpenAI-compatible provider', () => {
  it('streams text and accumulates tool calls', async () => {
    let received: Record<string, unknown> | undefined;
    const baseURL = await startServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received = JSON.parse(body) as Record<string, unknown>;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const chunks = [
          { choices: [{ delta: { content: 'Checking ' } }] },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'call_abc', type: 'function', function: { name: 'run_command', arguments: '{"hosts":' } },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, function: { arguments: '["web-01"],"command":"df -h"}' } }],
                },
              },
            ],
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
          { usage: { prompt_tokens: 22, completion_tokens: 8 } },
        ];
        for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });

    const provider = new OpenAICompatibleProvider(model(baseURL));
    const deltas: string[] = [];
    const response = await provider.stream(request, (event) => {
      if (event.type === 'text-delta') deltas.push(event.text);
    });
    expect(deltas.join('')).toBe('Checking ');
    expect(response.usage).toEqual({ inputTokens: 22, outputTokens: 8 });
    expect(response.stopReason).toBe('tool_calls');
    expect(response.content).toEqual([
      { type: 'text', text: 'Checking ' },
      {
        type: 'tool_use',
        id: 'call_abc',
        name: 'run_command',
        input: { hosts: ['web-01'], command: 'df -h' },
      },
    ]);
    expect(received?.model).toBe('test-model');
    expect(received?.stream).toBe(true);
    expect(received?.max_tokens).toBe(128);
    expect(received?.reasoning_effort).toBeUndefined();
    expect((received?.tools as unknown[]).length).toBe(1);
  });

  it('streams reasoning_content as thinking deltas', async () => {
    const baseURL = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunks = [
        { choices: [{ delta: { reasoning_content: 'Check the target first. ' } }] },
        { choices: [{ delta: { reasoning_content: 'Then run df.' } }] },
        { choices: [{ delta: { content: 'Checking disk.' }, finish_reason: 'stop' }] },
        { usage: { prompt_tokens: 10, completion_tokens: 6 } },
      ];
      for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });

    const provider = new OpenAICompatibleProvider(model(baseURL));
    const thinking: string[] = [];
    const text: string[] = [];
    const response = await provider.stream(request, (event) => {
      if (event.type === 'thinking-delta') thinking.push(event.text);
      else if (event.type === 'text-delta') text.push(event.text);
    });

    expect(thinking.join('')).toBe('Check the target first. Then run df.');
    expect(text.join('')).toBe('Checking disk.');
    expect(response.content).toEqual([{ type: 'text', text: 'Checking disk.' }]);
  });

  it('emits thinking deltas from non-streaming reasoning fields', async () => {
    const baseURL = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: { content: 'Done.', reasoning_content: 'Reasoned first.' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 4, completion_tokens: 2 },
        }),
      );
    });

    const provider = new OpenAICompatibleProvider(model(baseURL));
    const thinking: string[] = [];
    await provider.stream(request, (event) => {
      if (event.type === 'thinking-delta') thinking.push(event.text);
    });

    expect(thinking.join('')).toBe('Reasoned first.');
  });

  it('sends reasoning_effort when the request sets one', async () => {
    let received: Record<string, unknown> | undefined;
    const baseURL = await startServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received = JSON.parse(body) as Record<string, unknown>;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      });
    });
    const provider = new OpenAICompatibleProvider(model(baseURL));
    await provider.stream({ ...request, reasoningEffort: 'high' }, () => undefined);
    expect(received?.reasoning_effort).toBe('high');
  });

  it('does not send an Authorization header to a local endpoint without a key', async () => {
    let authorization: string | undefined = 'unset';
    const baseURL = await startServer((_req, res) => {
      authorization = _req.headers.authorization;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    });
    const provider = new OpenAICompatibleProvider(model(baseURL));
    const response = await provider.stream(request, () => undefined);
    expect(authorization).toBeUndefined();
    expect(response.content).toEqual([{ type: 'text', text: 'ok' }]);
  });

  it('uses an environment API key for known providers and never includes it in errors', async () => {
    let authorization: string | undefined;
    const baseURL = await startServer((req, res) => {
      authorization = req.headers.authorization;
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{"error":"bad key"}');
    });
    process.env.OPSH_TEST_OPENAI_KEY = 'sk-test-secret-value';
    const provider = new OpenAICompatibleProvider(
      model(baseURL, { provider: 'openai', apiKeyEnv: 'OPSH_TEST_OPENAI_KEY' }),
    );
    const error = await provider.stream(request, () => undefined).catch((caught: unknown) => caught as Error);
    expect(error.message).toMatch(/HTTP 401/);
    expect(error.message).not.toContain('sk-test-secret-value');
    expect(authorization).toBe('Bearer sk-test-secret-value');
    delete process.env.OPSH_TEST_OPENAI_KEY;
  });

  it('fails clearly when a required API key environment variable is missing', () => {
    expect(
      () =>
        new OpenAICompatibleProvider(
          model('http://127.0.0.1:1/v1', { provider: 'openai', apiKeyEnv: 'OPSH_MISSING_KEY' }),
        ),
    ).toThrow(/OPSH_MISSING_KEY/);
  });

  it('retries transient HTTP failures', async () => {
    let calls = 0;
    const baseURL = await startServer((_req, res) => {
      calls++;
      if (calls < 3) {
        res.writeHead(429, { 'retry-after': '0' });
        res.end('busy');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    });
    const provider = new OpenAICompatibleProvider(
      model(baseURL, { maxRetries: 2, retryBaseDelayMs: 0 }),
    );
    const response = await runModelCall({
      provider,
      request,
      policy: policyFromConfig({
        maxRetries: 2,
        baseDelayMs: 0,
        maxDelayMs: 1,
        maxElapsedMs: 10_000,
      }),
      onEvent: () => undefined,
    });
    expect(calls).toBe(3);
    expect(response.content).toEqual([{ type: 'text', text: 'ok' }]);
  });

  it('accepts bare JSON lines, object tool arguments, and usage details', async () => {
    const baseURL = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunks = [
        { choices: [{ delta: { content: 'ok' } }] },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_obj',
                    function: {
                      name: 'run_command',
                      arguments: { hosts: ['web-01'], command: 'df -h' },
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        },
        {
          usage: {
            prompt_tokens: 20,
            completion_tokens: 5,
            prompt_tokens_details: { cached_tokens: 8 },
            completion_tokens_details: { reasoning_tokens: 2 },
            cost: 0.001,
          },
        },
      ];
      res.end(chunks.map((chunk) => `${JSON.stringify(chunk)}\n`).join(''));
    });
    const provider = new OpenAICompatibleProvider(model(baseURL));
    const response = await provider.stream(request, () => undefined);
    expect(response.content).toEqual([
      { type: 'text', text: 'ok' },
      {
        type: 'tool_use',
        id: 'call_obj',
        name: 'run_command',
        input: { hosts: ['web-01'], command: 'df -h' },
      },
    ]);
    expect(response.usage).toEqual({
      inputTokens: 20,
      outputTokens: 5,
      cacheReadTokens: 8,
      reasoningTokens: 2,
      costUsd: 0.001,
    });
  });

  it('classifies error frames inside a 200 SSE stream', async () => {
    const baseURL = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        `data: ${JSON.stringify({
          error: { message: 'Too Many Requests', type: 'rate_limit_exceeded', code: 429 },
        })}\n\n`,
      );
    });
    const provider = new OpenAICompatibleProvider(model(baseURL));
    const error = await provider
      .stream(request, () => undefined)
      .catch((caught: unknown) => caught as { kind?: string; status?: number; message: string });
    expect(error.kind).toBe('rate_limit');
    expect(error.status).toBe(429);
    expect(error.message).toContain('Too Many Requests');
  });

  it('requires a baseURL for custom models', () => {
    expect(
      () => new OpenAICompatibleProvider({ id: 'local', provider: 'openai-compatible', model: 'x' }),
    ).toThrow(/baseURL/);
  });
});
