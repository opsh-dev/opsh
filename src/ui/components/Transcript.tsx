import React from 'react';
import { Box, Text, useBoxMetrics, type DOMElement } from 'ink';
import type { TranscriptItem } from '../AppController.js';
import { countLabel, formatDuration, formatStatus, statusTone, type Tone } from '../format.js';
import { riskColor, theme } from '../theme.js';
import { MarkdownText } from './Markdown.js';
import {
  blockGapBefore,
  clipLines,
  groupTone,
  groupTranscript,
  hostLineCount,
  hostStatusLabel,
  hostStderr,
  hostStdout,
  toolParts,
  transcriptWindow,
  type HostOutputItem,
  type ToolGroup,
  type TranscriptBlock,
} from '../transcriptLayout.js';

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

function groupBorderColor(outputs: readonly HostOutputItem[]): string {
  const tone = groupTone(outputs);
  if (tone === 'error') return theme.error;
  if (tone === 'warning') return theme.warning;
  if (tone === 'success') return theme.success;
  return theme.faint;
}

function hostStatusColor(status: HostOutputItem['status']): string {
  if (status === 'ok') return theme.success;
  if (status === 'running' || status === 'timeout') return theme.warning;
  if (status === 'failed' || status === 'blocked') return theme.error;
  return theme.faint;
}

function hostStatusIcon(status: HostOutputItem['status']): string {
  if (status === 'ok') return '●';
  if (status === 'running') return '◐';
  if (status === 'timeout') return '!';
  if (status === 'failed') return '✗';
  if (status === 'blocked') return '■';
  return '○';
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

/** One host section inside a grouped tool block. */
const HostSection = React.memo(function HostSection(props: {
  item: HostOutputItem;
}): React.ReactElement {
  const { item } = props;
  const color = hostStatusColor(item.status);
  const stdout = hostStdout(item);
  const stderr = hostStderr(item);
  const hasBoth = Boolean(stdout && stderr);
  const lines = hostLineCount(item);
  return (
    <Box flexDirection="column">
      <Text>
        <Text color={color}>{hostStatusIcon(item.status)} </Text>
        <Text bold color={theme.text}>
          {item.host}
        </Text>
        <Text color={theme.faint}> · </Text>
        <Text color={color}>{hostStatusLabel(item)}</Text>
        {item.durationMs > 0 ? <Text color={theme.faint}> · {formatDuration(item.durationMs)}</Text> : null}
        {item.collapsed ? (
          <Text color={theme.faint}>
            {' '}
            · {lines > 0 ? `${countLabel(lines, 'line')} hidden · ` : ''}ctrl+o
          </Text>
        ) : null}
      </Text>
      {!item.collapsed ? (
        <Box flexDirection="column" paddingLeft={2}>
          {item.status === 'running' ? <Text color={theme.warning}>… streaming</Text> : null}
          {item.skippedReason ? (
            <Text color={theme.faint}>
              {item.status === 'blocked' ? 'reason: ' : 'skipped: '}
              {item.skippedReason}
            </Text>
          ) : null}
          {item.error ? <Text color={theme.error}>{item.error}</Text> : null}
          {hasBoth ? <Text color={theme.faint}>stdout</Text> : null}
          {stdout ? <Text>{stdout}</Text> : null}
          {hasBoth ? <Text color={theme.error}>stderr</Text> : null}
          {stderr ? <Text color={theme.error}>{stderr}</Text> : null}
          {!stdout && !stderr && item.status !== 'running' && !item.skippedReason && !item.error ? (
            <Text color={theme.faint}>(no output)</Text>
          ) : null}
        </Box>
      ) : null}
    </Box>
  );
});

/** A tool call and all of its host results, framed by one status rail. */
const ToolGroupBlock = React.memo(function ToolGroupBlock(props: {
  group: ToolGroup;
}): React.ReactElement {
  const { group } = props;
  const parts = toolParts(group.tool);
  const byUser = group.tool.byUser === true;
  const border = groupBorderColor(group.outputs);
  const totalHosts = Math.max(group.tool.hosts?.length ?? 0, group.outputs.length);
  const hostCount = `${totalHosts} ${totalHosts === 1 ? 'host' : 'hosts'}`;
  const userLine = byUser ? (group.tool.userCommand ?? parts.summary) : undefined;
  const shellLine = !byUser && parts.isCommand ? parts.summary : undefined;
  return (
    <Box
      flexDirection="column"
      borderStyle="single"
      borderTop={false}
      borderRight={false}
      borderBottom={false}
      borderColor={border}
      paddingLeft={1}
    >
      <Box justifyContent="space-between">
        <Text wrap="truncate-end">
          {byUser ? (
            <Text bold color={theme.muted}>
              You
            </Text>
          ) : (
            <>
              <Text color={theme.muted}>{parts.icon} </Text>
              <Text bold color={theme.text}>
                {parts.label}
              </Text>
            </>
          )}
          {parts.risk ? <Text color={riskColor(parts.risk)}>  {parts.risk}</Text> : null}
          {!byUser && !parts.isCommand && parts.summary ? (
            <Text color={theme.muted}>  {parts.summary}</Text>
          ) : null}
        </Text>
        <Text color={theme.faint}> {hostCount}</Text>
      </Box>
      {userLine ? (
        <Text bold color={theme.text}>
          {userLine}
        </Text>
      ) : shellLine ? (
        <Text>
          <Text color={theme.accent}>$ </Text>
          <Text>{shellLine}</Text>
        </Text>
      ) : null}
      {group.outputs.length > 0 ? <Text> </Text> : null}
      {group.outputs.map((item, index) => (
        <Box
          key={item.id}
          flexDirection="column"
          marginBottom={index < group.outputs.length - 1 ? 1 : 0}
        >
          <HostSection item={item} />
        </Box>
      ))}
    </Box>
  );
});

/**
 * Legacy standalone host block. Host results normally render inside a
 * ToolGroupBlock; this path covers a result that arrives without a tool call.
 */
const HostOutput = React.memo(function HostOutput(props: {
  item: Extract<TranscriptItem, { kind: 'host-output' }>;
}): React.ReactElement {
  const { item } = props;
  const color = hostStatusColor(item.status);
  const label = outputStatusLabel(item);
  const stdoutLines = lineCount(item.stdout);
  const stderrLines = lineCount(item.stderr);
  const totalLines = stdoutLines + stderrLines;
  const hasBoth = stdoutLines > 0 && stderrLines > 0;

  return (
    <Box flexDirection="column">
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
            {item.skippedReason ? (
            <Text color={theme.faint}>
              {item.status === 'blocked' ? 'reason: ' : 'skipped: '}
              {item.skippedReason}
            </Text>
          ) : null}
            {item.error ? <Text color={theme.error}>{item.error}</Text> : null}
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
            {!item.stdout && !item.stderr && item.status !== 'running' && !item.skippedReason && !item.error ? (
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
    <Box flexDirection="column">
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
  const parts = toolParts(props.item);
  return (
    <Text>
      <Text color={theme.muted}>{parts.icon} </Text>
      <Text bold color={theme.purple}>
        {parts.label}
      </Text>
      {parts.risk ? <Text color={riskColor(parts.risk)}> [{parts.risk}]</Text> : null}
      <Text> {parts.summary}</Text>
    </Text>
  );
});

const CommandBlock = React.memo(function CommandBlock(props: {
  item: Extract<TranscriptItem, { kind: 'command' }>;
  width: number;
}): React.ReactElement {
  const tone = props.item.tone ?? 'info';
  const rail =
    tone === 'error'
      ? theme.error
      : tone === 'warn'
        ? theme.warning
        : tone === 'success'
          ? theme.success
          : theme.accent;
  const textColor = tone === 'error' ? theme.error : tone === 'warn' ? theme.warning : undefined;
  const bodyWidth = Math.max(20, props.width - 4);
  return (
    <Box
      flexDirection="column"
      borderStyle="single"
      borderTop={false}
      borderRight={false}
      borderBottom={false}
      borderColor={rail}
      paddingLeft={1}
    >
      <Text bold color={theme.muted}>
        You
      </Text>
      <Text bold color={theme.text}>
        {props.item.command}
      </Text>
      {props.item.text ? <Text> </Text> : null}
      {props.item.text ? (
        props.item.format === 'markdown' ? (
          <MarkdownText text={props.item.text} width={bodyWidth} />
        ) : (
          <Text color={textColor}>{props.item.text}</Text>
        )
      ) : null}
      {props.item.footer && props.item.text ? <Text> </Text> : null}
      {props.item.footer ? <Text color={theme.faint}>{props.item.footer}</Text> : null}
    </Box>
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
  const visibleItems = React.useMemo(
    () =>
      props.showThinking
        ? props.items
        : props.items.filter((item) => item.kind !== 'thinking' || item.streaming),
    [props.items, props.showThinking],
  );
  const blocks = React.useMemo(() => groupTranscript(visibleItems), [visibleItems]);
  // Keep the scroll model anchored to the full transcript area even when an
  // overlay covers its bottom rows. Changing the measured height here would
  // move the transcript as the overlay appears and disappears.
  const viewportHeight = props.height;
  const visibleHeight = Math.max(1, props.height - (props.bottomInset ?? 0));
  const window = transcriptWindow(
    blocks,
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
  const rendered = blocks.slice(window.start, window.end);
  const bodyWidth = Math.max(20, props.width - 4);

  const renderBlock = (item: TranscriptBlock): React.ReactNode => {
    switch (item.kind) {
      case 'tool-group':
        return <ToolGroupBlock group={item} />;
      case 'user':
        return (
          <Box
            flexDirection="column"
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
          <Box flexDirection="column">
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
        return <ThinkingBlock item={item} show={props.showThinking} />;
      case 'notice':
        return <Notice item={item} />;
      case 'command':
        return <CommandBlock item={item} width={props.width} />;
      case 'tool':
        return <ToolLine item={item} />;
      case 'plan': {
        const color = statusColor(item.status);
        return (
          <Box flexDirection="column" paddingX={1} borderStyle="single" borderColor={theme.border}>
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
        return <HostOutput item={item} />;
      case 'summary': {
        const color = statusColor(item.status);
        return (
          <Box flexDirection="column" paddingX={1} borderStyle="single" borderColor={theme.border}>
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
          <Box flexDirection="column" paddingX={1} borderStyle="single" borderColor={theme.border}>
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
          <Box flexDirection="column" paddingX={1} borderStyle="single" borderColor={theme.border}>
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
  };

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
        {blocks.length === 0 ? <Welcome width={props.width} /> : null}
        {rendered.map((item, offset) => {
          const globalIndex = window.start + offset;
          const gap = blockGapBefore(globalIndex > 0 ? blocks[globalIndex - 1] : undefined, item);
          const last = globalIndex === blocks.length - 1;
          return (
            <Box key={item.id} flexDirection="column" marginTop={gap} marginBottom={last ? 1 : 0}>
              {renderBlock(item)}
            </Box>
          );
        })}
      </Box>
    </Box>
  );
});
