import { OPSH_VERSION } from '../config/defaults.js';
import { BREAKPOINTS, GLYPHS } from './design.js';
import type { UpdateState } from './state.js';

export interface VersionBadge {
  text: string;
  tone: 'muted' | 'warning';
}

/**
 * Version text for the header. Update states stay compact so the connection
 * count on the right is never pushed off the row.
 */
export function updateBadge(
  update: UpdateState | undefined,
  width: number,
): VersionBadge {
  const current = update?.current ?? OPSH_VERSION;
  const compact = width < BREAKPOINTS.compact;
  const latest = update?.latest;

  if (update?.status === 'installing') {
    return {
      text: compact || !latest
        ? `upgrading${GLYPHS.ellipsis}`
        : `upgrading v${latest}${GLYPHS.ellipsis}`,
      tone: 'warning',
    };
  }

  if (update?.status === 'installed' && latest) {
    return {
      text: compact
        ? `v${latest}${GLYPHS.separator}restart`
        : `v${current} ${GLYPHS.upgrade} v${latest}${GLYPHS.separator}restart`,
      tone: 'warning',
    };
  }

  if (update?.status === 'available' && latest) {
    return {
      text: compact
        ? `v${current} ${GLYPHS.moreUp}`
        : `v${current} ${GLYPHS.upgrade} v${latest}`,
      tone: 'warning',
    };
  }

  return { text: `v${current}`, tone: 'muted' };
}
