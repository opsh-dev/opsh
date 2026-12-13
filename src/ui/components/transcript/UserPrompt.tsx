import React from 'react';
import { policyColor } from '../../theme.js';
import { promptLabel } from '../../format.js';
import { SPACING } from '../../design.js';
import type { TranscriptItem } from '../../transcript/types.js';
import { textAttributes } from '../style.js';
import { useTheme } from '../ThemeProvider.js';
import { Rail } from './primitives.js';

/** Left accent bar and subtle fill framing the operator's prompt. */
export function UserPrompt(props: { item: Extract<TranscriptItem, { kind: 'user' }> }): React.ReactNode {
  const theme = useTheme();
  const [hovered, setHovered] = React.useState(false);
  const queued = props.item.queued === true;
  const color = queued
    ? theme.text.muted
    : props.item.mode
      ? policyColor(theme, props.item.mode)
      : theme.hue.accent[200];
  return (
    <Rail
      color={color}
      background={hovered ? theme.background.raised.high : theme.background.raised.base}
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
    >
      <text attributes={textAttributes({ bold: true })}>
        <span fg={color}>{queued ? 'Queued' : promptLabel(props.item.mode)}</span>
      </text>
      <text wrapMode="word" fg={queued ? theme.text.muted : theme.text.base}>{props.item.text}</text>
      {props.item.mentions && props.item.mentions.length > 0 ? (
        <box flexDirection="row" flexWrap="wrap" gap={SPACING.xs} paddingTop={SPACING.xs}>
          {props.item.mentions.map((mention) => (
            <text
              key={`${mention.type}:${mention.path}`}
              wrapMode="none"
              truncate
              fg={theme.text.base}
            >
              <span
                bg={theme.mode === 'light' ? theme.hue.accent[300] : theme.hue.accent[200]}
                fg={theme.background.raised.base}
                attributes={textAttributes({ bold: true })}
              >
                {mention.type === 'directory' ? ' dir ' : ' file '}
              </span>
              <span bg={theme.decrease(theme.background.raised.base)} fg={theme.text.muted}>
                {` ${mention.path} `}
              </span>
            </text>
          ))}
        </box>
      ) : null}
    </Rail>
  );
}
