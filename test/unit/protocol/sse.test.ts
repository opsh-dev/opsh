import { describe, expect, it } from 'vitest';
import { SseDecoder, SseError, encodeSse } from '../../../src/protocol/sse.js';

describe('server-sent events', () => {
  it('encodes an event with an id and data', () => {
    expect(encodeSse({ event: 'event', id: '3', data: { seq: 3 } })).toBe(
      'id: 3\nevent: event\ndata: {"seq":3}\n\n',
    );
  });

  it('splits frames across arbitrary chunk boundaries', () => {
    const decoder = new SseDecoder();
    const text =
      encodeSse({ event: 'event', id: '1', data: { a: 1 } }) +
      ': comment\n\n' +
      encodeSse({ event: 'notice', data: { text: 'hi' } });
    const values = [];
    for (let i = 0; i < text.length; i += 3) values.push(...decoder.push(text.slice(i, i + 3)));
    expect(values).toEqual([
      { event: 'event', id: '1', data: { a: 1 } },
      { event: 'notice', data: { text: 'hi' } },
    ]);
  });

  it('joins multiple data lines and accepts CRLF', () => {
    const decoder = new SseDecoder();
    expect(decoder.push('event: notice\r\ndata: {"text":\r\ndata: "hi"}\r\n\r\n')).toEqual([
      { event: 'notice', data: { text: 'hi' } },
    ]);
  });

  it('rejects invalid JSON and oversized frames', () => {
    expect(() => new SseDecoder().push('event: event\ndata: nope\n\n')).toThrow(SseError);
    const small = new SseDecoder(8);
    expect(() => small.push('data: 123456789\n\n')).toThrow(/larger than/);
  });
});
