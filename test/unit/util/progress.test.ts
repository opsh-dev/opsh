import { describe, expect, it } from 'vitest';
import { formatBytes, percentOf, progressBar } from '../../../src/util/progress.js';

describe('formatBytes', () => {
  it('formats byte counts with binary units', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(6 * 1024 * 1024)).toBe('6.0 MB');
    expect(formatBytes(1.5 * 1024 * 1024 * 1024)).toBe('1.5 GB');
    expect(formatBytes(Number.NaN)).toBe('0 B');
  });
});

describe('progressBar', () => {
  it('fills cells proportionally and clamps the bounds', () => {
    expect(progressBar(0.5, 10)).toBe('█████░░░░░');
    expect(progressBar(0, 4)).toBe('░░░░');
    expect(progressBar(1, 4)).toBe('████');
    expect(progressBar(-1, 4)).toBe('░░░░');
    expect(progressBar(2, 4)).toBe('████');
  });
});

describe('percentOf', () => {
  it('returns an integer percentage clamped to 0..100', () => {
    expect(percentOf(50, 100)).toBe(50);
    expect(percentOf(999, 1000)).toBe(99);
    expect(percentOf(120, 100)).toBe(100);
    expect(percentOf(10, 0)).toBe(0);
  });
});
