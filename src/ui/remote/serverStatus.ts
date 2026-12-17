import { GLYPHS } from '../design.js';
import type { ResolvedTheme } from '../theme.js';
import type { ServerStatus } from './types.js';

/** Header glyph, label, and color of the task server status. */
export function serverStatusStyle(
  theme: ResolvedTheme,
  status: ServerStatus,
): { icon: string; label: string; color: string } {
  const { success, warning, error } = theme.text.feedback;
  switch (status) {
    case 'private':
      return { icon: GLYPHS.idle, label: 'no daemon', color: theme.text.faint };
    case 'daemon':
      return { icon: GLYPHS.connected, label: 'daemon', color: success.base };
    case 'reconnecting':
      return { icon: GLYPHS.reconnecting, label: 'reconnecting', color: warning.base };
    case 'lost':
      return { icon: GLYPHS.idle, label: 'daemon lost', color: warning.base };
    case 'offline':
      return { icon: GLYPHS.failed, label: 'offline', color: error.base };
  }
}
