import React from 'react';
import { SPACING } from '../design.js';
import {
  fitDialogActions,
  type DialogAction,
  type DialogActionGroups,
} from '../dialogActions.js';
import { useTheme } from './ThemeProvider.js';

/**
 * The single footer for every dialog. Secondary actions sit on the left,
 * primary actions on the right. Actions are clickable and show their keyboard
 * key; plain hints without `onTrigger` remain read-only labels.
 */
export function DialogActions(props: {
  actions: DialogActionGroups;
  width: number;
}): React.ReactNode {
  const fitted = fitDialogActions(props.actions, props.width);
  const secondary = fitted.secondary ?? [];
  const primary = fitted.primary ?? [];
  if (secondary.length === 0 && primary.length === 0) return null;
  return (
    <box
      flexDirection="row"
      width="100%"
      justifyContent="space-between"
      flexShrink={0}
      minWidth={0}
    >
      <box flexDirection="row" gap={SPACING.sm} flexShrink={1} minWidth={0}>
        {secondary.map((action) => (
          <ActionButton
            key={`${action.label}:${action.key ?? ''}`}
            action={action}
            variant="secondary"
          />
        ))}
      </box>
      <box flexDirection="row" gap={SPACING.sm} flexShrink={0}>
        {primary.map((action) => (
          <ActionButton
            key={`${action.label}:${action.key ?? ''}`}
            action={action}
            variant="primary"
          />
        ))}
      </box>
    </box>
  );
}

function ActionButton(props: {
  action: DialogAction;
  variant: 'primary' | 'secondary';
}): React.ReactNode {
  const theme = useTheme();
  const [hovered, setHovered] = React.useState(false);
  const clickable = Boolean(props.action.onTrigger) && !props.action.disabled;
  const secondary = props.variant === 'secondary';
  const color = props.action.disabled
    ? theme.text.action.primary.disabled
    : props.action.tone === 'danger'
      ? theme.text.feedback.error.base
      : secondary
        ? hovered
          ? (theme.text.action.secondary.hovered ?? theme.text.base)
          : (theme.text.action.secondary.base ?? theme.text.muted)
        : theme.text.base;
  const keyColor = props.action.disabled
    ? theme.text.action.primary.disabled
    : props.action.tone === 'danger'
      ? theme.text.feedback.error.base
      : theme.text.faint;
  const background =
    hovered && clickable
      ? props.variant === 'primary'
        ? theme.background.action.primary.hovered
        : (theme.background.action.secondary.hovered ?? theme.background.raised.high)
      : undefined;
  return (
    <box
      paddingX={SPACING.xs}
      flexShrink={0}
      backgroundColor={background}
      onMouseDown={(event) => {
        event.stopPropagation();
      }}
      onMouseOver={() => {
        if (clickable) setHovered(true);
      }}
      onMouseOut={() => setHovered(false)}
      onMouseUp={(event) => {
        event.stopPropagation();
        if (!clickable) return;
        event.preventDefault();
        props.action.onTrigger?.();
      }}
    >
      <text selectable={false} wrapMode="none" truncate>
        <span fg={color}>{props.action.label}</span>
        {props.action.key ? <span fg={keyColor}> {props.action.key}</span> : null}
      </text>
    </box>
  );
}
