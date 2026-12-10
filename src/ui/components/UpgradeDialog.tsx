import React from 'react';
import type { DialogAction, DialogActionGroups } from '../dialogActions.js';
import type { UpgradeDialogState } from '../state.js';
import {
  UPGRADE_DIALOG_TITLE,
  upgradeDialogActions,
  upgradeDialogBody,
  upgradeDialogWidth,
  type UpgradeActionSpec,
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
  onInstall?: () => void;
  onCancel?: () => void;
  onClose?: () => void;
  onScroll?: (offset: number) => void;
}): React.ReactNode {
  const body = upgradeDialogBody(props.dialog);
  const specs = upgradeDialogActions(props.dialog);
  const wire = (spec: UpgradeActionSpec): DialogAction => ({
    label: spec.label,
    key: spec.key,
    onTrigger:
      spec.id === 'install'
        ? props.onInstall
        : spec.id === 'cancel'
          ? props.onCancel
          : props.onClose,
  });
  const actions: DialogActionGroups = {
    ...(specs.secondary ? { secondary: specs.secondary.map(wire) } : {}),
    ...(specs.primary ? { primary: specs.primary.map(wire) } : {}),
  };
  const close =
    props.dialog.phase === 'available'
      ? props.onCancel
      : props.dialog.phase === 'checking' || props.dialog.phase === 'installing'
        ? undefined
        : props.onClose;
  return (
    <TextDialog
      title={UPGRADE_DIALOG_TITLE}
      body={body}
      width={props.width}
      height={props.height}
      dialogWidth={upgradeDialogWidth(body, specs)}
      actions={actions}
      onClose={close}
      scroll={props.dialog.scroll}
      onScroll={props.onScroll}
    />
  );
}
