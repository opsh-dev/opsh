import React from 'react';
import { PALETTE_COMMANDS } from '../palette.js';
import { KEY_BINDINGS } from '../help.js';
import { suggestionWindow } from '../slash.js';
import { theme } from '../theme.js';
import { textAttributes } from './style.js';

const PALETTE_COMMAND_WIDTH = Math.max(...PALETTE_COMMANDS.map((entry) => entry.command.length));
const PALETTE_KEY_WIDTH = Math.max(...KEY_BINDINGS.map((entry) => entry.keys.length));

export function Palette(props: {
  view: 'commands' | 'keys';
  index: number;
  width: number;
  height: number;
}): React.ReactNode {
  const rows = Math.max(1, props.height - 5);
  const commands = suggestionWindow(PALETTE_COMMANDS, props.index, rows);
  const keys = suggestionWindow(KEY_BINDINGS, props.index, rows);
  const total = props.view === 'commands' ? PALETTE_COMMANDS.length : KEY_BINDINGS.length;
  const visible = props.view === 'commands' ? commands.items.length : keys.items.length;
  const counter = total > visible ? ` · ${props.index + 1}/${total}` : '';

  return (
    <box flexDirection="column" height={props.height} justifyContent="center" alignItems="center">
      <box width={props.width} flexDirection="column" borderStyle="single" borderColor={theme.border} paddingX={1}>
        <box flexDirection="row" justifyContent="space-between">
          <text attributes={textAttributes({ bold: true })} fg={theme.text}>
            Command palette
          </text>
          <text fg={theme.faint}>esc close</text>
        </box>
        <box>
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
        {props.view === 'commands'
          ? commands.items.map((entry, offset) => {
              const index = commands.start + offset;
              const selected = index === props.index;
              return (
                <text key={entry.command} wrapMode="none" truncate>
                  <span fg={selected ? theme.accent : theme.faint}>{selected ? '› ' : '  '}</span>
                  <span attributes={textAttributes({ bold: selected })} fg={theme.text}>
                    {entry.command.padEnd(PALETTE_COMMAND_WIDTH)}
                  </span>
                  <span fg={theme.muted}> {entry.description}</span>
                </text>
              );
            })
          : keys.items.map((entry) => (
              <text key={entry.keys} wrapMode="none" truncate>
                <span fg={theme.info}>{entry.keys.padEnd(PALETTE_KEY_WIDTH)}</span>
                <span fg={theme.muted}> {entry.description}</span>
              </text>
            ))}
        <text fg={theme.faint}>
          {props.view === 'commands'
            ? `↑/↓ select · Enter insert · Tab keys${counter}`
            : `↑/↓ scroll · Tab commands${counter}`}
        </text>
      </box>
    </box>
  );
}
