import React from 'react';
import { THEMES, type ThemeId } from '../theme.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

const LABEL_WIDTH = 10;

/**
 * Theme chooser. Each row previews its palette live on hover or with the
 * arrow keys; only Enter or a click commits the selection.
 */
export function ThemeMenu(props: {
  index: number;
  confirmed: ThemeId;
  width: number;
  height: number;
  onPreview: (index: number) => void;
  onSelect: (index: number) => void;
}): React.ReactNode {
  const theme = useTheme();
  const width = Math.min(72, Math.max(12, props.width));
  return (
    <box flexDirection="column" height={props.height} justifyContent="center" alignItems="center">
      <box
        width={width}
        flexDirection="column"
        borderStyle="single"
        borderColor={theme.border}
        paddingX={1}
      >
        <box flexDirection="row" justifyContent="space-between">
          <text attributes={textAttributes({ bold: true })} fg={theme.text}>
            Theme
          </text>
          <text fg={theme.faint}>esc cancel</text>
        </box>
        <text fg={theme.faint} wrapMode="none" truncate>
          Hover or ↑/↓ to preview · Enter or click to apply
        </text>
        {THEMES.map((entry, index) => {
          const selected = index === props.index;
          const confirmed = entry.id === props.confirmed;
          return (
            <box
              key={entry.id}
              width="100%"
              height={1}
              flexShrink={0}
              paddingX={1}
              backgroundColor={selected ? theme.border : undefined}
              onMouseMove={() => {
                if (!selected) props.onPreview(index);
              }}
              onMouseDown={(event) => {
                event.stopPropagation();
                if (event.button !== 0) return;
                event.preventDefault();
                props.onSelect(index);
              }}
            >
              <text wrapMode="none" truncate>
                <span fg={selected ? theme.accent : theme.faint}>{selected ? '› ' : '  '}</span>
                <span
                  attributes={textAttributes({ bold: selected })}
                  fg={selected ? theme.text : theme.muted}
                >
                  {entry.label.padEnd(LABEL_WIDTH)}
                </span>
                <span fg={entry.palette.accent}>●</span>
                <span fg={entry.palette.info}>●</span>
                <span fg={entry.palette.success}>●</span>
                <span fg={entry.palette.warning}>●</span>
                <span fg={entry.palette.error}>●</span>
                <span fg={theme.faint}> {entry.description}</span>
                {confirmed ? <span fg={theme.success}> · active</span> : null}
              </text>
            </box>
          );
        })}
      </box>
    </box>
  );
}
