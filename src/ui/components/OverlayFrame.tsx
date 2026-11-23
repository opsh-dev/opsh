import React from 'react';
import type { MouseEvent as OpenTuiMouseEvent } from '@opentui/core';
import { BORDER_STYLE, SPACING, type KeyHint } from '../design.js';
import { KeyHints } from './KeyHints.js';
import { textAttributes } from './style.js';
import { ThemeSurfaceProvider, useTheme } from './ThemeProvider.js';

/**
 * One frame for every floating menu, picker, workspace, and modal.
 *
 * Structure is fixed: title row, optional context/subtitle row, body, optional
 * custom footer row, then the standardized key-hint bar. Callers own the body
 * and the width/height budget; they must not re-create the border chrome.
 */
export function OverlayFrame(props: {
  title: React.ReactNode;
  /** Context, breadcrumb, or one-line description below the title. */
  subtitle?: React.ReactNode;
  /** Counter, badge, or status aligned to the right of the title. */
  headerRight?: React.ReactNode;
  /** Standard footer key hints. */
  hints?: readonly KeyHint[];
  /** Positional text shown before the key hints, such as a line range. */
  hintPrefix?: string;
  /** Optional custom row above the key hints (tabs, totals, warnings). */
  footer?: React.ReactNode;
  width: number;
  borderColor?: string;
  titleColor?: string;
  children: React.ReactNode;
  onMouseDown?: (event: OpenTuiMouseEvent) => void;
}): React.ReactNode {
  return (
    <ThemeSurfaceProvider surface="dialog">
      <OverlayFrameBody {...props} />
    </ThemeSurfaceProvider>
  );
}

function OverlayFrameBody(props: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  headerRight?: React.ReactNode;
  hints?: readonly KeyHint[];
  hintPrefix?: string;
  footer?: React.ReactNode;
  width: number;
  borderColor?: string;
  titleColor?: string;
  children: React.ReactNode;
  onMouseDown?: (event: OpenTuiMouseEvent) => void;
}): React.ReactNode {
  const theme = useTheme();
  return (
    <box
      width={props.width}
      flexDirection="column"
      borderStyle={BORDER_STYLE}
      borderColor={props.borderColor ?? theme.border.base}
      backgroundColor={theme.background.base}
      paddingX={SPACING.xs}
      flexShrink={0}
      onMouseDown={props.onMouseDown}
    >
      <box flexDirection="row" justifyContent="space-between" minWidth={0}>
        <box
          flexGrow={1}
          flexShrink={1}
          minWidth={0}
          marginRight={props.headerRight ? SPACING.xs : 0}
        >
          <text
            attributes={textAttributes({ bold: true })}
            fg={props.titleColor ?? theme.text.base}
            wrapMode="none"
            truncate
          >
            {props.title}
          </text>
        </box>
        {props.headerRight ? (
          <box flexShrink={0}>{props.headerRight}</box>
        ) : null}
      </box>
      {props.subtitle ? (
        <text fg={theme.text.faint} wrapMode="none" truncate>
          {props.subtitle}
        </text>
      ) : null}
      {props.children}
      {props.footer ?? null}
      {props.hints && props.hints.length > 0 ? (
        <KeyHints hints={props.hints} prefix={props.hintPrefix} />
      ) : null}
    </box>
  );
}
