import React from 'react';
import type { BoxRenderable, ScrollBoxRenderable, SyntaxStyle } from '@opentui/core';
import { useRenderer } from '@opentui/react';
import type { AgentTurnRetryState } from '../state.js';
import type { TranscriptItem } from '../types.js';
import { policyColor, riskColor, runningColor, toneColor } from '../theme.js';
import { GLYPHS, KEY_LABELS, SPACING } from '../design.js';
import { hostOutputStyle } from '../hostStatus.js';
import { countLabel, formatDuration, formatStatus, promptLabel } from '../format.js';
import {
  groupTone,
  hostLineCount,
  hostStatusLabel,
  hostStderr,
  hostStdout,
  hostTailPreview,
  retrySummaryLine,
  toolParts,
  toolStepLine,
  turnSummaryLine,
  TURN_SPINNER_FRAMES,
  type CommandResultSection,
  type CommandTurnBlock,
  type HostOutputItem,
  type ThinkingItem,
  type ToolGroup,
  type TranscriptBlock,
} from '../transcriptModel.js';
import type { TranscriptRow } from '../transcriptRows.js';
import { RowHeights, rowSpan, rowWindow, type RowWindow } from '../virtualRows.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

function railColor(theme: ReturnType<typeof useTheme>, group: ToolGroup): string {
  const tone = groupTone(group.outputs);
  if (tone === 'error') return theme.text.feedback.error.base;
  if (tone === 'warning') return theme.text.feedback.warning.base;
  if (tone === 'success') return theme.text.feedback.success.base;
  return theme.text.faint;
}

/** Subtle alternating surface so adjacent host outputs are easy to scan. */
function hostSurface(theme: ReturnType<typeof useTheme>, host: string): string {
  let hash = 0;
  for (const char of host) hash = (hash + char.codePointAt(0)!) % 2;
  return hash === 0 ? theme.background.raised.base : theme.background.raised.high;
}

function Rail(props: {
  color: string;
  children: React.ReactNode;
  pad?: number;
  background?: string;
}): React.ReactNode {
  return (
    <box
      border={['left']}
      borderColor={props.color}
      backgroundColor={props.background}
      paddingLeft={props.pad ?? SPACING.xs}
      flexDirection="column"
    >
      {props.children}
    </box>
  );
}

function Markdown(props: {
  content: string;
  syntaxStyle: SyntaxStyle;
  streaming?: boolean;
}): React.ReactNode {
  return (
    <markdown
      content={props.content}
      syntaxStyle={props.syntaxStyle}
      streaming={props.streaming}
      conceal
    />
  );
}

function useActiveTicker(active: boolean): void {
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setTick((tick) => tick + 1), 120);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [active]);
}

/** Layout and expansion state that outlives the rows it describes. */
export class TranscriptViewState {
  readonly heights = new RowHeights();
  readonly expanded = new Map<string, boolean>();
}

const ViewStateContext = React.createContext(new TranscriptViewState());

/** Like `useState`, but rows keep their state while they are scrolled away. */
function useExpanded(id: string, initial: boolean): [boolean, () => void] {
  const { expanded } = React.useContext(ViewStateContext);
  const [value, setValue] = React.useState(expanded.get(id) ?? initial);
  const toggle = (): void => {
    expanded.set(id, !value);
    setValue(!value);
  };
  return [value, toggle];
}

const WELCOME_COMMANDS: ReadonlyArray<readonly [string, string]> = [
  ['/target', 'Choose target hosts'],
  ['/hosts', 'Manage hosts and groups'],
  ['/run', 'Run a command directly'],
  ['/models', 'Choose a model'],
  ['/help', 'Browse commands and keys'],
];

/** Launch guidance: orient the operator without a banner box. */
function Welcome(): React.ReactNode {
  const theme = useTheme();
  return (
    <box flexDirection="column" paddingY={SPACING.xs}>
      <text
        attributes={textAttributes({ bold: true })}
        fg={theme.text.base}
        wrapMode="none"
        truncate
      >
        Welcome to opsh
      </text>
      <text fg={theme.text.muted} wrapMode="none" truncate>
        Ask the agent to operate your servers, or run a command directly.
      </text>
      <text> </text>
      {WELCOME_COMMANDS.map(([command, description]) => (
        <text key={command} wrapMode="none" truncate>
          <span fg={theme.hue.accent[200]}>{command.padEnd(10)}</span>
          <span fg={theme.text.muted}>{description}</span>
        </text>
      ))}
      <text> </text>
      <text fg={theme.text.faint} wrapMode="none" truncate>
        <span fg={theme.text.muted}>{KEY_LABELS.ctrlP}</span> command palette
        {GLYPHS.separator}type / for commands
      </text>
    </box>
  );
}

/** Left accent bar and subtle fill framing the operator's prompt. */
function UserPrompt(props: { item: Extract<TranscriptItem, { kind: 'user' }> }): React.ReactNode {
  const theme = useTheme();
  const queued = props.item.queued === true;
  const color = queued
    ? theme.text.muted
    : props.item.mode
      ? policyColor(theme, props.item.mode)
      : theme.hue.accent[200];
  return (
    <Rail color={color} background={theme.background.raised.base}>
      <text attributes={textAttributes({ bold: true })}>
        <span fg={color}>{queued ? 'Queued' : promptLabel(props.item.mode)}</span>
      </text>
      <text wrapMode="word" fg={queued ? theme.text.muted : theme.text.base}>{props.item.text}</text>
    </Rail>
  );
}

const HostSection = React.memo(function HostSection(props: {
  item: HostOutputItem;
  compact?: boolean;
}): React.ReactNode {
  const theme = useTheme();
  const { item } = props;
  const style = hostOutputStyle(theme, item.status);
  const duration = item.durationMs > 0 ? ` · ${formatDuration(item.durationMs)}` : '';
  const lines = item.collapsed ? hostLineCount(item) : 0;
  const hidden = item.collapsed
    ? ` · ${lines > 0 ? `${countLabel(lines, 'line')} hidden · ` : ''}${KEY_LABELS.ctrlO}`
    : '';
  const stdout = item.collapsed || props.compact ? '' : hostStdout(item);
  const stderr = item.collapsed || props.compact ? '' : hostStderr(item);
  const both = Boolean(stdout && stderr);
  const tail = item.collapsed || !props.compact ? undefined : hostTailPreview(item);
  return (
    <box
      flexDirection="column"
      paddingLeft={SPACING.sm}
      backgroundColor={hostSurface(theme, item.host)}
    >
      <text wrapMode="word" fg={theme.text.base}>
        <span fg={style.color}>{style.icon} </span>
        <span attributes={textAttributes({ bold: true })} fg={theme.text.base}>{item.host}</span>
        <span fg={theme.text.faint}> · {hostStatusLabel(item)}{duration}{hidden}</span>
      </text>
      {item.collapsed ? null : props.compact ? (
        <>
          {item.status === 'running' ? <text fg={runningColor(theme)}>{GLYPHS.ellipsis} streaming</text> : null}
          {item.skippedReason ? (
            <text wrapMode="word" fg={theme.text.faint}>
              {item.status === 'blocked' ? 'reason: ' : 'skipped: '}
              {item.skippedReason}
            </text>
          ) : null}
          {item.error ? <text wrapMode="word" fg={theme.text.feedback.error.base}>{item.error}</text> : null}
          {tail && tail.earlier > 0 ? (
            <text fg={theme.text.faint}>({countLabel(tail.earlier, 'earlier line')})</text>
          ) : null}
          {tail?.text ? <text wrapMode="word" fg={theme.text.base}>{tail.text}</text> : null}
          {!tail?.text && item.status !== 'running' && !item.skippedReason && !item.error ? (
            <text fg={theme.text.faint}>(no output)</text>
          ) : null}
        </>
      ) : (
        <>
          {item.status === 'running' ? <text fg={runningColor(theme)}>{GLYPHS.ellipsis} streaming</text> : null}
          {item.skippedReason ? (
            <text wrapMode="word" fg={theme.text.faint}>
              {item.status === 'blocked' ? 'reason: ' : 'skipped: '}
              {item.skippedReason}
            </text>
          ) : null}
          {item.error ? <text wrapMode="word" fg={theme.text.feedback.error.base}>{item.error}</text> : null}
          {both ? <text fg={theme.text.faint}>stdout</text> : null}
          {stdout ? <text wrapMode="word" fg={theme.text.base}>{stdout}</text> : null}
          {both ? <text fg={theme.text.feedback.error.base}>stderr</text> : null}
          {stderr ? <text wrapMode="word" fg={theme.text.feedback.error.base}>{stderr}</text> : null}
          {!stdout && !stderr && item.status !== 'running' && !item.skippedReason && !item.error ? (
            <text fg={theme.text.faint}>(no output)</text>
          ) : null}
        </>
      )}
    </box>
  );
});

function ToolGroupBlock(props: {
  group: ToolGroup;
  syntaxStyle: SyntaxStyle;
  compact?: boolean;
}): React.ReactNode {
  const theme = useTheme();
  const { group } = props;
  const parts = toolParts(group.tool);
  const totalHosts = Math.max(group.tool.hosts?.length ?? 0, group.outputs.length);
  const hostCount = `${totalHosts} ${totalHosts === 1 ? 'host' : 'hosts'}`;

  if (group.tool.byUser === true) {
    // `/run` keeps its operator prompt in the normal You box, with the grouped
    // host result directly underneath.
    return (
      <box flexDirection="column">
        <UserPrompt
          item={{
            id: `prompt-${group.id}`,
            kind: 'user',
            text: group.tool.userCommand ?? parts.summary,
            at: group.tool.at,
            ...(group.tool.userMode ? { mode: group.tool.userMode } : {}),
          }}
        />
        <box marginTop={SPACING.xs}>
          <Rail color={railColor(theme, group)}>
            <text wrapMode="word" fg={theme.text.base}>{toolStepLine(group)}</text>
            {group.outputs.length > 0 ? <text> </text> : null}
            {group.outputs.map((item, index) => (
              <React.Fragment key={item.id}>
                <HostSection item={item} compact={props.compact} />
                {index < group.outputs.length - 1 ? <text> </text> : null}
              </React.Fragment>
            ))}
          </Rail>
        </box>
      </box>
    );
  }

  const shellLine = parts.isCommand ? parts.summary : undefined;
  return (
    <Rail color={railColor(theme, group)}>
      <text wrapMode="word" fg={theme.text.base}>
        {props.compact ? (
          <span fg={theme.text.base}>{toolStepLine(group)}</span>
        ) : (
          <>
            <span fg={theme.text.muted}>{parts.icon} </span>
            <span attributes={textAttributes({ bold: true })} fg={theme.text.base}>{parts.label}</span>
            {parts.risk ? <span fg={riskColor(theme, parts.risk)}>  {parts.risk}</span> : null}
            {!parts.isCommand && parts.summary ? (
              <span fg={theme.text.muted}>  {parts.summary}</span>
            ) : null}
            <span fg={theme.text.faint}>  {hostCount}</span>
          </>
        )}
      </text>
      {shellLine && !props.compact ? (
        <text wrapMode="word" fg={theme.text.base}><span fg={theme.hue.accent[200]}>{GLYPHS.command} </span>{shellLine}</text>
      ) : null}
      {group.outputs.length > 0 ? <text> </text> : null}
      {group.outputs.map((item, index) => (
        <React.Fragment key={item.id}>
          <HostSection item={item} compact={props.compact} />
          {index < group.outputs.length - 1 ? <text> </text> : null}
        </React.Fragment>
      ))}
    </Rail>
  );
}

const StandaloneHost = React.memo(function StandaloneHost(props: {
  item: HostOutputItem;
}): React.ReactNode {
  const theme = useTheme();
  const { item } = props;
  const style = hostOutputStyle(theme, item.status);
  const stdout = item.collapsed ? '' : hostStdout(item);
  const stderr = item.collapsed ? '' : hostStderr(item);
  const both = Boolean(stdout && stderr);
  return (
    <box flexDirection="column" backgroundColor={hostSurface(theme, item.host)}>
      <text wrapMode="word" fg={theme.text.base}>
        <span fg={theme.text.faint}>{item.collapsed ? `${GLYPHS.collapse} ` : `${GLYPHS.expand} `}</span>
        <span attributes={textAttributes({ bold: true })} fg={theme.text.base}>{item.host}</span>
        <span fg={theme.text.faint}>{GLYPHS.separator}</span>
        <span fg={style.color}>{hostStatusLabel(item)}</span>
        {item.durationMs > 0 ? <span fg={theme.text.faint}> · {formatDuration(item.durationMs)}</span> : null}
        {item.collapsed ? <span fg={theme.text.faint}>{GLYPHS.separator}</span> : null}
      </text>
      <text wrapMode="word" fg={theme.text.base}><span fg={theme.hue.accent[200]}>{GLYPHS.command} </span>{item.command}</text>
      {item.collapsed ? null : (
        <box flexDirection="column" paddingLeft={SPACING.sm}>
          {item.status === 'running' ? <text fg={runningColor(theme)}>{GLYPHS.ellipsis} streaming</text> : null}
          {item.skippedReason ? <text wrapMode="word" fg={theme.text.faint}>{item.skippedReason}</text> : null}
          {item.error ? <text wrapMode="word" fg={theme.text.feedback.error.base}>{item.error}</text> : null}
          {both ? <text fg={theme.text.faint}>stdout</text> : null}
          {stdout ? <text wrapMode="word" fg={theme.text.base}>{stdout}</text> : null}
          {both ? <text fg={theme.text.feedback.error.base}>stderr</text> : null}
          {stderr ? <text wrapMode="word" fg={theme.text.feedback.error.base}>{stderr}</text> : null}
        </box>
      )}
    </box>
  );
});

/** A reasoning row inside the expanded execution block. */
function ReasoningRow(props: { item: ThinkingItem }): React.ReactNode {
  const theme = useTheme();
  const { item } = props;
  // Reasoning rows stay compact until clicked; their text needs no extra
  // global toggle once the row itself is expanded.
  const [expanded, toggle] = useExpanded(props.item.id, false);
  const duration =
    item.durationMs && item.durationMs > 0
      ? `${GLYPHS.separator}${formatDuration(item.durationMs)}`
      : item.streaming
        ? `${GLYPHS.separator}${GLYPHS.ellipsis}`
        : '';
  return (
    <box flexDirection="column" onMouseDown={toggle}>
      <text wrapMode="word">
        <span fg={theme.border.base}>{expanded ? GLYPHS.minus : GLYPHS.plus} </span>
        <span fg={theme.text.faint}>Thought{duration}</span>
      </text>
      {expanded ? (
        <box paddingLeft={SPACING.sm}>
          <text wrapMode="word" fg={theme.text.faint}>{item.text}</text>
        </box>
      ) : null}
    </box>
  );
}

function ToolStep(props: { group: ToolGroup }): React.ReactNode {
  const theme = useTheme();
  // Tool/command blocks start expanded; clicking the header collapses the
  // per-host output without hiding the whole turn.
  const [expanded, toggle] = useExpanded(props.group.id, true);
  return (
    <Rail
      color={
        props.group.outputs.length > 0
          ? railColor(theme, props.group)
          : theme.border.base
      }
    >
      <box
        flexDirection="column"
        onMouseDown={(event) => {
          event.stopPropagation?.();
          toggle();
        }}
      >
        <text wrapMode="word">
          <span fg={theme.text.faint}>{expanded ? `${GLYPHS.expand} ` : `${GLYPHS.collapse} `}</span>
          <span fg={theme.text.base}>{toolStepLine(props.group)}</span>
        </text>
      </box>
      {expanded ? (
        <box flexDirection="column">
          {props.group.outputs.map((item) => (
            <HostSection key={item.id} item={item} compact />
          ))}
        </box>
      ) : null}
    </Rail>
  );
}

function PlanStep(props: { item: Extract<TranscriptItem, { kind: 'plan' }>; syntaxStyle: SyntaxStyle }): React.ReactNode {
  const theme = useTheme();
  return (
    <box flexDirection="column">
      <text>
        <span fg={theme.hue.accent[200]}>{GLYPHS.plan} plan</span>
        <span fg={theme.text.faint}> · {formatStatus(props.item.status)}</span>
      </text>
      <box paddingLeft={SPACING.sm}>
        <Markdown content={props.item.text} syntaxStyle={props.syntaxStyle} />
      </box>
    </box>
  );
}

function StepBlock(props: {
  block: TranscriptBlock;
  syntaxStyle: SyntaxStyle;
}): React.ReactNode {
  const { block } = props;
  if (block.kind === 'assistant') {
    // Narrative between tool calls is part of the chronological trace and
    // renders as plain assistant text, never with a wrapper header.
    return <Markdown content={block.text} syntaxStyle={props.syntaxStyle} streaming={block.streaming} />;
  }
  if (block.kind === 'thinking') {
    return <ReasoningRow item={block} />;
  }
  if (block.kind === 'tool-group') return <ToolStep group={block} />;
  if (block.kind === 'tool') {
    return (
      <ToolStep
        group={{ kind: 'tool-group', id: `step-${block.id}`, tool: block, outputs: [] }}
      />
    );
  }
  if (block.kind === 'host-output') return <HostSection item={block} compact />;
  if (block.kind === 'plan') return <PlanStep item={block} syntaxStyle={props.syntaxStyle} />;
  return <Block block={block} syntaxStyle={props.syntaxStyle} />;
}

/** Collapsed execution summary; the click target mirrors Ctrl+O. */
function TurnSummary(props: {
  row: Extract<TranscriptRow, { kind: 'summary' }>;
  onToggleTurn?: (id: string) => void;
}): React.ReactNode {
  const theme = useTheme();
  const { row } = props;
  const active = row.finishedAt === undefined;
  useActiveTicker(active);
  const spinner = active
    ? TURN_SPINNER_FRAMES[Math.floor(Date.now() / 120) % TURN_SPINNER_FRAMES.length]!
    : GLYPHS.ready;
  const line = turnSummaryLine({ ...row, counts: row }, { spinner, showHint: row.showHint });
  return (
    <box
      flexDirection="column"
      onMouseDown={(event) => {
        event.stopPropagation?.();
        props.onToggleTurn?.(row.turnId);
      }}
    >
      <text wrapMode="word">
        <span fg={active ? theme.hue.accent[200] : theme.text.muted}>{line}</span>
      </text>
    </box>
  );
}

function CommandSectionView(props: {
  section: CommandResultSection;
  syntaxStyle: SyntaxStyle;
}): React.ReactNode {
  const theme = useTheme();
  const { section } = props;
  switch (section.kind) {
    case 'text':
      return <text wrapMode="word" fg={theme.text.base}>{section.text}</text>;
    case 'markdown':
      return <Markdown content={section.text} syntaxStyle={props.syntaxStyle} />;
    case 'notice':
      return (
        <text wrapMode="word">
          <span fg={toneColor(theme, section.tone)}>{GLYPHS.notice} </span>
          <span fg={section.tone === 'error' ? theme.text.feedback.error.base : section.tone === 'warn' ? theme.text.feedback.warning.base : theme.text.base}>
            {section.text}
          </span>
        </text>
      );
    case 'report':
      return (
        <box flexDirection="column">
          <text attributes={textAttributes({ bold: true })} fg={toneColor(theme, section.tone)}>
            {section.title}
          </text>
          <box paddingLeft={SPACING.sm}>
            {section.format === 'markdown' ? (
              <Markdown content={section.text} syntaxStyle={props.syntaxStyle} />
            ) : (
              <text wrapMode="word" fg={theme.text.base}>{section.text}</text>
            )}
          </box>
          {section.footer ? <text fg={theme.text.faint}>{section.footer}</text> : null}
        </box>
      );
    case 'plan':
      return (
        <box flexDirection="column">
          <text>
            <span fg={theme.hue.accent[200]}>{GLYPHS.plan} plan</span>
            <span fg={theme.text.faint}> · {formatStatus(section.status)}</span>
          </text>
          <box paddingLeft={SPACING.sm}>
            <Markdown content={section.text} syntaxStyle={props.syntaxStyle} />
          </box>
        </box>
      );
    case 'host-output':
      return <HostSection item={section.item} />;
    case 'tool-group':
      return <ToolGroupBlock group={section.group} syntaxStyle={props.syntaxStyle} />;
    default:
      return null;
  }
}

/** Slash command result: the same You box + result rail shape as `/run`. */
function CommandTurnView(props: {
  turn: CommandTurnBlock;
  syntaxStyle: SyntaxStyle;
}): React.ReactNode {
  const theme = useTheme();
  const { turn } = props;
  return (
    <box flexDirection="column">
      <UserPrompt
        item={{
          id: `prompt-${turn.id}`,
          kind: 'user',
          text: turn.prompt,
          at: 0,
        }}
      />
      {turn.sections.length > 0 || turn.footer ? (
        <box marginTop={SPACING.xs}>
          <Rail color={theme.border.base}>
            <box flexDirection="column">
              {turn.sections.map((section, index) => (
                <box key={`${section.kind}-${index}`} marginTop={index > 0 ? SPACING.xs : 0}>
                  <CommandSectionView section={section} syntaxStyle={props.syntaxStyle} />
                </box>
              ))}
              {turn.footer ? (
                <box marginTop={turn.sections.length > 0 ? SPACING.xs : 0}>
                  <text wrapMode="word" fg={theme.text.faint}>{turn.footer}</text>
                </box>
              ) : null}
            </box>
          </Rail>
        </box>
      ) : null}
    </box>
  );
}

/** Transient retry status. It is intentionally not part of the collapsible trace. */
function RetryLine(props: { retry: AgentTurnRetryState }): React.ReactNode {
  const theme = useTheme();
  useActiveTicker(true);
  const spinner = TURN_SPINNER_FRAMES[Math.floor(Date.now() / 120) % TURN_SPINNER_FRAMES.length]!;
  return (
    <text wrapMode="word">
      <span fg={runningColor(theme)}>{spinner} </span>
      <span fg={runningColor(theme)}>{retrySummaryLine(props.retry)}</span>
    </text>
  );
}

function Block(props: {
  block: TranscriptBlock;
  syntaxStyle: SyntaxStyle;
}): React.ReactNode {
  const theme = useTheme();
  const { block, syntaxStyle } = props;
  if (block.kind === 'tool-group') return <ToolGroupBlock group={block} syntaxStyle={syntaxStyle} />;

  const item = block as TranscriptItem;
  switch (item.kind) {
    case 'user':
      return <UserPrompt item={item} />;
    case 'assistant':
      return (
        <box flexDirection="column">
          <text>
            <span fg={theme.hue.accent[200]}>{GLYPHS.assistant} </span>
            <span attributes={textAttributes({ bold: true })} fg={theme.text.base}>opsh</span>
            {item.streaming ? <span fg={runningColor(theme)}> · responding</span> : null}
          </text>
          <box paddingLeft={SPACING.sm}>
            <Markdown content={item.text} syntaxStyle={syntaxStyle} streaming={item.streaming} />
          </box>
        </box>
      );
    case 'thinking':
      return <ReasoningRow item={item} />;
    case 'notice':
      return (
        <text wrapMode="word">
          <span fg={toneColor(theme, item.tone)}>{GLYPHS.notice} </span>
          <span
            fg={item.tone === 'error' ? theme.text.feedback.error.base : item.tone === 'warn' ? theme.text.feedback.warning.base : theme.text.base}
            attributes={textAttributes({ bold: item.tone === 'error' || item.tone === 'warn' })}
          >
            {item.text}
          </span>
        </text>
      );
    case 'command':
      return (
        <Rail
          color={
            item.tone === 'error'
              ? theme.text.feedback.error.base
              : item.tone === 'warn'
                ? theme.text.feedback.warning.base
                : item.tone === 'success'
                  ? theme.text.feedback.success.base
                  : theme.hue.accent[200]
          }
        >
          <text attributes={textAttributes({ bold: true })} fg={theme.text.muted}>You</text>
          <text attributes={textAttributes({ bold: true })} fg={theme.text.base}>{item.command}</text>
          {item.text ? (
            item.format === 'markdown' ? (
              <Markdown content={item.text} syntaxStyle={syntaxStyle} />
            ) : (
              <text wrapMode="word" fg={item.tone === 'error' ? theme.text.feedback.error.base : item.tone === 'warn' ? theme.text.feedback.warning.base : theme.text.base}>
                {item.text}
              </text>
            )
          ) : null}
          {item.footer ? <text wrapMode="word" fg={theme.text.faint}>{item.footer}</text> : null}
        </Rail>
      );
    case 'tool': {
      return (
        <ToolStep
          group={{ kind: 'tool-group', id: `tool-${item.id}`, tool: item, outputs: [] }}
        />
      );
    }
    case 'host-output':
      return <StandaloneHost item={item} />;
    case 'plan':
      return <PlanStep item={item} syntaxStyle={syntaxStyle} />;
    case 'summary':
      // Final answers are normal assistant text, never a wrapped summary box.
      return <Markdown content={item.text} syntaxStyle={syntaxStyle} />;
    case 'report':
      return (
        <box flexDirection="column">
          <text attributes={textAttributes({ bold: true })} fg={toneColor(theme, item.tone)}>{item.title}</text>
          <box paddingLeft={SPACING.sm}>
            <Markdown content={item.text} syntaxStyle={syntaxStyle} />
          </box>
          {item.footer ? <text fg={theme.text.faint}>{item.footer}</text> : null}
        </box>
      );
    case 'audit':
      return <text wrapMode="word" fg={theme.text.faint}>{item.text}</text>;
    default:
      return null;
  }
}

interface RowStyles {
  syntaxStyle: SyntaxStyle;
  finalSyntaxStyle: SyntaxStyle;
  onToggleTurn?: (id: string) => void;
}

function RowContent(props: RowStyles & { row: TranscriptRow }): React.ReactNode {
  const theme = useTheme();
  const { row, syntaxStyle } = props;
  switch (row.kind) {
    case 'welcome':
      return <Welcome />;
    case 'block':
      return <Block block={row.block} syntaxStyle={syntaxStyle} />;
    case 'command':
      return <CommandTurnView turn={row.turn} syntaxStyle={syntaxStyle} />;
    case 'prompt':
      return <UserPrompt item={row.item} />;
    case 'retry':
      return <RetryLine retry={row.retry} />;
    case 'summary':
      return <TurnSummary row={row} onToggleTurn={props.onToggleTurn} />;
    case 'step':
      return (
        <Rail color={theme.background.raised.high}>
          <box flexDirection="column" paddingTop={row.first ? 0 : SPACING.xs}>
            <StepBlock block={row.block} syntaxStyle={syntaxStyle} />
          </box>
        </Rail>
      );
    case 'note':
      return <Block block={row.item} syntaxStyle={syntaxStyle} />;
    case 'final':
      // Align the answer with the summary text after the spinner glyph.
      return (
        <box paddingLeft={SPACING.sm}>
          <Markdown
            content={row.item.text}
            syntaxStyle={props.finalSyntaxStyle}
            streaming={row.item.kind === 'assistant' ? row.item.streaming : false}
          />
        </box>
      );
  }
}

/** A mounted row that reports its laid-out height. */
const RowFrame = React.memo(function RowFrame(
  props: RowStyles & {
    row: TranscriptRow;
    nodes: Map<string, BoxRenderable>;
    onHeight: (key: string, height: number) => void;
  },
): React.ReactNode {
  const { row, nodes, onHeight, ...styles } = props;
  const { key } = row;
  const ref = React.useRef<BoxRenderable>(null);
  React.useLayoutEffect(() => {
    if (ref.current) nodes.set(key, ref.current);
    return () => {
      nodes.delete(key);
    };
  }, [key, nodes]);
  return (
    <box
      ref={ref}
      flexDirection="column"
      flexShrink={0}
      paddingTop={row.gap}
      onSizeChange={() => {
        if (ref.current) onHeight(key, ref.current.height);
      }}
    >
      <RowContent row={row} {...styles} />
    </box>
  );
});

/**
 * Native OpenTUI markdown/code/text rows inside one scroll viewport. Only rows
 * near the viewport are mounted; the rest are blank space of the same height, so
 * layout and paint cost do not grow with the session.
 */
export const Transcript = React.memo(function Transcript(props: {
  rows: readonly TranscriptRow[];
  scroll: React.RefObject<ScrollBoxRenderable | null>;
  viewportHeight: number;
  view: TranscriptViewState;
  syntaxStyle: SyntaxStyle;
  finalSyntaxStyle: SyntaxStyle;
  onToggleTurn?: (id: string) => void;
}): React.ReactNode {
  const { rows, scroll, viewportHeight, view } = props;
  const { heights } = view;
  const renderer = useRenderer();
  const [nodes] = React.useState(() => new Map<string, BoxRenderable>());
  const mounted = React.useRef<RowWindow>({ start: 0, end: 0 });
  const listeners = React.useRef(new Set<() => void>());
  const pending = React.useRef(false);

  const isFollowing = (): boolean => {
    const box = scroll.current;
    return !box || Math.round(box.scrollTop) >= Math.round(box.scrollHeight) - viewportHeight;
  };
  const currentWindow = (): RowWindow => {
    const next = rowWindow(rows, heights, {
      top: isFollowing() ? undefined : scroll.current!.scrollTop,
      height: viewportHeight,
    });
    if (!renderer.hasSelection) return next;
    // Unmounting a selected row would drop its text from the copy.
    return {
      start: Math.min(next.start, mounted.current.start),
      end: Math.min(rows.length, Math.max(next.end, mounted.current.end)),
    };
  };

  // The window is external state: it depends on the native scroll position and
  // measured heights. Subscribing this way re-renders before the next frame.
  const subscribe = React.useCallback(
    (listener: () => void) => {
      const bar = scroll.current?.verticalScrollBar;
      const all = listeners.current;
      all.add(listener);
      bar?.on('change', listener);
      return () => {
        all.delete(listener);
        bar?.off('change', listener);
      };
    },
    [scroll],
  );
  const windowKey = React.useSyncExternalStore(subscribe, () => {
    const next = currentWindow();
    return `${next.start}:${next.end}`;
  });
  const [start, end] = windowKey.split(':').map(Number) as [number, number];

  const onHeight = React.useCallback(
    (key: string, height: number) => {
      if (!heights.set(key, height) || pending.current) return;
      // Heights arrive during native layout; one notification covers the frame.
      pending.current = true;
      queueMicrotask(() => {
        pending.current = false;
        for (const listener of listeners.current) listener();
      });
    },
    [heights],
  );

  React.useLayoutEffect(() => {
    const previous = mounted.current;
    mounted.current = { start, end };
    heights.prune(rows);
    const box = scroll.current;
    if (!box || isFollowing() || previous.start === start) return;
    // Rows entering above the viewport may differ from the space they replace.
    // Hold the first visible row still while the new layout settles.
    for (let index = Math.max(start, previous.start); index < Math.min(end, previous.end); index++) {
      const node = nodes.get(rows[index]!.key);
      if (!node || node.screenY + node.height <= box.screenY) continue;
      const release = box.anchor(node);
      box.afterLayout(release);
      return;
    }
  });

  const before = rowSpan(rows, heights, 0, start);
  const after = rowSpan(rows, heights, end, rows.length);
  return (
    <ViewStateContext.Provider value={view}>
      <box flexDirection="column" minHeight={0} paddingX={1} paddingBottom={1}>
        {before > 0 ? <box height={before} flexShrink={0} /> : null}
        {rows.slice(start, end).map((row) => (
          <RowFrame
            key={row.key}
            row={row}
            nodes={nodes}
            onHeight={onHeight}
            syntaxStyle={props.syntaxStyle}
            finalSyntaxStyle={props.finalSyntaxStyle}
            onToggleTurn={props.onToggleTurn}
          />
        ))}
        {after > 0 ? <box height={after} flexShrink={0} /> : null}
      </box>
    </ViewStateContext.Provider>
  );
});
