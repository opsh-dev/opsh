import {
  GLYPHS,
  OVERLAY,
  OVERLAY_CHROME_COLUMNS,
  TEXT_PANEL_CHROME_COLUMNS,
} from './design.js';
import { actionsText, type DialogAction } from './dialogActions.js';
import { formatBytes, percentOf, progressBar } from '../util/progress.js';
import type { UpgradeDialogState, UpgradeProgressState } from './state.js';

export const UPGRADE_DIALOG_TITLE = 'opsh upgrade';
const PROGRESS_BAR_WIDTH = 18;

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
      return installingBody(dialog);
    case 'installed':
      return [
        `opsh ${dialog.latest ?? dialog.current} installed.`,
        '',
        'Restart opsh to use the new version.',
        ...(dialog.daemonVersion
          ? ['', `The daemon still runs opsh ${dialog.daemonVersion}. Update it with:`, 'opsh daemon restart --wait']
          : []),
      ].join('\n');
    case 'error':
      return dialog.message ?? 'The update could not be completed.';
  }
}

function installingBody(dialog: UpgradeDialogState): string {
  const title = dialog.latest ? `Installing opsh ${dialog.latest}` : 'Installing opsh';
  return dialog.progress
    ? `${title}\n${progressLine(dialog.progress)}`
    : `${title}${GLYPHS.ellipsis}`;
}

const PROGRESS_LABELS: Record<Exclude<UpgradeProgressState['stage'], 'download'>, string> = {
  verify: 'Verifying checksum',
  unpack: 'Extracting binary',
  replace: 'Installing',
  validate: 'Checking the new binary',
  npm: 'Running npm install',
};

function progressLine(progress: UpgradeProgressState): string {
  if (progress.stage === 'download') {
    if (progress.total && progress.total > 0) {
      const received = progress.received ?? 0;
      const percent = percentOf(received, progress.total);
      const bar = progressBar(received / progress.total, PROGRESS_BAR_WIDTH);
      return `▕${bar}▏ ${percent}%  ${formatBytes(received)}/${formatBytes(progress.total)}`;
    }
    return `Downloading${GLYPHS.ellipsis}  ${formatBytes(progress.received ?? 0)}`;
  }
  return `${PROGRESS_LABELS[progress.stage]}${GLYPHS.ellipsis}`;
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
  return Math.max(36, Math.min(OVERLAY.menuWidth, longest + OVERLAY_CHROME_COLUMNS + TEXT_PANEL_CHROME_COLUMNS));
}
