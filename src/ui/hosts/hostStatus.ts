import type { HostView } from '../../core/types.js';
import { GLYPHS } from '../design.js';
import { runningColor, type ResolvedTheme } from '../theme.js';

export type HostOutputStatus =
  | 'running'
  | 'ok'
  | 'failed'
  | 'timeout'
  | 'skipped'
  | 'blocked';

/** Status glyph and color used by the sidebar, host preview, and host pickers. */
export function hostStatusStyle(
  theme: ResolvedTheme,
  status: HostView['status'],
): { icon: string; color: string } {
  if (status === 'connected') return { icon: GLYPHS.connected, color: theme.text.feedback.success.base };
  if (status === 'connecting') return { icon: GLYPHS.connecting, color: runningColor(theme) };
  if (status === 'reconnecting') return { icon: GLYPHS.reconnecting, color: runningColor(theme) };
  if (status === 'auth-failed' || status === 'error') {
    return { icon: GLYPHS.failed, color: theme.text.feedback.error.base };
  }
  return { icon: GLYPHS.idle, color: theme.text.faint };
}

/** Result glyph and color for one host inside a tool/command output block. */
export function hostOutputStyle(
  theme: ResolvedTheme,
  status: HostOutputStatus,
): { icon: string; color: string } {
  if (status === 'ok') return { icon: GLYPHS.connected, color: theme.text.feedback.success.base };
  if (status === 'running') return { icon: GLYPHS.connecting, color: runningColor(theme) };
  if (status === 'timeout') return { icon: GLYPHS.timeout, color: theme.text.feedback.warning.base };
  if (status === 'failed') return { icon: GLYPHS.failed, color: theme.text.feedback.error.base };
  if (status === 'blocked') return { icon: GLYPHS.blocked, color: theme.text.feedback.error.base };
  return { icon: GLYPHS.idle, color: theme.text.faint };
}
