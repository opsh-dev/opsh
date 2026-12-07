import React from 'react';
import type { ScrollBoxRenderable } from '@opentui/core';
import {
  BORDER_STYLE,
  HINTS,
  SPACING,
  fitHints,
  overlayContentWidth,
} from '../design.js';
import { approvalDialogWidth } from '../interaction/approvalView.js';
import { wrappedWordLineCount } from '../input/promptText.js';
import type { BtwState } from '../state.js';
import { OverlayFrame } from './OverlayFrame.js';
import { useTheme } from './ThemeProvider.js';

/** A read-only side answer. It takes over the transcript pane like an approval. */
export function BtwDialog(props: {
  btw: BtwState;
  width: number;
  height: number;
  onScroll?: (offset: number) => void;
}): React.ReactNode {
  const theme = useTheme();
  const scrollRef = React.useRef<ScrollBoxRenderable>(null);
  const dialogWidth = approvalDialogWidth(props.width);
  const contentWidth = Math.max(10, overlayContentWidth(dialogWidth));
  const rows = Math.max(1, props.height - 8);

  React.useEffect(() => {
    scrollRef.current?.scrollTo(props.btw.scroll ?? 0);
  }, [props.btw.scroll]);

  const body =
    props.btw.status === 'error'
      ? `The side question failed:\n\n${props.btw.error ?? 'Unknown error'}`
      : props.btw.answer ||
        (props.btw.status === 'loading' || props.btw.status === 'streaming'
          ? 'Waiting for the model…'
          : '(No answer text returned.)');
  const totalLines = Math.max(1, wrappedWordLineCount(body, contentWidth));
  const position =
    totalLines > rows
      ? `Ln ${Math.min(totalLines, (props.btw.scroll ?? 0) + 1)}/${totalLines}`
      : undefined;

  return (
    <OverlayFrame
      title="/btw"
      subtitle={props.btw.question}
      hints={fitHints([HINTS.copy, HINTS.close, HINTS.page], contentWidth)}
      hintPrefix={position}
      width={dialogWidth}
      tone="accent"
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
            onChange: (position) => props.onScroll?.(Math.round(position)),
          }}
          horizontalScrollbarOptions={{ visible: false }}
        >
          <text wrapMode="word" width="100%" fg={theme.text.base}>
            {body}
          </text>
        </scrollbox>
      </box>
    </OverlayFrame>
  );
}
