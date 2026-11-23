import React from 'react';
import type { SyntaxStyle } from '@opentui/core';
import type { TranscriptItem } from '../types.js';
import { policyColor, riskColor, runningColor, toneColor } from '../theme.js';
import { GLYPHS, KEY_LABELS, SPACING } from '../design.js';
import { hostOutputStyle } from '../hostStatus.js';
import { countLabel, formatDuration, formatStatus, promptLabel } from '../format.js';
import {
  blockGapBefore,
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
  type AgentTurnBlock,
  type CommandResultSection,
  type CommandTurnBlock,
  type HostOutputItem,
  type ThinkingItem,
  type ToolGroup,
  type TranscriptBlock,
  type TurnBlock,
} from '../transcriptModel.js';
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
  const [expanded, setExpanded] = React.useState(false);
  const duration =
    item.durationMs && item.durationMs > 0
      ? `${GLYPHS.separator}${formatDuration(item.durationMs)}`
      : item.streaming
        ? `${GLYPHS.separator}${GLYPHS.ellipsis}`
        : '';
  return (
    <box flexDirection="column" onMouseDown={() => setExpanded((value) => !value)}>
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
  const [expanded, setExpanded] = React.useState(true);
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
          setExpanded((value) => !value);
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
  turn: AgentTurnBlock;
  onToggleTurn?: (id: string) => void;
  showHint?: boolean;
}): React.ReactNode {
  const theme = useTheme();
  const active = props.turn.finishedAt === undefined;
  useActiveTicker(active);
  const spinner = active
    ? TURN_SPINNER_FRAMES[Math.floor(Date.now() / 120) % TURN_SPINNER_FRAMES.length]!
    : GLYPHS.ready;
  const line = turnSummaryLine(props.turn, { spinner, showHint: props.showHint });
  return (
    <box
      flexDirection="column"
      onMouseDown={(event) => {
        event.stopPropagation?.();
        props.onToggleTurn?.(props.turn.id);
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
function RetryLine(props: { retry: NonNullable<AgentTurnBlock['retry']> }): React.ReactNode {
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

/** The four-part agent turn: prompt, narrative, execution trace, answer. */
function AgentTurnView(props: {
  turn: AgentTurnBlock;
  syntaxStyle: SyntaxStyle;
  finalSyntaxStyle?: SyntaxStyle;
  onToggleTurn?: (id: string) => void;
  showHint?: boolean;
}): React.ReactNode {
  const theme = useTheme();
  const { turn } = props;
  return (
    <box flexDirection="column">
      {turn.user ? <UserPrompt item={turn.user} /> : null}
      {turn.retry ? (
        <box marginTop={SPACING.xs}>
          <RetryLine retry={turn.retry} />
        </box>
      ) : null}
      {turn.steps.length > 0 ? (
        <box marginTop={SPACING.xs}>
          <TurnSummary
            turn={turn}
            onToggleTurn={props.onToggleTurn}
            showHint={props.showHint}
          />
        </box>
      ) : null}
      {turn.expanded && turn.steps.length > 0 ? (
        <box marginTop={SPACING.xs}>
          <Rail color={theme.background.raised.high}>
            <box flexDirection="column">
              {turn.steps.map((step, index) => (
                <box key={step.id} marginTop={index > 0 ? SPACING.xs : 0}>
                  <StepBlock block={step} syntaxStyle={props.syntaxStyle} />
                </box>
              ))}
            </box>
          </Rail>
        </box>
      ) : null}
      {turn.notes.map((item) => (
        <box key={item.id} marginTop={SPACING.xs}>
          <Block block={item} syntaxStyle={props.syntaxStyle} />
        </box>
      ))}
      {turn.final ? (
        <box marginTop={SPACING.xs} paddingLeft={SPACING.sm}>
          {/* Align the answer with the summary text after the spinner glyph. */}
          <Markdown
            content={turn.final.text}
            syntaxStyle={props.finalSyntaxStyle ?? props.syntaxStyle}
            streaming={turn.final.kind === 'assistant' ? turn.final.streaming : false}
          />
        </box>
      ) : null}
    </box>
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

/** Native OpenTUI markdown/code/text blocks inside one scroll viewport. */
export const Transcript = React.memo(function Transcript(props: {
  blocks: TurnBlock[];
  syntaxStyle: SyntaxStyle;
  finalSyntaxStyle?: SyntaxStyle;
  welcome?: boolean;
  onToggleTurn?: (id: string) => void;
}): React.ReactNode {
  // Ctrl+O targets the newest agent turn. Only that summary advertises the
  // shortcut; older summaries still toggle on click but no longer show it.
  const hintTurnId = React.useMemo(() => {
    for (let index = props.blocks.length - 1; index >= 0; index--) {
      const block = props.blocks[index]!;
      if (block.kind === 'agent-turn' && block.user?.queued !== true) return block.id;
    }
    return undefined;
  }, [props.blocks]);

  const showWelcome = props.welcome === true;

  return (
    <box flexDirection="column" minHeight={0} paddingX={1} paddingBottom={1}>
      {showWelcome ? <Welcome /> : null}
      {props.blocks.map((block, index) => (
        <box
          key={block.id}
          flexDirection="column"
          marginTop={blockGapBefore(index > 0 ? props.blocks[index - 1] : undefined, block)}
        >
          {block.kind === 'agent-turn' ? (
            <AgentTurnView
              turn={block}
              syntaxStyle={props.syntaxStyle}
              finalSyntaxStyle={props.finalSyntaxStyle}
              onToggleTurn={props.onToggleTurn}
              showHint={block.id === hintTurnId}
            />
          ) : block.kind === 'command-turn' ? (
            <CommandTurnView turn={block} syntaxStyle={props.syntaxStyle} />
          ) : (
            <Block block={block} syntaxStyle={props.syntaxStyle} />
          )}
        </box>
      ))}
    </box>
  );
});
