import type { Tone } from '../util/tone.js';

export type { Tone };

const STATUS_LABELS: Record<string, string> = {
  ok: 'OK',
  'auth-failed': 'Auth failed',
  'read-only': 'Read only',
};

/** Turn a machine status such as `awaiting-approval` into readable text. */
export function formatStatus(status: string): string {
  const known = STATUS_LABELS[status];
  if (known) return known;
  const words = status.replace(/[-_]+/g, ' ').trim();
  if (!words) return 'Unknown';
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Label for an operator prompt: the recorded mode when there is one, otherwise `You`. */
export function promptLabel(mode?: 'plan' | 'build'): string {
  return mode ? formatStatus(mode) : 'You';
}

/** Compact token count for the status bar. */
export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

/** `12.3k tok (23%)` for the context bar; the percentage is omitted if unknown. */
export function formatContextUsage(tokens: number, contextWindow: number): string {
  const safeTokens = Math.max(0, Math.round(tokens));
  const base = `${formatTokens(safeTokens)} tok`;
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return base;
  const percent = Math.min(100, Math.max(0, (safeTokens / contextWindow) * 100));
  if (percent === 0) return `${base} (0%)`;
  if (percent < 0.1) return `${base} (<0.1%)`;
  if (percent < 10) return `${base} (${percent.toFixed(1)}%)`;
  return `${base} (${Math.round(percent)}%)`;
}

const TONE_RANK: Record<Tone, number> = { info: 0, success: 1, warn: 2, error: 3 };

/**
 * Transcript tones describe severity, not command category: info is neutral
 * output, a displayed state, or a no-op; success is a requested state change
 * that completed; warn is a partial/degraded result or a condition that needs
 * attention; error is a failure. Commands that emit several messages keep the
 * strongest tone so a failure never looks like a success.
 */
export function strongerTone(current: Tone, next: Tone): Tone {
  return TONE_RANK[next] > TONE_RANK[current] ? next : current;
}

/** Map a status to the transcript tone used for its badge. */
export function statusTone(status: string): Tone {
  if (status === 'ok' || status === 'approved' || status === 'completed') return 'success';
  if (status === 'running' || status === 'pending' || status === 'draft') return 'warn';
  if (status === 'skipped' || status === 'blocked' || status === 'cancelled') return 'info';
  return 'error';
}

/** Human-readable elapsed time for a command result. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  if (minutes < 60) return `${minutes}m ${String(rest).padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
}

export function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}
