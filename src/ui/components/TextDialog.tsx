import React from 'react';
import type { ScrollBoxRenderable, SyntaxStyle } from '@opentui/core';
import {
  BORDER_STYLE,
  GLYPHS,
  SPACING,
  TEXT_PANEL_CHROME_COLUMNS,
  overlayContentWidth,
} from '../design.js';
import type { DialogActionGroups } from '../dialogActions.js';
import { approvalDialogWidth } from '../interaction/approvalView.js';
import { wrappedWordLineCount } from '../input/promptText.js';
import { OverlayFrame } from './OverlayFrame.js';
import { useTheme } from './ThemeProvider.js';

/** Scrollable read-only text panel shared by `/btw`, `/context`, and `/audit`. */
export function TextDialog(props: {
  title: string;
  subtitle?: string;
  body: string;
  width: number;
  height: number;
  scroll?: number;
  onScroll?: (offset: number) => void;
  actions?: DialogActionGroups;
  onClose?: () => void;
  closeLabel?: string;
  /** Render the body as OpenTUI Markdown instead of plain text. */
  format?: 'text' | 'markdown';
  /** Markdown stream in progress. */
  streaming?: boolean;
  syntaxStyle?: SyntaxStyle;
  /** Override the standard report width for a compact dialog. */
  dialogWidth?: number;
}): React.ReactNode {
  const theme = useTheme();
  const scrollRef = React.useRef<ScrollBoxRenderable>(null);
  const dialogWidth = props.dialogWidth ?? approvalDialogWidth(props.width);
  const contentWidth = Math.max(10, overlayContentWidth(dialogWidth) - TEXT_PANEL_CHROME_COLUMNS);
  const totalLines = Math.max(1, wrappedWordLineCount(props.body, contentWidth));
  const maxRows = Math.max(1, props.height - 8);
  const rows = Math.min(maxRows, totalLines);

  React.useEffect(() => {
    scrollRef.current?.scrollTo(props.scroll ?? 0);
  }, [props.scroll]);

  return (
    <OverlayFrame
      title={props.title}
      subtitle={props.subtitle}
      actions={props.actions}
      onClose={props.onClose}
      closeLabel={props.closeLabel}
      width={dialogWidth}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <box
        borderStyle={BORDER_STYLE}
        borderColor={theme.background.raised.high}
        paddingX={SPACING.xs}
        height={rows + 2}
        overflow="hidden"
      >
        <scrollbox
          ref={scrollRef}
          height={rows}
          scrollY
          verticalScrollbarOptions={{
            visible: false,
            onChange: (offset) => props.onScroll?.(Math.round(offset)),
          }}
          horizontalScrollbarOptions={{ visible: false }}
        >
          {props.format === 'markdown' && props.syntaxStyle ? (
            <markdown
              content={props.body}
              syntaxStyle={props.syntaxStyle}
              streaming={props.streaming}
              conceal
            />
          ) : (
            <text wrapMode="word" width="100%" fg={theme.text.base}>
              {props.body || `${GLYPHS.ellipsis}`}
            </text>
          )}
        </scrollbox>
      </box>
    </OverlayFrame>
  );
}
