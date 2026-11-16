import React from 'react';
import { type RenderLine, type RenderSpan } from '../renderLine.js';
import { theme } from '../theme.js';
import { textAttributes } from './style.js';

function spanProps(span: RenderSpan): { fg?: string; attributes?: number } {
  const attributes = textAttributes({
    bold: span.bold,
    italic: span.italic,
    underline: span.underline,
    strikethrough: span.strikethrough,
    dimColor: span.dimColor,
  });
  return {
    ...(span.color ? { fg: span.color } : {}),
    ...(attributes ? { attributes } : {}),
  };
}

/** One pre-wrapped row. Memoized because cached blocks keep line identity. */
const TranscriptRow = React.memo(function TranscriptRow(props: {
  line: RenderLine;
}): React.ReactNode {
  return (
    <text
      height={1}
      wrapMode="none"
      truncate
      flexShrink={0}
      selectionBg={theme.accent}
      selectionFg={theme.background}
    >
      {props.line.spans.length
        ? props.line.spans.map((part, partIndex) => (
            <span key={partIndex} {...spanProps(part)}>
              {part.text}
            </span>
          ))
        : ' '}
    </text>
  );
});

/**
 * The transcript is a flat list of pre-wrapped rows. OpenTUI owns selection and
 * copy geometry; rows keep their cached identity so only changed blocks repaint.
 */
export const Transcript = React.memo(function Transcript(props: {
  lines: RenderLine[];
  height: number;
  topLine: number;
}): React.ReactNode {
  const visible = props.lines.slice(props.topLine, props.topLine + props.height);
  return (
    <box flexDirection="column" minHeight={0} height={props.height} overflow="hidden" paddingX={1}>
      {visible.map((line, index) => (
        <TranscriptRow key={props.topLine + index} line={line} />
      ))}
    </box>
  );
});
