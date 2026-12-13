import { describe, expect, it } from 'vitest';
import { runModelTurn } from '../../../src/agent/modelTurn.js';
import { ActivityRecorder } from '../../../src/agent/activity.js';
import { LLMError } from '../../../src/llm/errors.js';
import { policyFromConfig } from '../../../src/llm/retry.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { textResponse } from '../../support/mockProvider.js';
import type { AgentEvent } from '../../../src/agent/types.js';
import type { TaskContext } from '../../../src/agent/taskContext.js';
import type { LLMProvider, LLMRequest, LLMResponse, LLMStreamEvent } from '../../../src/llm/types.js';

class ScriptedProvider implements LLMProvider {
  readonly name = 'scripted';
  readonly model = 'scripted-model';
  calls = 0;

  constructor(
    private readonly script: Array<
      (onEvent: (event: LLMStreamEvent) => void) => LLMResponse | Promise<LLMResponse>
    >,
  ) {}

  async stream(
    _request: LLMRequest,
    onEvent: (event: LLMStreamEvent) => void,
  ): Promise<LLMResponse> {
    const next = this.script[this.calls++];
    if (!next) throw new Error('no scripted response');
    return next(onEvent);
  }
}

function fakeContext() {
  const state = { recovered: 0, calibrated: [] as Array<[number, number]> };
  const context = {
    messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }],
    measureRequest: () => 42,
    calibrate: (chars: number, tokens: number) => state.calibrated.push([chars, tokens]),
    recoverOverflow: async () => {
      state.recovered++;
      return true;
    },
  } as unknown as TaskContext;
  return { context, state };
}

function run(
  provider: LLMProvider,
  context: TaskContext,
  events: AgentEvent[] = [],
): Promise<Awaited<ReturnType<typeof runModelTurn>>> {
  return runModelTurn({
    provider,
    system: 'system',
    tools: [],
    maxTokens: 100,
    temperature: 0,
    signal: new AbortController().signal,
    policy: policyFromConfig(),
    redactor: new Redactor(),
    context,
    activity: new ActivityRecorder(),
    emit: (event) => events.push(event),
    onRetry: () => {},
  });
}

function overflow(): never {
  throw new LLMError('too long', {
    provider: 'scripted',
    model: 'scripted-model',
    kind: 'context_overflow',
  });
}

describe('runModelTurn', () => {
  it('compacts and retries an overflow that produced no output', async () => {
    const provider = new ScriptedProvider([overflow, () => textResponse('done')]);
    const { context, state } = fakeContext();
    const events: AgentEvent[] = [];

    const result = await run(provider, context, events);

    expect(result.text).toBe('done');
    expect(provider.calls).toBe(2);
    expect(state.recovered).toBe(1);
    expect(events.some((event) => event.type === 'notice')).toBe(true);
  });

  it('rethrows an overflow that already streamed output', async () => {
    const provider = new ScriptedProvider([
      (onEvent) => {
        onEvent({ type: 'text-delta', text: 'partial' });
        return overflow();
      },
    ]);
    const { context, state } = fakeContext();

    await expect(run(provider, context)).rejects.toThrow('too long');
    expect(provider.calls).toBe(1);
    expect(state.recovered).toBe(0);
  });

  it('calibrates the token estimate from the reported prompt size', async () => {
    const provider = new ScriptedProvider([() => textResponse('done')]);
    const { context, state } = fakeContext();

    await run(provider, context);

    expect(state.calibrated).toEqual([[42, 100]]);
  });

  it('returns redacted text and the final stop reason', async () => {
    const provider = new ScriptedProvider([() => textResponse('secret sk-abcdefghijklmnopqrstuvwxyz')]);
    const { context } = fakeContext();

    const result = await run(provider, context);

    expect(result.text).not.toContain('sk-abcdefghijklmnopqrstuvwxyz');
    expect(result.stopReason).toBe('end_turn');
    expect(result.streamedText).not.toContain('sk-abcdefghijklmnopqrstuvwxyz');
  });
});
