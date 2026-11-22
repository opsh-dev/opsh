import React from 'react';
import { HINTS, OVERLAY, overlayWidth } from '../design.js';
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
  const maxRows = Math.max(1, props.maxHeight - 6);

  const tab = (view: 'commands' | 'keys', label: string): React.ReactNode => {
    const active = props.view === view;
    return (
      <text
        attributes={textAttributes({ bold: true, underline: active })}
        fg={active ? theme.accent.primary : theme.text.secondary}
      >
        {label}
      </text>
    );
  };

  return (
    <OverlayFrame
      title="Command palette"
      width={width}
      hints={
        props.view === 'commands'
          ? [HINTS.move, HINTS.select, HINTS.switch, HINTS.close]
          : [HINTS.move, HINTS.switch, HINTS.close]
      }
      footer={
        <box flexDirection="row">
          {tab('commands', 'Commands')}
          <text fg={theme.text.muted}> · </text>
          {tab('keys', 'Keys')}
        </box>
      }
      onMouseDown={(event) => event.stopPropagation()}
    >
      <SearchableList
        items={options}
        index={props.index}
        maxRows={maxRows}
        emptyMessage="No entries"
        onHover={props.onChange}
        onChoose={props.onSelect}
      />
    </OverlayFrame>
  );
}
