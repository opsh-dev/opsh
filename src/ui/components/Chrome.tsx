import React from 'react';
import { Box, Text } from 'ink';
import { OPSH_VERSION } from '../../config/defaults.js';
import { splitAtCursor, visibleInput } from '../input.js';

export function Header(props: {
  width: number;
  modelLabel: string;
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
        model {props.modelLabel} · {props.targetLabel}
        {!compact ? ` · tokens ${props.usage.inputTokens + props.usage.outputTokens} · $${props.usage.costUsd.toFixed(4)}` : null}
      </Text>
    </Box>
  );
}

export function InputBar(props: {
  width: number;
  input: string;
  cursor: number;
  focused: boolean;
  targetLabel: string;
  modelLabel: string;
  running: boolean;
  ctrlCPending: boolean;
  scrollBack: number;
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
}): React.ReactElement {
  const available = Math.max(10, props.width - 8);
  const shown = props.input.includes('\n')
    ? splitAtCursor(props.input, props.cursor)
    : visibleInput(props.input, props.cursor, available);
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={props.focused ? 'cyan' : 'gray'} paddingX={1} flexShrink={0}>
      <Box justifyContent="space-between">
        <Text>
          <Text color="cyan">{props.targetLabel}</Text>
          <Text dimColor> · model {props.modelLabel}</Text>
        </Text>
        <Text dimColor>
          {props.running ? <Text color="yellow">task running · /stop</Text> : props.ctrlCPending ? <Text color="yellow">press Ctrl+C again</Text> : null}
          {!props.running && !props.ctrlCPending && props.scrollBack > 0 ? <Text color="yellow">↑ {props.scrollBack} line(s) · End</Text> : null}
          {!props.running && !props.ctrlCPending && props.scrollBack === 0 && props.width >= 90 ? `tokens ${props.usage.inputTokens + props.usage.outputTokens} · $${props.usage.costUsd.toFixed(4)}` : null}
        </Text>
      </Box>
      <Box flexDirection="row">
        <Text color={props.focused ? 'cyan' : 'gray'}>{props.focused ? '❯ ' : '  '}</Text>
        <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
          <Text>
            <Text>{shown.before}</Text>
            {props.focused ? <Text color="cyan">▌</Text> : null}
            <Text>{shown.after}</Text>
          </Text>
        </Box>
      </Box>
      <Text dimColor>
        {props.focused
          ? 'Enter send · Shift+Enter newline · ←/→ edit · Tab sidebar · PgUp/PgDn scroll · Ctrl+C twice stop'
          : '↑/↓ hosts · Space target · c/x/r connect · a/e/d edit · PgUp/PgDn/wheel scroll · Tab input'}
      </Text>
    </Box>
  );
}
