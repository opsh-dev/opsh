import {
  GLYPHS,
  HINTS,
  OVERLAY,
  OVERLAY_CHROME_COLUMNS,
  hintText,
  type KeyHint,
} from './design.js';
import type { OverlayTone } from './theme.js';
import type { UpgradeDialogState } from './state.js';

export const UPGRADE_DIALOG_TITLE = 'opsh upgrade';

export function upgradeDialogBody(dialog: UpgradeDialogState): string {
  switch (dialog.phase) {
    case 'checking':
      return `Checking for updates${GLYPHS.ellipsis}`;
    case 'up-to-date':
      return `opsh ${dialog.current} is up to date.`;
    case 'available':
      return [
        `Current version   ${dialog.current}`,
        `New version       ${dialog.latest ?? 'unknown'}`,
        '',
        'Install now? opsh keeps running; restart it afterwards to use the new version.',
      ].join('\n');
    case 'installing':
      return dialog.latest
        ? `Installing opsh ${dialog.latest}${GLYPHS.ellipsis}`
        : `Installing${GLYPHS.ellipsis}`;
    case 'installed':
      return `opsh ${dialog.latest ?? dialog.current} installed.\n\nRestart opsh to use the new version.`;
    case 'error':
      return dialog.message ?? 'The update could not be completed.';
  }
}

export function upgradeDialogHints(dialog: UpgradeDialogState): KeyHint[] {
  if (dialog.phase === 'available') return [HINTS.install, HINTS.decline];
  if (dialog.phase === 'up-to-date' || dialog.phase === 'installed' || dialog.phase === 'error') {
    return [HINTS.close];
  }
  return [];
}

export function upgradeDialogTone(dialog: UpgradeDialogState): OverlayTone {
  switch (dialog.phase) {
    case 'error':
      return 'danger';
    case 'installed':
      return 'warning';
    case 'up-to-date':
      return 'info';
    default:
      return 'accent';
  }
}

/** Content-sized width, capped like a menu so short messages stay compact. */
export function upgradeDialogWidth(
  body: string,
  hints: readonly KeyHint[],
): number {
  const longest = Math.max(
    UPGRADE_DIALOG_TITLE.length,
    ...body.split('\n').map((line) => line.length),
    hintText(hints).length,
  );
  return Math.max(36, Math.min(OVERLAY.menuWidth, longest + OVERLAY_CHROME_COLUMNS));
}
