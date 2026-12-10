import React from 'react';
import { overlayContentWidth } from '../design.js';
import { wrappedWordLineCount } from '../input/promptText.js';
import type { UpgradeDialogState } from '../state.js';
import {
  UPGRADE_DIALOG_TITLE,
  upgradeDialogBody,
  upgradeDialogHints,
  upgradeDialogTone,
  upgradeDialogWidth,
} from '../upgradeDialogView.js';
import { TextDialog } from './TextDialog.js';

/**
 * Compact, content-sized dialog for the whole `/upgrade` flow. It starts in
 * the checking state, grows only when the message needs it, and never takes
 * the full report height for a one-line result.
 */
export function UpgradeDialog(props: {
  dialog: UpgradeDialogState;
  width: number;
  height: number;
}): React.ReactNode {
  const body = upgradeDialogBody(props.dialog);
  const hints = upgradeDialogHints(props.dialog);
  const dialogWidth = upgradeDialogWidth(body, hints);
  const contentWidth = overlayContentWidth(dialogWidth);
  const lines = Math.max(1, wrappedWordLineCount(body, contentWidth));
  const maxRows = Math.max(1, props.height - 8);
  const rows = Math.min(maxRows, lines);
  return (
    <TextDialog
      title={UPGRADE_DIALOG_TITLE}
      body={body}
      width={props.width}
      height={rows + 8}
      dialogWidth={dialogWidth}
      hints={hints}
      tone={upgradeDialogTone(props.dialog)}
    />
  );
}
