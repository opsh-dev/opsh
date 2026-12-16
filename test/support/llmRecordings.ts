import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LlmModelConfig, LlmProviderKind } from '../../src/llm/config.js';
import { createProvider } from '../../src/llm/providers.js';
import type { LLMRequest, LLMResponse } from '../../src/llm/types.js';

export interface LlmRecording {
  provider: LlmProviderKind;
  model: LlmModelConfig;
  request: LLMRequest;
  /** SSE payloads: JSON objects or raw strings. */
  sse: unknown[];
  expected: {
    content: LLMResponse['content'];
    stopReason: string | null;
    usage?: LLMResponse['usage'];
  };
}

const FIXTURE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures/llm',
);

export async function loadRecording(name: string): Promise<LlmRecording> {
  return JSON.parse(await fs.readFile(path.join(FIXTURE_DIR, name), 'utf8')) as LlmRecording;
}

function baseUrlFor(provider: LlmProviderKind, port: number): string {
  if (provider === 'gemini') return `http://127.0.0.1:${port}/v1beta`;
  return `http://127.0.0.1:${port}/v1`;
}

/** Replay one recorded SSE exchange through the real provider implementation. */
export async function replayRecording(recording: LlmRecording): Promise<LLMResponse> {
  const body = recording.sse
    .map((entry) => `data: ${typeof entry === 'string' ? entry : JSON.stringify(entry)}\n\n`)
    .join('');
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`${body}data: [DONE]\n\n`);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const apiKeyEnv = recording.model.apiKeyEnv ?? 'OPSH_TEST_RECORDED_KEY';
  const previous = process.env[apiKeyEnv];
  process.env[apiKeyEnv] = 'recorded-test-key';
  try {
    const provider = createProvider({
      ...recording.model,
      provider: recording.provider,
      baseURL: baseUrlFor(recording.provider, port),
      apiKeyEnv,
      requestTimeoutMs: 5_000,
      streamIdleTimeoutMs: 2_000,
    });
    return await provider.stream(recording.request, () => undefined);
  } finally {
    if (previous === undefined) delete process.env[apiKeyEnv];
    else process.env[apiKeyEnv] = previous;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
