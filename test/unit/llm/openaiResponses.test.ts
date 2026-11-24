import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { OpenAIResponsesProvider } from '../../../src/llm/openaiResponses.js';
import { LLMError } from '../../../src/llm/http.js';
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
  delete process.env.OPSH_TEST_RESPONSES_KEY;
  if (!server) return;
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
  reasoningEffort: 'high',
};

function model(baseURL: string): LlmModelConfig {
  return {
    id: 'responses',
    provider: 'openai-responses',
    model: 'gpt-5',
    baseURL,
    apiKeyEnv: 'OPSH_TEST_RESPONSES_KEY',
  };
}

describe('OpenAI Responses provider', () => {
  it('maps the request and streams text, reasoning, and function calls', async () => {
    process.env.OPSH_TEST_RESPONSES_KEY = 'sk-test';
    let received: Record<string, unknown> | undefined;
    const baseURL = await startServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received = JSON.parse(body) as Record<string, unknown>;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const events = [
          { type: 'response.output_text.delta', delta: 'Checking ' },
          { type: 'response.reasoning_summary_text.delta', delta: 'Plan the check.' },
          {
            type: 'response.output_item.done',
            item: {
              type: 'function_call',
              call_id: 'call_1',
              name: 'run_command',
              arguments: '{"hosts":["web-01"],"command":"df -h"}',
            },
          },
          {
            type: 'response.completed',
            response: {
              status: 'completed',
              usage: {
                input_tokens: 12,
                output_tokens: 4,
                input_tokens_details: { cached_tokens: 2 },
                output_tokens_details: { reasoning_tokens: 1 },
              },
            },
          },
        ];
        for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`);
        res.end();
      });
    });

    const provider = new OpenAIResponsesProvider(model(baseURL));
    const text: string[] = [];
    const thinking: string[] = [];
    const response = await provider.stream(request, (event) => {
      if (event.type === 'text-delta') text.push(event.text);
      else thinking.push(event.text);
    });

    expect(text.join('')).toBe('Checking ');
    expect(thinking.join('')).toBe('Plan the check.');
    expect(response.content).toEqual([
      { type: 'text', text: 'Checking ' },
      { type: 'thinking', thinking: 'Plan the check.', signature: '' },
      {
        type: 'tool_use',
        id: 'call_1',
        name: 'run_command',
        input: { hosts: ['web-01'], command: 'df -h' },
      },
    ]);
    expect(response.usage).toEqual({
      inputTokens: 12,
      outputTokens: 4,
      cacheReadTokens: 2,
      reasoningTokens: 1,
    });
    expect(response.stopReason).toBe('completed');

    const body = received!;
    expect(body.instructions).toBe('be careful');
    expect(body.max_output_tokens).toBe(128);
    expect(body.reasoning).toEqual({ effort: 'high' });
    expect(body.stream).toBe(true);
    expect((body.input as Array<Record<string, unknown>>)[0]).toEqual({
      role: 'user',
      content: 'check disk',
    });
    expect((body.tools as Array<Record<string, unknown>>)[0]).toMatchObject({
      type: 'function',
      name: 'run_command',
    });
  });

  it('reads a non-streaming JSON response', async () => {
    process.env.OPSH_TEST_RESPONSES_KEY = 'sk-test';
    const baseURL = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'completed',
          output: [
            { type: 'message', content: [{ type: 'output_text', text: 'Done.' }] },
            { type: 'function_call', call_id: 'call_2', name: 'summarize', arguments: '{}' },
          ],
          usage: { input_tokens: 5, output_tokens: 2 },
        }),
      );
    });
    const provider = new OpenAIResponsesProvider(model(baseURL));
    const response = await provider.stream({ ...request, reasoningEffort: undefined }, () => undefined);
    expect(response.content).toEqual([
      { type: 'text', text: 'Done.' },
      { type: 'tool_use', id: 'call_2', name: 'summarize', input: {} },
    ]);
    expect(response.usage).toEqual({ inputTokens: 5, outputTokens: 2 });
  });

  it('surfaces failed response events as LLM errors', async () => {
    process.env.OPSH_TEST_RESPONSES_KEY = 'sk-test';
    const baseURL = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        'data: {"type":"response.failed","error":{"message":"model overloaded"}}\n\n',
      );
    });
    const provider = new OpenAIResponsesProvider(model(baseURL));
    const error = await provider
      .stream(request, () => undefined)
      .catch((caught: unknown) => caught as Error);
    expect(error).toBeInstanceOf(LLMError);
    expect(error.message).toContain('model overloaded');
  });
});
