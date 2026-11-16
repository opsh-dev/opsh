import React from 'react';
import { Box, Text } from 'ink';
import { PALETTE_COMMANDS } from '../palette.js';
import { KEY_BINDINGS } from '../help.js';
import { suggestionWindow } from '../slash.js';
import { theme } from '../theme.js';

const PALETTE_COMMAND_WIDTH = Math.max(...PALETTE_COMMANDS.map((entry) => entry.command.length));
const PALETTE_KEY_WIDTH = Math.max(...KEY_BINDINGS.map((entry) => entry.keys.length));

export function Palette(props: {
  view: 'commands' | 'keys';
  index: number;
  width: number;
  height: number;
}): React.ReactElement {
  const rows = Math.max(1, props.height - 5);
  const commands = suggestionWindow(PALETTE_COMMANDS, props.index, rows);
  const keys = suggestionWindow(KEY_BINDINGS, props.index, rows);
  const total = props.view === 'commands' ? PALETTE_COMMANDS.length : KEY_BINDINGS.length;
  const visible = props.view === 'commands' ? commands.items.length : keys.items.length;
  const counter = total > visible ? ` · ${props.index + 1}/${total}` : '';

  return (
    <Box flexDirection="column" height={props.height} justifyContent="center" alignItems="center">
      <Box width={props.width} flexDirection="column" borderStyle="single" borderColor={theme.border} paddingX={1}>
        <Box justifyContent="space-between">
          <Text bold color={theme.text}>
            Command palette
          </Text>
          <Text color={theme.faint}>esc close</Text>
        </Box>
        <Box>
          <Text
            bold
            underline={props.view === 'commands'}
            color={props.view === 'commands' ? theme.accent : theme.muted}
          >
            Commands
          </Text>
          <Text color={theme.faint}> · </Text>
          <Text
            bold
            underline={props.view === 'keys'}
            color={props.view === 'keys' ? theme.accent : theme.muted}
          >
            Keys
          </Text>
        </Box>
        {props.view === 'commands'
          ? commands.items.map((entry, offset) => {
              const index = commands.start + offset;
              const selected = index === props.index;
              return (
                <Text key={entry.command} wrap="truncate-end">
                  <Text color={selected ? theme.accent : theme.faint}>{selected ? '› ' : '  '}</Text>
                  <Text bold={selected} color={theme.text}>
                    {entry.command.padEnd(PALETTE_COMMAND_WIDTH)}
                  </Text>
                  <Text color={theme.muted}> {entry.description}</Text>
                </Text>
              );
            })
          : keys.items.map((entry) => (
              <Text key={entry.keys} wrap="truncate-end">
                <Text color={theme.info}>{entry.keys.padEnd(PALETTE_KEY_WIDTH)}</Text>
                <Text color={theme.muted}> {entry.description}</Text>
              </Text>
            ))}
        <Text color={theme.faint}>
          {props.view === 'commands'
            ? `↑/↓ select · Enter insert · Tab keys${counter}`
            : `↑/↓ scroll · Tab commands${counter}`}
        </Text>
      </Box>
    </Box>
  );
}
