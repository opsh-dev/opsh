import React from 'react';
import { GLYPHS, hintText, type KeyHint } from '../design.js';
import { ThemeSurfaceProvider, useTheme } from './ThemeProvider.js';

/** One footer line with consistent key/label formatting. */
export function KeyHints(props: {
  hints: readonly KeyHint[];
  /** Optional positional information shown before the hints. */
  prefix?: string;
}): React.ReactNode {
  return (
    <ThemeSurfaceProvider surface="dialog.footer">
      <KeyHintsLine hints={props.hints} prefix={props.prefix} />
    </ThemeSurfaceProvider>
  );
}

function KeyHintsLine(props: {
  hints: readonly KeyHint[];
  prefix?: string;
}): React.ReactNode {
  const theme = useTheme();
  return (
    <text fg={theme.text.faint} wrapMode="none" truncate>
      {props.prefix ? <span>{props.prefix}</span> : null}
      {props.prefix && props.hints.length > 0 ? <span>{GLYPHS.separator}</span> : null}
      {props.hints.map((hint, index) => (
        <React.Fragment key={`${hint.keys}:${hint.label}`}>
          {index > 0 ? <span>{GLYPHS.separator}</span> : null}
          <span fg={theme.text.faint}>{hint.keys}</span>
          <span> {hint.label}</span>
        </React.Fragment>
      ))}
    </text>
  );
}

/** Convenience for callers that want one plain string. */
export function keyHintsText(hints: readonly KeyHint[]): string {
  return hintText(hints);
}
