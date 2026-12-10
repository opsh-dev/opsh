import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createUpgradeProgress,
  type ProgressStream,
} from '../../../src/cli/progress.js';

function fakeStream(tty: boolean, columns = 80): { stream: ProgressStream; writes: string[] } {
  const writes: string[] = [];
  return {
    writes,
    stream: {
      write(chunk: string) {
        writes.push(chunk);
        return true;
      },
      isTTY: tty,
      columns,
    },
  };
}

describe('upgrade progress reporter', () => {
  describe('redirected output', () => {
    it('prints one plain line per stage', () => {
      const { stream, writes } = fakeStream(false);
      const reporter = createUpgradeProgress({ stream, tty: false });
      reporter.update({ stage: 'check' });
      reporter.update({ stage: 'download', received: 10, total: 100 });
      reporter.update({ stage: 'download', received: 20, total: 100 });
      reporter.update({ stage: 'verify' });
      reporter.update({ stage: 'verify' });
      reporter.finish();
      expect(writes).toEqual([
        'Checking for updates...\n',
        'Downloading opsh...\n',
        'Verifying checksum...\n',
      ]);
    });
  });

  describe('interactive terminal', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('draws a download bar with percent and bytes', () => {
      let clock = 1000;
      const { stream, writes } = fakeStream(true);
      const reporter = createUpgradeProgress({ stream, tty: true, width: 80, now: () => clock });
      reporter.update({ stage: 'check' });
      clock += 200;
      reporter.update({ stage: 'download' });
      clock += 200;
      reporter.update({ stage: 'download', received: 6 * 1024 * 1024, total: 12 * 1024 * 1024 });
      reporter.finish();

      const output = writes.join('');
      expect(output).toContain('\r');
      expect(output).toContain('Downloading opsh');
      expect(output).toContain('█');
      expect(output).toContain('50%');
      expect(output).toContain('6.0 MB/12.0 MB');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('animates a spinner while the total is unknown', () => {
      const { stream, writes } = fakeStream(true);
      const reporter = createUpgradeProgress({ stream, tty: true, width: 80, now: () => 0 });
      reporter.update({ stage: 'check' });
      vi.advanceTimersByTime(200);
      const output = writes.join('');
      expect(output).toContain('⠋');
      expect(output).toContain('⠙');
      reporter.finish();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('clears the line before a log line without stopping updates', () => {
      let clock = 1000;
      const { stream, writes } = fakeStream(true);
      const reporter = createUpgradeProgress({ stream, tty: true, width: 80, now: () => clock });
      reporter.update({ stage: 'download', received: 10, total: 100 });
      reporter.clear();
      const before = writes.length;
      clock += 200;
      reporter.update({ stage: 'download', received: 50, total: 100 });
      expect(writes.length).toBeGreaterThan(before);
      reporter.finish();
    });

    it('forces the final 100% even within the throttle window', () => {
      let clock = 1000;
      const { stream, writes } = fakeStream(true);
      const reporter = createUpgradeProgress({ stream, tty: true, width: 80, now: () => clock });
      reporter.update({ stage: 'download', received: 0, total: 100 });
      clock += 10;
      reporter.update({ stage: 'download', received: 100, total: 100 });
      expect(writes.at(-1)).toContain('100%');
      reporter.finish();
    });
  });
});
