import { formatBytes, percentOf, progressBar } from '../util/progress.js';
import type { UpgradeProgress, UpgradeStage } from '../update/upgrade.js';

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;
const DRAW_INTERVAL_MS = 90;

const STAGE_LABELS: Record<UpgradeStage, string> = {
  check: 'Checking for updates',
  download: 'Downloading opsh',
  verify: 'Verifying checksum',
  unpack: 'Extracting binary',
  replace: 'Installing',
  validate: 'Checking the new binary',
  npm: 'Running npm install',
};

export interface ProgressStream {
  write(chunk: string): unknown;
  isTTY?: boolean;
  columns?: number;
}

export interface UpgradeProgressOptions {
  stream?: ProgressStream;
  tty?: boolean;
  width?: number;
  /** Injectable for tests. */
  now?: () => number;
}

export interface UpgradeProgressReporter {
  update(progress: UpgradeProgress): void;
  /** Erase the current progress line, for example before a log line. */
  clear(): void;
  finish(): void;
}

/**
 * One-line terminal progress for `opsh upgrade`. Interactive terminals get an
 * in-place bar and spinner; redirected output gets one plain line per stage so
 * CI logs stay readable.
 */
export function createUpgradeProgress(options: UpgradeProgressOptions = {}): UpgradeProgressReporter {
  const stream = options.stream ?? process.stdout;
  const tty = options.tty ?? Boolean(stream.isTTY);
  if (!tty) return plainReporter(stream);

  const now = options.now ?? Date.now;
  const width = Math.max(24, Math.min(options.width ?? stream.columns ?? 80, 200));
  let stage: UpgradeStage | undefined;
  let received = 0;
  let total: number | undefined;
  let startedAt = now();
  let lastDrawAt = Number.NEGATIVE_INFINITY;
  let lastWidth = 0;
  let frame = 0;
  let timer: NodeJS.Timeout | undefined;
  let finished = false;

  const stopTimer = (): void => {
    if (!timer) return;
    clearInterval(timer);
    timer = undefined;
  };

  const clear = (): void => {
    if (lastWidth === 0) return;
    stream.write(`\r${' '.repeat(lastWidth)}\r`);
    lastWidth = 0;
  };

  const labelFor = (value: UpgradeStage): string =>
    value === 'download' && width < 60 ? 'Downloading' : STAGE_LABELS[value];

  const renderLine = (): string => {
    const value = stage!;
    const label = labelFor(value);
    const spinner = SPINNER_FRAMES[frame % SPINNER_FRAMES.length]!;

    if (value === 'download' && total !== undefined && total > 0) {
      const percent = percentOf(received, total);
      const bytes = `${formatBytes(received)}/${formatBytes(total)}`;
      const elapsed = Math.max(0, (now() - startedAt) / 1000);
      const speed = elapsed >= 0.5 && received > 0 ? `  ${formatBytes(received / elapsed)}/s` : '';
      const prefix = `${label}  ▕`;
      const suffix = `▏  ${percent}%  ${bytes}`;
      const available = width - 1 - prefix.length - suffix.length;
      let speedText = speed;
      let cells = Math.min(28, available - speedText.length);
      if (cells < 8) {
        speedText = '';
        cells = Math.min(28, available);
      }
      if (cells >= 8) {
        return `${prefix}${progressBar(received / total, cells)}${suffix}${speedText}`;
      }
      return `${spinner} ${label}...  ${percent}%  ${bytes}`;
    }

    if (value === 'download') {
      return `${spinner} ${label}...  ${formatBytes(received)}`;
    }
    return `${spinner} ${label}...`;
  };

  const draw = (force = false): void => {
    if (finished || stage === undefined) return;
    const at = now();
    if (!force && at - lastDrawAt < DRAW_INTERVAL_MS) return;
    lastDrawAt = at;
    const full = renderLine();
    const line = full.length > width - 1 ? full.slice(0, width - 1) : full;
    if (line.length >= lastWidth) {
      stream.write(`\r${line}`);
    } else {
      stream.write(`\r${line.padEnd(lastWidth)}`);
    }
    lastWidth = line.length;
  };

  const syncTimer = (): void => {
    const spinning = stage !== undefined && (stage !== 'download' || total === undefined);
    if (spinning && !timer) {
      timer = setInterval(() => {
        frame += 1;
        draw(true);
      }, DRAW_INTERVAL_MS);
      (timer as { unref?: () => void }).unref?.();
    } else if (!spinning) {
      stopTimer();
    }
  };

  return {
    update(progress) {
      if (finished) return;
      if (progress.stage !== stage) {
        stage = progress.stage;
        startedAt = now();
        received = 0;
        total = undefined;
        lastDrawAt = Number.NEGATIVE_INFINITY;
        frame = 0;
      }
      if (progress.stage === 'download') {
        if (progress.received !== undefined) received = Math.max(received, progress.received);
        if (progress.total !== undefined) total = progress.total;
      }
      syncTimer();
      draw(progress.stage === 'download' && total !== undefined && received >= total);
    },
    clear,
    finish() {
      if (finished) return;
      finished = true;
      stopTimer();
      clear();
    },
  };
}

function plainReporter(stream: ProgressStream): UpgradeProgressReporter {
  let last: UpgradeStage | undefined;
  return {
    update(progress) {
      if (progress.stage === last) return;
      last = progress.stage;
      stream.write(`${STAGE_LABELS[progress.stage]}...\n`);
    },
    clear() {},
    finish() {},
  };
}
