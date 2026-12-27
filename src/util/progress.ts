/** Human-readable byte count for progress output: `512 B`, `12.4 KB`, `5.1 MB`. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

/** Filled and empty cells for a fraction between 0 and 1. */
export function progressBar(fraction: number, width: number): string {
  const cells = Math.max(1, Math.round(width));
  const clamped = Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0;
  const filled = clamped >= 1 ? cells : Math.floor(clamped * cells);
  return `${'█'.repeat(filled)}${'░'.repeat(cells - filled)}`;
}

/** Integer percent between 0 and 100. */
export function percentOf(received: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  const fraction = Number.isFinite(received) ? received / total : 0;
  return Math.min(100, Math.max(0, Math.floor(fraction * 100)));
}

/** `412 MB of 1.0 GB, 40%`. */
export function describeProgress(done: number, total: number): string {
  return `${formatBytes(done)} of ${formatBytes(total)}, ${percentOf(done, total)}%`;
}
