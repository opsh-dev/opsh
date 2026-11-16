import React from 'react';
import { Box, Text } from 'ink';
import { lineWidth, type RenderLine, type RenderSpan } from '../renderLine.js';
import { highlightLine, selectionColumns, type SelectionRange } from '../selection.js';

function spanProps(span: RenderSpan): {
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  dimColor?: boolean;
  inverse?: boolean;
} {
  return {
    ...(span.color ? { color: span.color } : {}),
    ...(span.bold ? { bold: true } : {}),
    ...(span.italic ? { italic: true } : {}),
    ...(span.underline ? { underline: true } : {}),
    ...(span.strikethrough ? { strikethrough: true } : {}),
    ...(span.dimColor ? { dimColor: true } : {}),
    ...(span.inverse ? { inverse: true } : {}),
  };
}

/**
 * The transcript is a flat list of pre-wrapped rows. Mouse selection maps
 * directly to these rows, so the highlight and copied text match the logical
 * content instead of the terminal grid.
 */
export const Transcript = React.memo(function Transcript(props: {
  lines: RenderLine[];
  height: number;
  topLine: number;
  selection?: SelectionRange;
}): React.ReactElement {
  const visible = props.lines.slice(props.topLine, props.topLine + props.height);
  return (
    <Box flexDirection="column" minHeight={0} height={props.height} overflow="hidden" paddingX={1}>
      {visible.map((line, index) => {
        const lineIndex = props.topLine + index;
        const columns = selectionColumns(props.selection, lineIndex, lineWidth(line));
        const spans = columns ? highlightLine(line, columns[0], columns[1]) : line.spans;
        return (
          <Text key={lineIndex} wrap="truncate-end">
            {spans.length
              ? spans.map((part, partIndex) => (
                  <Text key={partIndex} {...spanProps(part)}>
                    {part.text}
                  </Text>
                ))
              : ' '}
          </Text>
        );
      })}
    </Box>
  );
});
