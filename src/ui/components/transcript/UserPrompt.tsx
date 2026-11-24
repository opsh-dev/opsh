import React from 'react';
import { policyColor } from '../../theme.js';
import { promptLabel } from '../../format.js';
import type { TranscriptItem } from '../../transcript/types.js';
import { textAttributes } from '../style.js';
import { useTheme } from '../ThemeProvider.js';
import { Rail } from './primitives.js';

/** Left accent bar and subtle fill framing the operator's prompt. */
export function UserPrompt(props: { item: Extract<TranscriptItem, { kind: 'user' }> }): React.ReactNode {
  const theme = useTheme();
  const queued = props.item.queued === true;
  const color = queued
    ? theme.text.muted
    : props.item.mode
      ? policyColor(theme, props.item.mode)
      : theme.hue.accent[200];
  return (
    <Rail color={color} background={theme.background.raised.base}>
      <text attributes={textAttributes({ bold: true })}>
        <span fg={color}>{queued ? 'Queued' : promptLabel(props.item.mode)}</span>
      </text>
      <text wrapMode="word" fg={queued ? theme.text.muted : theme.text.base}>{props.item.text}</text>
    </Rail>
  );
}
