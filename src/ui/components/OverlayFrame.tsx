import React from 'react';
import type { MouseEvent as OpenTuiMouseEvent } from '@opentui/core';
import { BORDER_STYLE, SPACING, listCounter, type KeyHint } from '../design.js';
import { overlayToneColor, type OverlayTone } from '../theme.js';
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
  /** List position shown as `3/12` when no `headerRight` is given. */
  counter?: { index: number; total: number };
  /** Standard footer key hints. */
  hints?: readonly KeyHint[];
  /** Positional text shown before the key hints, such as a line range. */
  hintPrefix?: string;
  /** Optional custom row above the key hints (tabs, totals, warnings). */
  footer?: React.ReactNode;
  width: number;
  /** Semantic border tone; defaults to `neutral`. */
  tone?: OverlayTone;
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
  counter?: { index: number; total: number };
  hints?: readonly KeyHint[];
  hintPrefix?: string;
  footer?: React.ReactNode;
  width: number;
  tone?: OverlayTone;
  children: React.ReactNode;
  onMouseDown?: (event: OpenTuiMouseEvent) => void;
}): React.ReactNode {
  const theme = useTheme();
  const counter = props.counter
    ? listCounter(props.counter.index, props.counter.total)
    : '';
  const headerRight =
    props.headerRight ?? (counter ? <text fg={theme.text.faint}>{counter}</text> : null);
  return (
    <box
      width={props.width}
      flexDirection="column"
      borderStyle={BORDER_STYLE}
      borderColor={overlayToneColor(theme, props.tone ?? 'neutral')}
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
          marginRight={headerRight ? SPACING.xs : 0}
        >
          <text
            attributes={textAttributes({ bold: true })}
            fg={theme.text.base}
            wrapMode="none"
            truncate
          >
            {props.title}
          </text>
        </box>
        {headerRight ? <box flexShrink={0}>{headerRight}</box> : null}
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
