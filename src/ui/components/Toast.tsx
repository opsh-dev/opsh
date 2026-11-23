import React from 'react';
import { BORDER_STYLE, GLYPHS, SPACING } from '../design.js';
import type { ToastState } from '../state.js';
import { toneColor } from '../theme.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

function toneIcon(tone: ToastState['tone']): string {
  if (tone === 'error') return GLYPHS.failed;
  if (tone === 'warn') return GLYPHS.warning;
  if (tone === 'success') return GLYPHS.success;
  return GLYPHS.notice;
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
      zIndex={30}
      maxWidth={Math.max(12, props.maxWidth)}
      borderStyle={BORDER_STYLE}
      borderColor={color}
      backgroundColor={theme.background.raised.base}
      paddingX={SPACING.xs}
      flexShrink={0}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <text wrapMode="none" truncate>
        <span attributes={textAttributes({ bold: true })} fg={color}>
          {toneIcon(props.toast.tone)}{' '}
        </span>
        <span fg={theme.text.base}>{props.toast.text}</span>
      </text>
    </box>
  );
});
