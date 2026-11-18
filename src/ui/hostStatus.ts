import type { HostView } from '../core/types.js';
import type { ThemePalette } from './theme.js';

/** Status glyph and color used by the sidebar and host pickers. */
export function hostStatusStyle(
  theme: ThemePalette,
  status: HostView['status'],
): { icon: string; color: string } {
  if (status === 'connected') return { icon: '●', color: theme.success };
  if (status === 'connecting') return { icon: '◐', color: theme.warning };
  if (status === 'reconnecting') return { icon: '◌', color: theme.warning };
  if (status === 'auth-failed' || status === 'error') return { icon: '✗', color: theme.error };
  return { icon: '○', color: theme.faint };
}
