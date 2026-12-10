import React from 'react';
import type { ScrollBoxRenderable } from '@opentui/core';
import {
  BORDER_STYLE,
  GLYPHS,
  SPACING,
  fitHints,
  overlayContentWidth,
  type KeyHint,
} from '../design.js';
import { approvalDialogWidth } from '../interaction/approvalView.js';
import { wrappedWordLineCount } from '../input/promptText.js';
import type { OverlayTone } from '../theme.js';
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
  hints: readonly KeyHint[];
  tone?: OverlayTone;
  /** Override the standard report width for a compact dialog. */
  dialogWidth?: number;
}): React.ReactNode {
  const theme = useTheme();
  const scrollRef = React.useRef<ScrollBoxRenderable>(null);
  const dialogWidth = props.dialogWidth ?? approvalDialogWidth(props.width);
  const contentWidth = Math.max(10, overlayContentWidth(dialogWidth));
  const rows = Math.max(1, props.height - 8);
  const totalLines = Math.max(1, wrappedWordLineCount(props.body, contentWidth));
  const position =
    totalLines > rows
      ? `Ln ${Math.min(totalLines, (props.scroll ?? 0) + 1)}/${totalLines}`
      : undefined;

  React.useEffect(() => {
    scrollRef.current?.scrollTo(props.scroll ?? 0);
  }, [props.scroll]);

  return (
    <OverlayFrame
      title={props.title}
      subtitle={props.subtitle}
      hints={fitHints(props.hints, contentWidth)}
      hintPrefix={position}
      width={dialogWidth}
      tone={props.tone ?? 'accent'}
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
          <text wrapMode="word" width="100%" fg={theme.text.base}>
            {props.body || `${GLYPHS.ellipsis}`}
          </text>
        </scrollbox>
      </box>
    </OverlayFrame>
  );
}
