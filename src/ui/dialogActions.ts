import { GLYPHS } from './design.js';

export type DialogActionTone = 'default' | 'danger';

/** One clickable footer action. `onTrigger` is omitted for read-only hints. */
export interface DialogAction {
  label: string;
  key?: string;
  tone?: DialogActionTone;
  disabled?: boolean;
  onTrigger?: () => void;
}

export interface DialogActionGroups {
  secondary?: DialogAction[];
  primary?: DialogAction[];
}

export function actionText(action: DialogAction): string {
  return action.key ? `${action.label} ${action.key}` : action.label;
}

export function actionsText(actions: readonly DialogAction[] | undefined): string {
  return (actions ?? []).map(actionText).join(GLYPHS.separator);
}

/**
 * Keep the primary action visible. Secondary actions are dropped from the end
 * as the dialog narrows, matching the old footer-hint behavior without showing
 * navigation keys.
 */
export function fitDialogActions(
  groups: DialogActionGroups,
  contentWidth: number,
): DialogActionGroups {
  const secondary = [...(groups.secondary ?? [])];
  const primary = [...(groups.primary ?? [])];
  const width = (): number => {
    const left = actionsText(secondary).length;
    const right = actionsText(primary).length;
    if (left === 0) return right;
    if (right === 0) return left;
    return left + GLYPHS.separator.length + right;
  };
  while (secondary.length > 0 && width() > contentWidth) secondary.pop();
  return {
    ...(secondary.length > 0 ? { secondary } : {}),
    ...(primary.length > 0 ? { primary } : {}),
  };
}

/** Width used when sizing a menu around its footer actions. */
export function dialogActionsWidth(groups: DialogActionGroups): number {
  const left = actionsText(groups.secondary).length;
  const right = actionsText(groups.primary).length;
  if (left === 0) return right;
  if (right === 0) return left;
  return left + GLYPHS.separator.length + right;
}
