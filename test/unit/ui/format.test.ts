import { describe, expect, it } from 'vitest';
import {
  countLabel,
  formatDuration,
  formatContextUsage,
  formatStatus,
  formatTokens,
  promptLabel,
  statusTone,
} from '../../../src/ui/format.js';

describe('TUI formatting', () => {
  it('formats durations for humans', () => {
    expect(formatDuration(0)).toBe('0ms');
    expect(formatDuration(320)).toBe('320ms');
    expect(formatDuration(1250)).toBe('1.3s');
    expect(formatDuration(12_000)).toBe('12s');
    expect(formatDuration(65_000)).toBe('1m 05s');
    expect(formatDuration(3_725_000)).toBe('1h 02m');
  });

  it('formats status labels', () => {
    expect(formatStatus('ok')).toBe('OK');
    expect(formatStatus('awaiting-approval')).toBe('Awaiting approval');
    expect(formatStatus('auth-failed')).toBe('Auth failed');
  });

  it('labels operator prompts by mode', () => {
    expect(promptLabel('plan')).toBe('Plan');
    expect(promptLabel('build')).toBe('Build');
    expect(promptLabel()).toBe('You');
  });

  it('formats token counts compactly', () => {
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(999)).toBe('999');
    expect(formatTokens(1_000)).toBe('1.0k');
    expect(formatTokens(12_345)).toBe('12.3k');
    expect(formatTokens(1_250_000)).toBe('1.3M');
  });

  it('formats context usage with a percentage when the window is known', () => {
    expect(formatContextUsage(12_345, 200_000)).toBe('12.3k tok (6.2%)');
    expect(formatContextUsage(0, 0)).toBe('0 tok');
    expect(formatContextUsage(5_000, 8_000)).toBe('5.0k tok (63%)');
    expect(formatContextUsage(9_000, 8_000)).toBe('9.0k tok (100%)');
    expect(formatContextUsage(4_251, 1_048_576)).toBe('4.3k tok (0.4%)');
    expect(formatContextUsage(100, 1_048_576)).toBe('100 tok (<0.1%)');
  });

  it('maps statuses to tones', () => {
    expect(statusTone('ok')).toBe('success');
    expect(statusTone('running')).toBe('warn');
    expect(statusTone('skipped')).toBe('info');
    expect(statusTone('failed')).toBe('error');
  });

  it('pluralizes counts', () => {
    expect(countLabel(1, 'line')).toBe('1 line');
    expect(countLabel(2, 'line')).toBe('2 lines');
  });
});
