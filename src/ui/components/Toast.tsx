import React from 'react';
import type { ToastState } from '../state.js';
import type { ThemePalette } from '../theme.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

function toneColor(theme: ThemePalette, tone: ToastState['tone']): string {
  if (tone === 'error') return theme.error;
  if (tone === 'warn') return theme.warning;
  if (tone === 'success') return theme.success;
  return theme.info;
}

function toneIcon(tone: ToastState['tone']): string {
  if (tone === 'error') return '✗';
  if (tone === 'warn') return '!';
  if (tone === 'success') return '✓';
  return '•';
}

/** Transient top-right notification. It never touches transcript state. */
export const Toast = React.memo(function Toast(props: {
  toast: ToastState;
  maxWidth: number;
}): React.ReactNode {
  const theme = useTheme();
  const color = toneColor(theme, props.toast.tone);
  return (
    <box
      position="absolute"
      top={2}
      right={1}
      maxWidth={Math.max(12, props.maxWidth)}
      borderStyle="single"
      borderColor={color}
      backgroundColor={theme.panel}
      paddingX={1}
      flexShrink={0}
    >
      <text wrapMode="none" truncate>
        <span attributes={textAttributes({ bold: true })} fg={color}>
          {toneIcon(props.toast.tone)}{' '}
        </span>
        <span fg={theme.text}>{props.toast.text}</span>
      </text>
    </box>
  );
});
