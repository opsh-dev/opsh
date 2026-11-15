import React from 'react';
import { Box, Text, useBoxMetrics, type DOMElement } from 'ink';
import type { TranscriptItem } from '../AppController.js';
import { countLabel, formatDuration, formatStatus, statusTone, type Tone } from '../format.js';
import { MarkdownText } from './Markdown.js';

function toneColor(tone: Tone | undefined): string {
  if (tone === 'error') return 'red';
  if (tone === 'warn') return 'yellow';
  if (tone === 'success') return 'green';
  return 'blue';
}

function statusColor(status: string): string {
  if (status === 'skipped' || status === 'blocked' || status === 'cancelled') return 'gray';
  return toneColor(statusTone(status));
}

function riskColor(risk: string | undefined): string {
  if (risk === 'destructive') return 'red';
  if (risk === 'modifying') return 'yellow';
  return 'gray';
}

function lineCount(text: string): number {
  if (!text) return 0;
  return text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length;
}

function clipLines(text: string, maxLines: number, note: (remaining: number) => string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= maxLines) return lines.join('\n');
  return `${lines.slice(0, maxLines).join('\n')}\n${note(lines.length - maxLines)}`;
}

function outputStatusLabel(item: Extract<TranscriptItem, { kind: 'host-output' }>): string {
  switch (item.status) {
    case 'running':
      return 'running';
    case 'ok':
      return 'exit 0';
    case 'failed':
      return `exit ${item.exitCode ?? '?'}`;
    case 'timeout':
      return 'timed out (killed remotely)';
    case 'skipped':
      return 'skipped';
    case 'blocked':
      return 'blocked';
    default:
      return formatStatus(item.status);
  }
}

function HostOutput(props: {
  item: Extract<TranscriptItem, { kind: 'host-output' }>;
}): React.ReactElement {
  const { item } = props;
  const color = statusColor(item.status);
  const label = outputStatusLabel(item);
  const stdoutLines = lineCount(item.stdout);
  const stderrLines = lineCount(item.stderr);
  const totalLines = stdoutLines + stderrLines;
  const hasBoth = stdoutLines > 0 && stderrLines > 0;

  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text>
        <Text color={color}>{item.collapsed ? '▶' : '▼'} </Text>
        <Text bold>{item.host}</Text>
        <Text dimColor> · </Text>
        <Text bold color={color}>
          {label}
        </Text>
        {item.durationMs > 0 ? <Text dimColor> · {formatDuration(item.durationMs)}</Text> : null}
        {item.collapsed ? (
          <Text dimColor>
            {' '}
            · {totalLines > 0 ? `${countLabel(totalLines, 'line')} hidden · ` : ''}Ctrl+O
          </Text>
        ) : null}
      </Text>
      <Box flexDirection="column" paddingLeft={2}>
        <Text>
          <Text color="cyan">$ </Text>
          {item.command}
        </Text>
        {!item.collapsed ? (
          <>
            {item.status === 'running' ? <Text color="yellow">… streaming</Text> : null}
            {item.skippedReason ? <Text color="gray">skipped: {item.skippedReason}</Text> : null}
            {hasBoth ? <Text dimColor>stdout</Text> : null}
            {item.stdout ? (
              <Text>
                {clipLines(
                  item.stdout,
                  120,
                  (remaining) => `… ${countLabel(remaining, 'more line')} (full output is saved with the task)`,
                )}
              </Text>
            ) : null}
            {hasBoth ? <Text color="red">stderr</Text> : null}
            {item.stderr ? (
              <Text color="red">
                {clipLines(
                  item.stderr,
                  60,
                  (remaining) => `… ${countLabel(remaining, 'more line')} (full output is saved with the task)`,
                )}
              </Text>
            ) : null}
            {!item.stdout && !item.stderr && item.status !== 'running' && !item.skippedReason ? (
              <Text dimColor>(no output)</Text>
            ) : null}
          </>
        ) : null}
      </Box>
    </Box>
  );
}

function Notice(props: { item: Extract<TranscriptItem, { kind: 'notice' }> }): React.ReactElement {
  const { item } = props;
  const color = toneColor(item.tone);
  const lines = item.text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length === 1) {
    return <Text color={color}>• {item.text}</Text>;
  }
  return (
    <Box flexDirection="column">
      <Text color={color} bold={item.tone === 'error' || item.tone === 'warn'}>
        • {lines[0]}
      </Text>
      <Box flexDirection="column" paddingLeft={2}>
        {lines.slice(1).map((line, index) => (
          <Text key={index}>{line || ' '}</Text>
        ))}
      </Box>
    </Box>
  );
}

function ThinkingBlock(props: {
  item: Extract<TranscriptItem, { kind: 'thinking' }>;
  show: boolean;
}): React.ReactElement | null {
  if (!props.show) {
    return props.item.streaming ? (
      <Text dimColor>◇ thinking…</Text>
    ) : null;
  }
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text bold color={props.item.streaming ? 'yellow' : 'gray'}>
        ◇ thinking{props.item.streaming ? '…' : ''}
      </Text>
      <Box paddingLeft={2}>
        <Text color="gray">
          {clipLines(
            props.item.text,
            200,
            (remaining) => `… ${countLabel(remaining, 'more line')} hidden`,
          )}
        </Text>
      </Box>
    </Box>
  );
}

function ToolLine(props: { item: Extract<TranscriptItem, { kind: 'tool' }> }): React.ReactElement {
  const { item } = props;
  const match = /^(read-only|modifying|destructive):\s*([\s\S]*)$/.exec(item.text);
  const risk = item.risk ?? match?.[1];
  const summary = match?.[2] ?? item.text;
  return (
    <Text>
      <Text color="magenta">▸ </Text>
      <Text bold color="magenta">
        {item.tool ?? 'tool'}
      </Text>
      {risk ? (
        <Text color={riskColor(risk)} bold> [{risk}]</Text>
      ) : null}
      <Text> {summary}</Text>
    </Text>
  );
}

export function Transcript(props: {
  items: TranscriptItem[];
  width: number;
  height: number;
  scrollBack: number;
  showThinking: boolean;
  onMaxScrollBack?: (max: number) => void;
}): React.ReactElement {
  const viewportRef = React.useRef<DOMElement>(null);
  const contentRef = React.useRef<DOMElement>(null);
  const viewport = useBoxMetrics(viewportRef);
  const content = useBoxMetrics(contentRef);
  const viewportHeight = viewport.hasMeasured ? viewport.clientHeight : props.height;
  const contentHeight = content.hasMeasured ? content.height : 0;
  const maxScrollBack = Math.max(0, contentHeight - viewportHeight);
  const scrollBack = Math.min(Math.max(0, props.scrollBack), maxScrollBack);
  const contentOffsetY = maxScrollBack - scrollBack;
  const bodyWidth = Math.max(20, props.width - 4);

  React.useEffect(() => {
    // Metrics are zero until Ink completes the first layout pass. Reporting
    // that initial zero would reset a scroll position that was just restored.
    if (!viewport.hasMeasured || !content.hasMeasured) return;
    props.onMaxScrollBack?.(maxScrollBack);
  }, [maxScrollBack, content.hasMeasured, props.onMaxScrollBack, viewport.hasMeasured]);

  // The viewport keeps a fixed height and clips the content. The content box
  // itself must not shrink, otherwise its measured height would be the
  // viewport height and line-based scrolling would be impossible.
  return (
    <Box
      ref={viewportRef}
      flexDirection="column"
      flexGrow={1}
      flexShrink={1}
      minHeight={0}
      height={props.height}
      overflow="hidden"
      contentOffsetY={contentOffsetY}
    >
      <Box ref={contentRef} flexDirection="column" flexShrink={0} paddingX={1}>
        {props.items.length === 0 ? (
          <Box flexDirection="column" marginTop={1}>
            <Text bold color="cyan">
              opsh is ready
            </Text>
            <Text>Describe an operational task, or type /help for commands and keys.</Text>
            <Text dimColor>
              Choose hosts with /target or Space in the sidebar. Review the plan before commands run.
            </Text>
          </Box>
        ) : null}
        {props.items.map((item) => {
          switch (item.kind) {
            case 'user':
              return (
                <Box key={item.id} flexDirection="column" marginBottom={1}>
                  <Text bold color="cyan">
                    ❯ you
                  </Text>
                  <Box paddingLeft={2}>
                    <Text>{item.text}</Text>
                  </Box>
                </Box>
              );
            case 'assistant':
              return (
                <Box key={item.id} flexDirection="column" marginBottom={1}>
                  <Text>
                    <Text bold color="magenta">
                      ◆ opsh
                    </Text>
                    {item.streaming ? <Text color="yellow"> · responding ▌</Text> : null}
                  </Text>
                  <Box paddingLeft={2} flexDirection="column">
                    <MarkdownText text={item.text} width={bodyWidth} />
                  </Box>
                </Box>
              );
            case 'thinking':
              return <ThinkingBlock key={item.id} item={item} show={props.showThinking} />;
            case 'notice':
              return <Notice key={item.id} item={item} />;
            case 'tool':
              return <ToolLine key={item.id} item={item} />;
            case 'plan': {
              const color = statusColor(item.status);
              return (
                <Box
                  key={item.id}
                  flexDirection="column"
                  marginY={1}
                  paddingX={1}
                  borderStyle="round"
                  borderColor={color}
                >
                  <Text bold color={color}>
                    Plan · {formatStatus(item.status)}
                  </Text>
                  <Box paddingLeft={1} flexDirection="column">
                    <MarkdownText
                      text={clipLines(item.text, 40, (remaining) => `… ${countLabel(remaining, 'more line')} hidden`)}
                      width={Math.max(20, props.width - 8)}
                    />
                  </Box>
                </Box>
              );
            }
            case 'host-output':
              return <HostOutput key={item.id} item={item} />;
            case 'summary': {
              const color = statusColor(item.status);
              return (
                <Box
                  key={item.id}
                  flexDirection="column"
                  marginTop={1}
                  marginBottom={1}
                  paddingX={1}
                  borderStyle="single"
                  borderColor={color}
                >
                  <Text bold color={color}>
                    Summary · {formatStatus(item.status)}
                  </Text>
                  <Box paddingLeft={1} flexDirection="column">
                    <MarkdownText text={item.text} width={Math.max(20, props.width - 6)} />
                  </Box>
                </Box>
              );
            }
            case 'report': {
              const color = toneColor(item.tone);
              return (
                <Box
                  key={item.id}
                  flexDirection="column"
                  marginBottom={1}
                  paddingX={1}
                  borderStyle="round"
                  borderColor={color}
                >
                  <Text bold color={color}>
                    {item.title}
                  </Text>
                  <Text>{item.text}</Text>
                  {item.footer ? <Text dimColor>{item.footer}</Text> : null}
                </Box>
              );
            }
            case 'audit':
              return (
                <Box
                  key={item.id}
                  flexDirection="column"
                  marginY={1}
                  paddingX={1}
                  borderStyle="single"
                  borderColor="gray"
                >
                  <Text bold>Audit log</Text>
                  <Text dimColor>
                    {clipLines(
                      item.text,
                      30,
                      (remaining) =>
                        `… ${countLabel(remaining, 'more entry', 'more entries')} (see the audit file)`,
                    )}
                  </Text>
                </Box>
              );
            default:
              return null;
          }
        })}
      </Box>
    </Box>
  );
}
