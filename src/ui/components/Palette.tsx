import React from 'react';
import { PALETTE_COMMANDS } from '../palette.js';
import { KEY_BINDINGS } from '../help.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

export function Palette(props: {
  view: 'commands' | 'keys';
  index: number;
  width: number;
  height: number;
  onChange: (index: number) => void;
  onSelect: (index: number) => void;
}): React.ReactNode {
  const theme = useTheme();
  const options =
    props.view === 'commands'
      ? PALETTE_COMMANDS.map((entry) => ({
          name: entry.command,
          description: entry.description,
        }))
      : KEY_BINDINGS.map((entry) => ({
          name: entry.keys,
          description: entry.description,
        }));
  const total = options.length;
  const counter = total > 1 ? ` · ${props.index + 1}/${total}` : '';

  return (
    <box flexDirection="column" height={props.height} justifyContent="center" alignItems="center">
      <box width={props.width} flexDirection="column" borderStyle="single" borderColor={theme.border} paddingX={1}>
        <box flexDirection="row" justifyContent="space-between">
          <text attributes={textAttributes({ bold: true })} fg={theme.text}>
            Command palette
          </text>
          <text fg={theme.faint}>esc close</text>
        </box>
        <box flexDirection="row">
          <text
            attributes={textAttributes({
              bold: true,
              underline: props.view === 'commands',
            })}
            fg={props.view === 'commands' ? theme.accent : theme.muted}
          >
            Commands
          </text>
          <text fg={theme.faint}> · </text>
          <text
            attributes={textAttributes({
              bold: true,
              underline: props.view === 'keys',
            })}
            fg={props.view === 'keys' ? theme.accent : theme.muted}
          >
            Keys
          </text>
        </box>
        <select
          options={options}
          selectedIndex={props.index}
          focused
          height={Math.max(1, props.height - 8)}
          showDescription
          showScrollIndicator={false}
          backgroundColor="transparent"
          textColor={theme.text}
          focusedTextColor={theme.text}
          selectedBackgroundColor={theme.accent}
          selectedTextColor={theme.background}
          descriptionColor={theme.muted}
          selectedDescriptionColor={theme.background}
          onChange={props.onChange}
          onSelect={props.onSelect}
        />
        <text fg={theme.faint}>
          {props.view === 'commands'
            ? `↑/↓ select · Enter insert · Tab keys${counter}`
            : `↑/↓ scroll · Tab commands${counter}`}
        </text>
      </box>
    </box>
  );
}
