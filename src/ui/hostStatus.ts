import type { HostView } from '../core/types.js';
import { GLYPHS } from './design.js';
import type { ThemeTokens } from './theme.js';

export type HostOutputStatus =
  | 'running'
  | 'ok'
  | 'failed'
  | 'timeout'
  | 'skipped'
  | 'blocked';

/** Status glyph and color used by the sidebar, host preview, and host pickers. */
export function hostStatusStyle(
  theme: ThemeTokens,
  status: HostView['status'],
): { icon: string; color: string } {
  if (status === 'connected') return { icon: GLYPHS.connected, color: theme.status.success };
  if (status === 'connecting') return { icon: GLYPHS.connecting, color: theme.status.running };
  if (status === 'reconnecting') return { icon: GLYPHS.reconnecting, color: theme.status.running };
  if (status === 'auth-failed' || status === 'error') {
    return { icon: GLYPHS.failed, color: theme.status.error };
  }
  return { icon: GLYPHS.idle, color: theme.text.muted };
}

/** Result glyph and color for one host inside a tool/command output block. */
export function hostOutputStyle(
  theme: ThemeTokens,
  status: HostOutputStatus,
): { icon: string; color: string } {
  if (status === 'ok') return { icon: GLYPHS.connected, color: theme.status.success };
  if (status === 'running') return { icon: GLYPHS.connecting, color: theme.status.running };
  if (status === 'timeout') return { icon: GLYPHS.timeout, color: theme.status.warning };
  if (status === 'failed') return { icon: GLYPHS.failed, color: theme.status.error };
  if (status === 'blocked') return { icon: GLYPHS.blocked, color: theme.status.error };
  return { icon: GLYPHS.idle, color: theme.text.muted };
}
