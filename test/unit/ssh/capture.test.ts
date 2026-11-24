import { describe, expect, it } from 'vitest';
import { CappedText } from '../../../src/ssh/capture.js';

describe('CappedText', () => {
  it('keeps short streams intact and reports no truncation', () => {
    const capture = new CappedText(1024);
    capture.append('hello ');
    capture.append('world');
    expect(capture.text).toBe('hello world');
    expect(capture.truncated).toBe(false);
    expect(capture.totalBytes).toBe(11);
  });

  it('keeps a head and tail and marks the omitted bytes', () => {
    const capture = new CappedText(50);
    capture.append(`${'A'.repeat(100)}${'B'.repeat(100)}`);
    expect(capture.truncated).toBe(true);
    expect(capture.totalBytes).toBe(200);
    expect(capture.text).toContain('150 bytes omitted');
    expect(capture.text).toContain('A');
    expect(capture.text).toContain('B');
    expect(capture.text.length).toBeLessThan(200);
  });

  it('does not split multibyte characters at the cap boundary', () => {
    const capture = new CappedText(10);
    capture.append('é'.repeat(100));
    expect(capture.truncated).toBe(true);
    expect(capture.text).not.toContain('\uFFFD');
  });

  it('bounds a stream delivered as many small chunks', () => {
    const capture = new CappedText(1024);
    for (let index = 0; index < 10_000; index++) capture.append('chunk ');
    expect(capture.truncated).toBe(true);
    expect(capture.totalBytes).toBe(60_000);
    expect(capture.text.length).toBeLessThan(1_200);
  });
});
