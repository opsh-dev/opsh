import React from 'react';
import { Box, Text } from 'ink';
import type { TranscriptItem } from '../AppController.js';

function toneColor(tone: string | undefined): string {
  if (tone === 'error') return 'red';
  if (tone === 'warn') return 'yellow';
  if (tone === 'success') return 'green';
  return 'blue';
}

function statusColor(status: string): string {
  if (status === 'ok' || status === 'approved' || status === 'completed') return 'green';
  if (status === 'running') return 'yellow';
  if (status === 'skipped' || status === 'blocked') return 'gray';
  return 'red';
}

function clipLines(text: string, maxLines: number): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= maxLines) return lines.join('\n');
  return `${lines.slice(0, maxLines).join('\n')}\n… ${lines.length - maxLines} more line(s) (full output is in the task file)`;
}

function HostOutput(props: { item: Extract<TranscriptItem, { kind: 'host-output' }>; width: number }): React.ReactElement {
  const { item } = props;
  const icon = item.collapsed ? '▶' : '▼';
  const label =
    item.status === 'running'
      ? 'running…'
      : item.status === 'ok'
        ? 'exit 0'
        : item.status === 'skipped'
          ? 'skipped'
          : item.status === 'blocked'
            ? 'blocked'
            : item.status === 'timeout'
              ? 'TIMEOUT (killed remotely)'
              : `exit ${item.exitCode ?? '?'}`;
  const stdoutLines = item.stdout ? item.stdout.replace(/\r\n/g, '\n').split('\n').filter((line, index, all) => line || index < all.length - 1).length : 0;
  const stderrLines = item.stderr ? item.stderr.replace(/\r\n/g, '\n').split('\n').length : 0;
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text>
        <Text color={statusColor(item.status)}>{icon} </Text>
        <Text bold>{item.host}</Text>
        <Text dimColor> · {item.command.length > Math.max(20, props.width - 34) ? `${item.command.slice(0, Math.max(20, props.width - 35))}…` : item.command}</Text>
        <Text color={statusColor(item.status)}> [{label}]</Text>
        {item.durationMs > 0 ? <Text dimColor> {item.durationMs}ms</Text> : null}
        {item.collapsed ? <Text dimColor> · {stdoutLines + stderrLines} line(s) · Ctrl+O</Text> : null}
      </Text>
      {!item.collapsed ? (
        <Box flexDirection="column" paddingLeft={2}>
          {item.status === 'running' ? <Text dimColor>streaming…</Text> : null}
          {item.skippedReason ? <Text color="gray">skipped: {item.skippedReason}</Text> : null}
          {item.stdout ? <Text dimColor>{clipLines(item.stdout, 120)}</Text> : null}
          {item.stderr ? <Text color="red">{clipLines(item.stderr, 60)}</Text> : null}
          {!item.stdout && !item.stderr && item.status !== 'running' && !item.skippedReason ? <Text dimColor>(no output)</Text> : null}
        </Box>
      ) : null}
    </Box>
  );
}

export function Transcript(props: {
  items: TranscriptItem[];
  width: number;
  height: number;
  scrollBack: number;
}): React.ReactElement {
  const end = Math.max(0, props.items.length - props.scrollBack);
  const maxItems = Math.max(2, Math.floor(props.height / 3));
  const start = Math.max(0, end - maxItems);
  const visible = props.items.slice(start, end);
  return (
    <Box flexDirection="column" flexGrow={1} paddingX={1} overflow="hidden">
      {start > 0 ? <Text dimColor>… {start} earlier item(s) · PgUp to scroll</Text> : null}
      {visible.map((item) => {
        switch (item.kind) {
          case 'user':
            return (
              <Box key={item.id} marginBottom={1}>
                <Text color="cyan" bold>
                  ❯ you
                </Text>
                <Text> {item.text}</Text>
              </Box>
            );
          case 'assistant':
            return (
              <Box key={item.id} marginBottom={1}>
                <Text color="magenta" bold>
                  ◆ opsh
                </Text>
                <Text> {item.text}</Text>
                {item.streaming ? <Text color="yellow">▌</Text> : null}
              </Box>
            );
          case 'notice':
            return (
              <Box key={item.id}>
                <Text color={toneColor(item.tone)}>• {item.text}</Text>
              </Box>
            );
          case 'tool':
            return (
              <Box key={item.id}>
                <Text color="magenta">▸ {item.text}</Text>
                {item.risk === 'destructive' ? <Text color="red" bold> DESTRUCTIVE</Text> : null}
                {item.risk === 'modifying' ? <Text color="yellow"> modifying</Text> : null}
              </Box>
            );
          case 'plan':
            return (
              <Box key={item.id} flexDirection="column" marginY={1} paddingX={1} borderStyle="round" borderColor="yellow">
                <Text color="yellow" bold>
                  Plan [{item.status}]
                </Text>
                <Text>{clipLines(item.text, 30)}</Text>
              </Box>
            );
          case 'host-output':
            return <HostOutput key={item.id} item={item} width={props.width} />;
          case 'summary':
            return (
              <Box key={item.id} flexDirection="column" marginTop={1} marginBottom={1} paddingX={1} borderStyle="single" borderColor={statusColor(item.status)}>
                <Text color={statusColor(item.status)} bold>
                  Summary [{item.status}]
                </Text>
                <Text>{item.text}</Text>
              </Box>
            );
          case 'audit':
            return (
              <Box key={item.id} flexDirection="column" marginY={1}>
                <Text bold>Audit log (last entries)</Text>
                <Text dimColor>{clipLines(item.text, 30)}</Text>
              </Box>
            );
          default:
            return null;
        }
      })}
    </Box>
  );
}
