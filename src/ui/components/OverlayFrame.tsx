import React from 'react';
import type { MouseEvent as OpenTuiMouseEvent } from '@opentui/core';
import { BORDER_STYLE, SPACING, overlayContentWidth } from '../design.js';
import type { DialogActionGroups } from '../dialogActions.js';
import { DialogActions } from './DialogActions.js';
import { textAttributes } from './style.js';
import { ThemeSurfaceProvider, useTheme } from './ThemeProvider.js';

/**
 * One frame for every floating menu, picker, workspace, and modal.
 *
 * Structure is fixed: title row, optional subtitle row, body, then an optional
 * action footer. Subtitles are for warnings and scope notes, never for
 * repeating the title. Callers own the body and the width/height budget; they
 * must not re-create the border chrome.
 */
export function OverlayFrame(props: {
  title: React.ReactNode;
  /** Warning or scope note below the title. */
  subtitle?: React.ReactNode;
  /** Badge or tabs aligned to the right of the title. */
  headerRight?: React.ReactNode;
  /** Clickable close affordance in the header. */
  onClose?: () => void;
  /** Label for the header close affordance; defaults to `esc`. */
  closeLabel?: string;
  /** Footer actions. Secondary actions sit left, primary actions right. */
  actions?: DialogActionGroups;
  width: number;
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
  onClose?: () => void;
  closeLabel?: string;
  actions?: DialogActionGroups;
  width: number;
  children: React.ReactNode;
  onMouseDown?: (event: OpenTuiMouseEvent) => void;
}): React.ReactNode {
  const theme = useTheme();
  const [closeHovered, setCloseHovered] = React.useState(false);
  const headerRight = props.headerRight;
  return (
    <box
      width={props.width}
      flexDirection="column"
      borderStyle={BORDER_STYLE}
      borderColor={theme.border.base}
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
          marginRight={headerRight || props.onClose ? SPACING.xs : 0}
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
        {props.onClose ? (
          <box
            flexShrink={0}
            marginLeft={SPACING.xs}
            paddingX={SPACING.xs}
            backgroundColor={closeHovered ? theme.background.raised.high : undefined}
            onMouseOver={() => setCloseHovered(true)}
            onMouseOut={() => setCloseHovered(false)}
            onMouseDown={(event) => {
              event.stopPropagation();
            }}
            onMouseUp={(event) => {
              event.stopPropagation();
              event.preventDefault();
              props.onClose?.();
            }}
          >
            <text selectable={false} fg={closeHovered ? theme.text.base : theme.text.muted}>
              {props.closeLabel ?? 'esc'}
            </text>
          </box>
        ) : null}
      </box>
      {props.subtitle ? (
        <text fg={theme.text.faint} wrapMode="none" truncate>
          {props.subtitle}
        </text>
      ) : null}
      {props.children}
      {props.actions ? (
        <DialogActions
          actions={props.actions}
          width={overlayContentWidth(props.width)}
        />
      ) : null}
    </box>
  );
}
