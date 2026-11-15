import React from 'react';
import { Box, Text, useBoxMetrics, type DOMElement } from 'ink';
import type { TranscriptItem } from '../AppController.js';
import { countLabel, formatDuration, formatStatus, statusTone, type Tone } from '../format.js';
import { riskColor, theme } from '../theme.js';
import { MarkdownText } from './Markdown.js';
import { clipLines, transcriptWindow } from '../transcriptLayout.js';

function toneColor(tone: Tone | undefined): string {
  if (tone === 'error') return theme.error;
  if (tone === 'warn') return theme.warning;
  if (tone === 'success') return theme.success;
  return theme.info;
}

function statusColor(status: string): string {
  if (status === 'skipped' || status === 'blocked' || status === 'cancelled') return theme.faint;
  return toneColor(statusTone(status));
}

function lineCount(text: string): number {
  if (!text) return 0;
  return text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length;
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

const HostOutput = React.memo(function HostOutput(props: {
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
        <Text color={theme.faint}>{item.collapsed ? '▸' : '▾'} </Text>
        <Text bold color={theme.text}>
          {item.host}
        </Text>
        <Text color={theme.faint}> · </Text>
        <Text color={color}>{label}</Text>
        {item.durationMs > 0 ? <Text color={theme.faint}> · {formatDuration(item.durationMs)}</Text> : null}
        {item.collapsed ? (
          <Text color={theme.faint}>
            {' '}
            · {totalLines > 0 ? `${countLabel(totalLines, 'line')} hidden · ` : ''}ctrl+o
          </Text>
        ) : null}
      </Text>
      <Box flexDirection="column" paddingLeft={2}>
        <Text>
          <Text color={theme.accent}>$ </Text>
          <Text>{item.command}</Text>
        </Text>
        {!item.collapsed ? (
          <>
            {item.status === 'running' ? <Text color={theme.warning}>… streaming</Text> : null}
            {item.skippedReason ? <Text color={theme.faint}>skipped: {item.skippedReason}</Text> : null}
            {hasBoth ? <Text color={theme.faint}>stdout</Text> : null}
            {item.stdout ? (
              <Text>
                {clipLines(
                  item.stdout,
                  120,
                  (remaining) => `… ${countLabel(remaining, 'more line')} (full output is saved with the task)`,
                )}
              </Text>
            ) : null}
            {hasBoth ? <Text color={theme.error}>stderr</Text> : null}
            {item.stderr ? (
              <Text color={theme.error}>
                {clipLines(
                  item.stderr,
                  60,
                  (remaining) => `… ${countLabel(remaining, 'more line')} (full output is saved with the task)`,
                )}
              </Text>
            ) : null}
            {!item.stdout && !item.stderr && item.status !== 'running' && !item.skippedReason ? (
              <Text color={theme.faint}>(no output)</Text>
            ) : null}
          </>
        ) : null}
      </Box>
    </Box>
  );
});

const Notice = React.memo(function Notice(props: {
  item: Extract<TranscriptItem, { kind: 'notice' }>;
}): React.ReactElement {
  const { item } = props;
  const color = toneColor(item.tone);
  const lines = item.text.replace(/\r\n/g, '\n').split('\n');
  const strong = item.tone === 'error' || item.tone === 'warn';
  if (lines.length === 1) {
    return (
      <Text>
        <Text color={color}>• </Text>
        <Text bold={strong}>{item.text}</Text>
      </Text>
    );
  }
  return (
    <Box flexDirection="column">
      <Text bold={strong}>
        <Text color={color}>• </Text>
        <Text>{lines[0]}</Text>
      </Text>
      <Box flexDirection="column" paddingLeft={2}>
        {lines.slice(1).map((line, index) => (
          <Text key={index}>{line || ' '}</Text>
        ))}
      </Box>
    </Box>
  );
});

const ThinkingBlock = React.memo(function ThinkingBlock(props: {
  item: Extract<TranscriptItem, { kind: 'thinking' }>;
  show: boolean;
}): React.ReactElement | null {
  if (!props.show) {
    return props.item.streaming ? <Text color={theme.faint}>◇ thinking…</Text> : null;
  }
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text color={theme.muted}>◇ thinking{props.item.streaming ? '…' : ''}</Text>
      <Box paddingLeft={2}>
        <Text color={theme.faint}>
          {clipLines(
            props.item.text,
            200,
            (remaining) => `… ${countLabel(remaining, 'more line')} hidden`,
          )}
        </Text>
      </Box>
    </Box>
  );
});

const ToolLine = React.memo(function ToolLine(props: {
  item: Extract<TranscriptItem, { kind: 'tool' }>;
}): React.ReactElement {
  const { item } = props;
  const match = /^(read-only|modifying|destructive):\s*([\s\S]*)$/.exec(item.text);
  const risk = item.risk ?? match?.[1];
  const summary = match?.[2] ?? item.text;
  return (
    <Text>
      <Text color={theme.purple}>▸ </Text>
      <Text bold color={theme.purple}>
        {item.tool ?? 'tool'}
      </Text>
      {risk ? <Text color={riskColor(risk)}> [{risk}]</Text> : null}
      <Text> {summary}</Text>
    </Text>
  );
});

const Welcome = React.memo(function Welcome(props: { width: number }): React.ReactElement {
  const compact = props.width < 64;
  return (
    <Box flexDirection="column" marginTop={1} marginBottom={1}>
      <Text>
        <Text bold color={theme.accent}>
          ❯
        </Text>
        <Text bold color={theme.text}>
          {' '}
          opsh
        </Text>
        <Text color={theme.muted}> · operator shell</Text>
      </Text>
      <Text color={theme.muted}>
        {compact
          ? 'Describe a task to plan and run across your hosts.'
          : 'Describe an operational task. opsh plans it, runs it across your hosts, and reports back.'}
      </Text>
      <Box flexDirection="column" marginTop={1}>
        <Text>
          <Text color={theme.accent}>/target</Text>
          <Text color={theme.muted}> choose the hosts a task may touch</Text>
        </Text>
        <Text>
          <Text color={theme.accent}>/run</Text>
          <Text color={theme.muted}> run a command without a model</Text>
        </Text>
        <Text>
          <Text color={theme.accent}>/help</Text>
          <Text color={theme.muted}> commands and keys</Text>
        </Text>
      </Box>
      <Box marginTop={1}>
        <Text color={theme.faint}>Space toggles a host in the sidebar · review the plan before commands run.</Text>
      </Box>
    </Box>
  );
});

export const Transcript = React.memo(function Transcript(props: {
  items: TranscriptItem[];
  width: number;
  height: number;
  scrollBack: number;
  showThinking: boolean;
  /** Rows on the bottom covered by an overlay (for example, slash suggestions). */
  bottomInset?: number;
  onMaxScrollBack?: (max: number) => void;
}): React.ReactElement {
  const contentRef = React.useRef<DOMElement>(null);
  const content = useBoxMetrics(contentRef);
  // Keep the scroll model anchored to the full transcript area even when an
  // overlay covers its bottom rows. Changing the measured height here would
  // move the transcript as the overlay appears and disappears.
  const viewportHeight = props.height;
  const visibleHeight = Math.max(1, props.height - (props.bottomInset ?? 0));
  const window = transcriptWindow(
    props.items,
    props.width,
    viewportHeight,
    props.scrollBack,
    props.showThinking,
  );
  const maxScrollBack = window.maxScrollBack;
  let offset = window.offset;
  if (content.hasMeasured) {
    // Estimated heights can drift by a line. Never let the rendered window
    // fall short of the viewport; at the bottom, align the true last line.
    offset = window.atBottom
      ? Math.max(0, content.height - viewportHeight)
      : Math.min(offset, Math.max(0, content.height - viewportHeight));
  }
  const rendered = props.items.slice(window.start, window.end);
  const bodyWidth = Math.max(20, props.width - 4);

  React.useEffect(() => {
    props.onMaxScrollBack?.(maxScrollBack);
  }, [maxScrollBack, props.onMaxScrollBack]);

  return (
    <Box
      flexDirection="column"
      minHeight={0}
      height={visibleHeight}
      overflow="hidden"
    >
      <Box ref={contentRef} flexDirection="column" flexShrink={0} paddingX={1} marginTop={-offset}>
        {props.items.length === 0 ? <Welcome width={props.width} /> : null}
        {rendered.map((item) => {
          switch (item.kind) {
            case 'user':
              return (
                <Box
                  key={item.id}
                  flexDirection="column"
                  marginBottom={1}
                  borderStyle="single"
                  borderTop={false}
                  borderRight={false}
                  borderBottom={false}
                  borderColor={theme.accent}
                  paddingLeft={1}
                >
                  <Text bold color={theme.muted}>
                    You
                  </Text>
                  <Text>{item.text}</Text>
                </Box>
              );
            case 'assistant':
              return (
                <Box key={item.id} flexDirection="column" marginBottom={1}>
                  <Text>
                    <Text color={theme.accent}>◆ </Text>
                    <Text bold color={theme.text}>
                      opsh
                    </Text>
                    {item.streaming ? (
                      <Text>
                        <Text color={theme.warning}> · responding</Text>
                        <Text color={theme.accent}>▌</Text>
                      </Text>
                    ) : null}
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
                  borderStyle="single"
                  borderColor={theme.border}
                >
                  <Text>
                    <Text bold color={theme.text}>
                      Plan
                    </Text>
                    <Text color={color}> · {formatStatus(item.status)}</Text>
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
                  borderColor={theme.border}
                >
                  <Text>
                    <Text bold color={theme.text}>
                      Summary
                    </Text>
                    <Text color={color}> · {formatStatus(item.status)}</Text>
                  </Text>
                  <Box paddingLeft={1} flexDirection="column">
                    <MarkdownText text={item.text} width={Math.max(20, props.width - 6)} />
                  </Box>
                </Box>
              );
            }
            case 'report': {
              const color = item.tone === 'info' || item.tone === undefined ? theme.accent : toneColor(item.tone);
              return (
                <Box
                  key={item.id}
                  flexDirection="column"
                  marginBottom={1}
                  paddingX={1}
                  borderStyle="single"
                  borderColor={theme.border}
                >
                  <Text bold color={color}>
                    {item.title}
                  </Text>
                  <Text>{item.text}</Text>
                  {item.footer ? <Text color={theme.faint}>{item.footer}</Text> : null}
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
                  borderColor={theme.border}
                >
                  <Text bold color={theme.muted}>
                    Audit log
                  </Text>
                  <Text color={theme.faint}>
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
});
