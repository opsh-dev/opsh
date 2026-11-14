import React from 'react';
import { Box, Text } from 'ink';
import { OPSH_VERSION } from '../../config/defaults.js';
import { visibleMultilineInput } from '../input.js';
import { suggestionWindow, type SlashCommand } from '../slash.js';

export function Header(props: {
  width: number;
  modelLabel: string;
  approvalMode: string;
  approvalLocked: boolean;
  targetLabel: string;
  connected: number;
  total: number;
  running: boolean;
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
}): React.ReactElement {
  const compact = props.width < 100;
  return (
    <Box borderStyle="single" borderColor="cyan" paddingX={1} flexDirection="column" flexShrink={0}>
      <Box justifyContent="space-between">
        <Text>
          <Text bold color="cyan">
            opsh
          </Text>
          <Text dimColor> v{OPSH_VERSION}</Text>
          <Text dimColor> · operator shell</Text>
        </Text>
        <Text>
          <Text color="green">{props.connected}</Text>
          <Text dimColor>/{props.total} connected</Text>
          {props.running ? <Text color="yellow"> · running</Text> : null}
        </Text>
      </Box>
      <Text dimColor>
        model {props.modelLabel} · mode {props.approvalMode}{props.approvalLocked ? ' (locked)' : ''} · {props.targetLabel}
        {!compact ? ` · tokens ${props.usage.inputTokens + props.usage.outputTokens} · $${props.usage.costUsd.toFixed(4)}` : null}
      </Text>
    </Box>
  );
}

export function InputBar(props: {
  width: number;
  input: string;
  cursor: number;
  maxInputLines: number;
  focused: boolean;
  targetLabel: string;
  modelLabel: string;
  running: boolean;
  scrollBack: number;
  suggestions: SlashCommand[];
  suggestionIndex: number;
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
}): React.ReactElement {
  const available = Math.max(10, props.width - 8);
  const inputView = visibleMultilineInput(props.input, props.cursor, available, props.maxInputLines);
  const suggestionView = suggestionWindow(props.suggestions, props.suggestionIndex, 8);
  const selectedSuggestion = Math.min(props.suggestionIndex, Math.max(0, props.suggestions.length - 1));
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={props.focused ? 'cyan' : 'gray'} paddingX={1} flexShrink={0}>
      <Box justifyContent="space-between">
        <Text>
          <Text color="cyan">{props.targetLabel}</Text>
          <Text dimColor> · model {props.modelLabel}</Text>
        </Text>
        <Text dimColor>
          {inputView.totalLines > inputView.lines.length
            ? `lines ${inputView.startLine + 1}-${inputView.endLine}/${inputView.totalLines} · `
            : null}
          {props.running ? <Text color="yellow">task running · /stop</Text> : null}
          {!props.running && props.scrollBack > 0 ? <Text color="yellow">↑ {props.scrollBack} line(s) · End</Text> : null}
          {!props.running && props.scrollBack === 0 && props.width >= 90 ? `tokens ${props.usage.inputTokens + props.usage.outputTokens} · $${props.usage.costUsd.toFixed(4)}` : null}
        </Text>
      </Box>
      {props.suggestions.length > 0 ? (
        <Box flexDirection="column">
          {suggestionView.items.map((entry, offset) => {
            const index = suggestionView.start + offset;
            return (
              <Text key={entry.command} color={index === selectedSuggestion ? 'cyan' : undefined}>
                {index === selectedSuggestion ? '› ' : '  '}
                <Text bold>{entry.command.padEnd(14)}</Text>
                <Text dimColor> {entry.description}</Text>
              </Text>
            );
          })}
          <Text dimColor>
            Tab complete · ↑/↓ select
            {props.suggestions.length > suggestionView.items.length
              ? ` · ${selectedSuggestion + 1}/${props.suggestions.length}`
              : ''}
          </Text>
        </Box>
      ) : null}
      <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
        {inputView.lines.map((line, index) => {
          const prefix = index === 0 ? (inputView.startLine === 0 ? '❯ ' : '… ') : '  ';
          return (
            <Box key={`${inputView.startLine + index}-${index}`} flexDirection="row">
              <Text color={props.focused ? 'cyan' : 'gray'}>{prefix}</Text>
              <Text>{line.before}</Text>
              {props.focused && line.cursor ? <Text color="cyan">▌</Text> : null}
              <Text>{line.after}</Text>
            </Box>
          );
        })}
      </Box>
      <Text dimColor>
        {props.suggestions.length > 0
          ? 'Tab complete · ↑/↓ select · Enter send · Ctrl+X clear'
          : props.focused
            ? inputView.totalLines > 1
              ? 'Enter send · Ctrl+J newline · ↑/↓ lines · ←/→ edit · Ctrl+X clear · PgUp/PgDn scroll'
              : 'Enter send · Ctrl+J newline · ←/→ edit · Tab sidebar · Ctrl+X clear · PgUp/PgDn scroll'
            : '↑/↓ hosts · Space target · c/x/r connect · a/e/d edit · PgUp/PgDn/wheel scroll · Tab input'}
      </Text>
    </Box>
  );
}
