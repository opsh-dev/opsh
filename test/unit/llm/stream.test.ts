import { describe, expect, it } from 'vitest';
import { parseSseLine, parseToolArguments } from '../../../src/llm/stream.js';

describe('LLM stream helpers', () => {
  it('parses tool arguments from objects, JSON strings, and malformed input', () => {
    expect(parseToolArguments({ command: 'uptime' })).toEqual({ command: 'uptime' });
    expect(parseToolArguments('{"hosts":["web"]}')).toEqual({ hosts: ['web'] });
    expect(parseToolArguments('')).toEqual({});
    expect(parseToolArguments('not json')).toEqual({ _raw_arguments: 'not json' });
    expect(parseToolArguments('[1,2]')).toEqual({});
  });

  it('parses SSE data lines, comments, events, and terminators', () => {
    expect(parseSseLine('data: {"a":1}')).toEqual({ kind: 'data', data: '{"a":1}' });
    expect(parseSseLine('data: [DONE]')).toEqual({ kind: 'done' });
    expect(parseSseLine(': keepalive')).toBeUndefined();
    expect(parseSseLine('event: message')).toBeUndefined();
    expect(parseSseLine('data: plain text')).toBeUndefined();
    expect(parseSseLine('data: plain text', { requireJsonObject: false })).toEqual({
      kind: 'data',
      data: 'plain text',
    });
    expect(parseSseLine('{"bare":true}')).toBeUndefined();
    expect(parseSseLine('{"bare":true}', { allowBareJson: true })).toEqual({
      kind: 'data',
      data: '{"bare":true}',
    });
  });
});
