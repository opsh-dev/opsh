import {
  GLYPHS,
  OVERLAY,
  OVERLAY_CHROME_COLUMNS,
} from './design.js';
import { actionsText, type DialogAction } from './dialogActions.js';
import type { UpgradeDialogState } from './state.js';

export const UPGRADE_DIALOG_TITLE = 'opsh upgrade';

export type UpgradeActionId = 'install' | 'cancel' | 'close';

export interface UpgradeActionSpec {
  id: UpgradeActionId;
  label: string;
  key: string;
}

export interface UpgradeActionGroups {
  secondary?: UpgradeActionSpec[];
  primary?: UpgradeActionSpec[];
}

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

export function upgradeDialogActions(dialog: UpgradeDialogState): UpgradeActionGroups {
  if (dialog.phase === 'available') {
    return {
      secondary: [{ id: 'cancel', label: 'cancel', key: 'Esc' }],
      primary: [{ id: 'install', label: 'install', key: 'y' }],
    };
  }
  if (dialog.phase === 'up-to-date' || dialog.phase === 'installed' || dialog.phase === 'error') {
    return { primary: [{ id: 'close', label: 'close', key: 'Enter' }] };
  }
  return {};
}

function specsToActions(specs: readonly UpgradeActionSpec[] | undefined): DialogAction[] {
  return (specs ?? []).map((spec) => ({ label: spec.label, key: spec.key }));
}

/** Content-sized width, capped like a menu so short messages stay compact. */
export function upgradeDialogWidth(
  body: string,
  actions: UpgradeActionGroups,
): number {
  const footer = actionsText([
    ...specsToActions(actions.secondary),
    ...specsToActions(actions.primary),
  ]);
  const longest = Math.max(
    UPGRADE_DIALOG_TITLE.length,
    ...body.split('\n').map((line) => line.length),
    footer.length,
  );
  return Math.max(36, Math.min(OVERLAY.menuWidth, longest + OVERLAY_CHROME_COLUMNS));
}
