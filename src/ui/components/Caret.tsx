import React from 'react';
import type { CursorStyleOptions } from '@opentui/core';
import type { ResolvedTheme } from '../theme.js';
import { useTheme } from './ThemeProvider.js';

const BLINK_MS = 500;

/**
 * A solid block that blinks. Every native editor uses this shape so the
 * insertion point never depends on the caller.
 */
export const CARET_STYLE: CursorStyleOptions = { style: 'block', blinking: true };

/** The caret reads as text, so it follows `text.base` instead of the accent. */
export function caretColor(theme: ResolvedTheme): string {
  return theme.text.base;
}

/** Shared cursor and selection props for every native input and textarea. */
export function caretProps(theme: ResolvedTheme): {
  cursorColor: string;
  cursorStyle: CursorStyleOptions;
  selectionBg: string;
  selectionFg: string;
} {
  return {
    cursorColor: caretColor(theme),
    cursorStyle: CARET_STYLE,
    selectionBg: theme.hue.accent[200],
    selectionFg: theme.background.base,
  };
}

/**
 * A block caret for masked inputs that cannot use the native cursor. It blinks
 * while mounted; remount it with a key when the cursor moves so typing keeps
 * the caret solid. Its paint matches the native caret color.
 */
export function Caret(props: {
  char?: string;
}): React.ReactNode {
  const theme = useTheme();
  const [visible, setVisible] = React.useState(true);
  React.useEffect(() => {
    const id = setInterval(() => setVisible((value) => !value), BLINK_MS);
    return () => clearInterval(id);
  }, []);
  const char = props.char ?? ' ';
  return visible ? (
    <span bg={caretColor(theme)} fg={theme.background.base}>
      {char}
    </span>
  ) : (
    <span fg={theme.text.base}>{char}</span>
  );
}
