import React from 'react';
import {
  GLYPHS,
  HINTS,
  KEY_LABELS,
  OVERLAY,
  fitHints,
  overlayBodyRows,
  overlayWidth,
  type KeyHint,
} from '../design.js';
import { PALETTE_COMMANDS } from '../palette.js';
import { KEY_BINDINGS } from '../help.js';
import { textAttributes } from './style.js';
import { OverlayFrame } from './OverlayFrame.js';
import { SearchableList } from './SearchableList.js';
import { useTheme } from './ThemeProvider.js';

export function Palette(props: {
  view: 'commands' | 'keys';
  index: number;
  width: number;
  maxHeight: number;
  onChange: (index: number) => void;
  onSelect: (index: number) => void;
  onViewChange: (view: 'commands' | 'keys') => void;
}): React.ReactNode {
  const theme = useTheme();
  const options =
    props.view === 'commands'
      ? PALETTE_COMMANDS.map((entry) => ({
          id: entry.command,
          label: entry.command,
          description: entry.description,
        }))
      : KEY_BINDINGS.map((entry) => ({
          id: entry.keys,
          label: entry.keys,
          description: entry.description,
        }));
  const width = overlayWidth(props.width, OVERLAY.listWidth);
  const subtitle = 'Commands and shortcut reference';
  const maxRows = overlayBodyRows(props.maxHeight, {
    subtitle: true,
    hints: true,
    footer: true,
  });
  const hints: KeyHint[] =
    props.view === 'commands'
      ? [
          HINTS.move,
          { keys: KEY_LABELS.enter, label: 'run' },
          HINTS.switch,
          HINTS.close,
        ]
      : [HINTS.move, HINTS.switch, HINTS.close];

  const tab = (view: 'commands' | 'keys', label: string): React.ReactNode => {
    const active = props.view === view;
    return (
      <box
        onMouseDown={(event) => {
          event.stopPropagation();
          if (!active) props.onViewChange(view);
        }}
      >
        <text
          attributes={textAttributes({ bold: true, underline: active })}
          fg={active ? theme.accent.primary : theme.text.secondary}
        >
          {label}
        </text>
      </box>
    );
  };

  return (
    <OverlayFrame
      title="Command palette"
      subtitle={subtitle}
      width={width}
      hints={fitHints(hints, width - 4)}
      footer={
        <box flexDirection="row">
          {tab('commands', 'Commands')}
          <text fg={theme.text.muted}>{GLYPHS.separator}</text>
          {tab('keys', 'Keys')}
        </box>
      }
      onMouseDown={(event) => event.stopPropagation()}
    >
      <SearchableList
        items={options}
        index={props.index}
        maxRows={maxRows}
        emptyMessage={
          props.view === 'commands' ? 'No commands available' : 'No shortcuts available'
        }
        onHover={props.onChange}
        onChoose={props.onSelect}
      />
    </OverlayFrame>
  );
}
