import { describe, expect, it } from 'vitest';
import {
  CHECKPOINT_PREFIX,
  checkpointText,
  compactMessages,
  estimateMessagesChars,
  flattenForSummary,
  hasSummarizableContent,
  isCheckpointMessage,
  splitForSummaryByChars,
} from '../../../src/agent/compaction.js';
import type { LLMContentBlock, LLMMessage } from '../../../src/llm/types.js';

const user = (text: string): LLMMessage => ({
  role: 'user',
  content: [{ type: 'text', text }],
});

const assistant = (content: LLMContentBlock[]): LLMMessage => ({
  role: 'assistant',
  content,
});

const toolUse = (id: string, name: string, input: Record<string, unknown>): LLMContentBlock => ({
  type: 'tool_use',
  id,
  name,
  input,
});

const toolResult = (id: string, content: string): LLMContentBlock => ({
  type: 'tool_result',
  tool_use_id: id,
  content,
});

function commandExchange(id: string, output: string): LLMMessage[] {
  return [
    assistant([toolUse(id, 'run_command', { hosts: ['web-01'], command: 'uptime' })]),
    { role: 'user', content: [toolResult(id, output)] },
  ];
}

describe('compactMessages', () => {
  it('returns the same history when it already fits', () => {
    const messages = [user('check disk'), ...commandExchange('a', 'ok')];
    expect(compactMessages(messages, { maxChars: 10_000 })).toBe(messages);
  });

  it('shortens older output and keeps the newest result intact', () => {
    const messages = [
      user('check disk'),
      ...commandExchange('1', 'a'.repeat(5_000)),
      ...commandExchange('2', 'b'.repeat(5_000)),
      ...commandExchange('3', 'c'.repeat(5_000)),
    ];

    const compacted = compactMessages(messages, {
      maxChars: 8_000,
      keepRecentToolResults: 1,
      excerptChars: 1_000,
    });

    const results = compacted
      .flatMap((message) => message.content)
      .filter((block): block is Extract<LLMContentBlock, { type: 'tool_result' }> => block.type === 'tool_result');

    expect(results[2]?.content).toBe('c'.repeat(5_000));
    expect(results[0]?.content.length).toBeLessThan(5_000);
    expect(results[0]?.content).toContain('omitted');
    expect(estimateMessagesChars(compacted)).toBeLessThanOrEqual(8_000);
  });

  it('omits older output entirely when shortening is not enough', () => {
    const messages = [
      user('check disk'),
      ...commandExchange('1', 'a'.repeat(5_000)),
      ...commandExchange('2', 'b'.repeat(5_000)),
      ...commandExchange('3', 'c'.repeat(5_000)),
    ];

    const compacted = compactMessages(messages, {
      maxChars: 6_000,
      keepRecentToolResults: 1,
      excerptChars: 1_000,
    });

    const contents = compacted
      .flatMap((message) => message.content)
      .filter((block): block is Extract<LLMContentBlock, { type: 'tool_result' }> => block.type === 'tool_result')
      .map((block) => block.content);

    expect(contents[2]).toBe('c'.repeat(5_000));
    expect(contents[0]).toContain('tool output omitted');
    expect(contents[1]).toContain('tool output omitted');
    expect(estimateMessagesChars(compacted)).toBeLessThanOrEqual(6_000);
  });

  it('does not mutate the caller history', () => {
    const messages = [
      user('check disk'),
      ...commandExchange('1', 'a'.repeat(5_000)),
      ...commandExchange('2', 'b'.repeat(5_000)),
      ...commandExchange('3', 'c'.repeat(5_000)),
    ];
    const before = estimateMessagesChars(messages);

    compactMessages(messages, { maxChars: 3_000, keepRecentToolResults: 1 });

    expect(estimateMessagesChars(messages)).toBe(before);
  });

  it('stubs an old write_file body and keeps its path and hosts', () => {
    const content = 'x'.repeat(20_000);
    const messages = [
      user('update the config'),
      assistant([
        toolUse('write-1', 'write_file', {
          hosts: ['web-01'],
          path: '/etc/nginx/nginx.conf',
          content,
        }),
      ]),
      { role: 'user', content: [toolResult('write-1', 'written')] },
      assistant([{ type: 'text', text: 'Done.' }]),
      user('thanks'),
    ];

    const compacted = compactMessages(messages, { maxChars: 3_000 });
    const write = compacted[1]?.content.find(
      (block): block is Extract<LLMContentBlock, { type: 'tool_use' }> => block.type === 'tool_use',
    );

    expect(write?.input.path).toBe('/etc/nginx/nginx.conf');
    expect(write?.input.hosts).toEqual(['web-01']);
    expect(String(write?.input.content)).toContain('content omitted');
    expect(String(write?.input.content)).not.toBe(content);
    expect(estimateMessagesChars(compacted)).toBeLessThanOrEqual(3_000);
  });

  it('leaves the newest write_file body alone', () => {
    const content = 'y'.repeat(20_000);
    const messages = [
      user('update the config'),
      assistant([{ type: 'text', text: 'Working.' }]),
      user('go ahead'),
      assistant([
        toolUse('write-recent', 'write_file', {
          hosts: ['web-01'],
          path: '/etc/nginx/nginx.conf',
          content,
        }),
      ]),
    ];

    const compacted = compactMessages(messages, { maxChars: 3_000 });
    const write = compacted[3]?.content.find(
      (block): block is Extract<LLMContentBlock, { type: 'tool_use' }> => block.type === 'tool_use',
    );

    expect(write?.input.content).toBe(content);
  });

  it('never alters signed thinking blocks', () => {
    const thinking = 'z'.repeat(10_000);
    const messages = [
      user('think about it'),
      assistant([
        { type: 'thinking', thinking, signature: 'sig-1' },
        { type: 'text', text: 'A short answer.' },
      ]),
      user('next'),
      user('again'),
    ];

    const compacted = compactMessages(messages, { maxChars: 2_000 });
    const block = compacted[1]?.content.find(
      (item): item is Extract<LLMContentBlock, { type: 'thinking' }> => item.type === 'thinking',
    );

    expect(block?.thinking).toBe(thinking);
    expect(block?.signature).toBe('sig-1');
  });

  it('clips the opening prompt only when overflow recovery allows it', () => {
    const prompt = user('p'.repeat(10_000));
    expect(estimateMessagesChars(compactMessages([prompt], { maxChars: 2_000 }))).toBe(10_000);
    const clipped = compactMessages([prompt], { maxChars: 2_000, clipOpeningPrompt: true });
    expect(estimateMessagesChars(clipped)).toBeLessThanOrEqual(2_000);
    expect(clipped[0]?.content[0]?.type).toBe('text');
  });
});

describe('summary split', () => {
  it('keeps the newest assistant turn and its tool results together', () => {
    const messages = [
      user('check disk'),
      ...commandExchange('1', 'first'),
      ...commandExchange('2', 'second'),
    ];

    const split = splitForSummaryByChars(messages, 10);

    expect(split?.older).toHaveLength(3);
    expect(split?.tail).toHaveLength(2);
    expect(split?.tail[0]?.role).toBe('assistant');
    expect(split?.tail[1]?.content[0]?.type).toBe('tool_result');
  });

  it('keeps a larger recent tail within the character budget', () => {
    const messages = [
      user('check disk'),
      ...commandExchange('1', 'a'.repeat(1_000)),
      ...commandExchange('2', 'b'.repeat(1_000)),
      ...commandExchange('3', 'c'.repeat(1_000)),
    ];

    const split = splitForSummaryByChars(messages, 1_200);

    expect(split?.tail[0]?.role).toBe('assistant');
    expect(estimateMessagesChars(split!.tail)).toBeLessThanOrEqual(1_200);
    expect(split!.older.length).toBeLessThan(messages.length);
  });

  it('keeps the newest assistant turn even when it exceeds the budget', () => {
    const messages = [user('check disk'), ...commandExchange('1', 'x'.repeat(5_000))];

    const split = splitForSummaryByChars(messages, 10);

    expect(split?.tail).toHaveLength(2);
    expect(split?.tail[0]?.role).toBe('assistant');
  });

  it('returns no split before the first assistant turn', () => {
    expect(splitForSummaryByChars([user('check disk')], 10)).toBeUndefined();
  });

  it('recognizes and skips a checkpoint as the only older content', () => {
    const checkpoint: LLMMessage = {
      role: 'user',
      content: [{ type: 'text', text: checkpointText('## Goal\nCheck disk.') }],
    };
    const messages = [checkpoint, ...commandExchange('1', 'first')];

    expect(isCheckpointMessage(checkpoint)).toBe(true);
    expect(hasSummarizableContent([checkpoint])).toBe(false);
    expect(hasSummarizableContent(splitForSummaryByChars(messages, 10)!.older)).toBe(false);
  });

  it('rolls a checkpoint forward with the next older exchange', () => {
    const checkpoint: LLMMessage = {
      role: 'user',
      content: [{ type: 'text', text: checkpointText('## Goal\nCheck disk.') }],
    };
    const messages = [
      checkpoint,
      ...commandExchange('1', 'first'),
      ...commandExchange('2', 'second'),
    ];

    const split = splitForSummaryByChars(messages, 10)!;
    expect(split.older).toHaveLength(3);
    expect(hasSummarizableContent(split.older)).toBe(true);
    expect(split.tail[0]?.role).toBe('assistant');
  });

  it('reports the checkpoint marker', () => {
    expect(checkpointText('done')).toContain(CHECKPOINT_PREFIX);
  });

  it('flattens tool calls and results for a tools-free summary request', () => {
    const messages = [
      user('check disk'),
      ...commandExchange('call-1', 'filesystem output'),
      assistant([
        { type: 'thinking', thinking: 'private reasoning', signature: 'sig' },
        { type: 'text', text: 'Done.' },
      ]),
    ];

    const flattened = flattenForSummary(messages);
    const serialized = JSON.stringify(flattened);

    expect(serialized).toContain('[tool call run_command call-1]');
    expect(serialized).toContain('[tool result call-1]');
    expect(serialized).toContain('filesystem output');
    expect(serialized).not.toContain('private reasoning');
    expect(serialized).not.toContain('"tool_use"');
    expect(serialized).not.toContain('"tool_result"');
  });
});
