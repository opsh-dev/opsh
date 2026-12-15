import React from 'react';
import type { SyntaxStyle } from '@opentui/core';
import { runningColor } from '../../theme.js';
import { GLYPHS, KEY_LABELS, SPACING } from '../../design.js';
import type { TranscriptRow } from '../../transcript/transcriptRows.js';
import type { WelcomeInfo } from '../../transcript/welcome.js';
import { retrySummaryLine, turnSummaryLine, TURN_SPINNER_FRAMES } from '../../transcript/turnSummary.js';
import type { AgentTurnRetryState } from '../../transcript/types.js';
import { textAttributes } from '../style.js';
import { useTheme } from '../ThemeProvider.js';
import { Block, StepBlock } from './Blocks.js';
import { CommandTurnView } from './CommandTurn.js';
import { Markdown, Rail, useActiveTicker, useClickToggle } from './primitives.js';
import { UserPrompt } from './UserPrompt.js';

function readyCommands(
  hasModel: boolean,
  hasHosts: boolean,
): ReadonlyArray<ReadonlyArray<readonly [string, string]>> {
  return [
    [
      hasHosts ? ['/target', 'choose hosts'] : ['/hosts', 'add hosts'],
      ['/run', 'direct command'],
    ],
    [
      ['/models', hasModel ? 'switch model' : 'choose model'],
      ['/help', 'commands and keys'],
    ],
  ];
}

function SetupLine(props: {
  ok: boolean;
  label: string;
  value: string;
  action?: string;
}): React.ReactNode {
  const theme = useTheme();
  return (
    <text wrapMode="none" truncate>
      <span fg={props.ok ? theme.text.feedback.success.base : theme.text.faint}>
        {props.ok ? GLYPHS.success : GLYPHS.idle}
      </span>
      <span fg={theme.text.base}>{` ${props.label.padEnd(8)}`}</span>
      <span fg={props.ok ? theme.text.muted : theme.text.base}>{props.value}</span>
      {props.action ? (
        <>
          <span fg={theme.text.faint}>{'  '}</span>
          <span fg={theme.hue.accent[200]}>{props.action}</span>
        </>
      ) : null}
    </text>
  );
}

/**
 * Launch guidance. The layout is identical on every launch; only the status
 * rows change, so first-run setup and later visits look like the same screen.
 */
function Welcome({ info }: { info: WelcomeInfo }): React.ReactNode {
  const theme = useTheme();
  const hasModel = info.modelLabel !== undefined;
  const hasHosts = info.hostCount > 0;
  const targetValue =
    info.targetCount === info.hostCount
      ? `all ${info.hostCount} hosts`
      : `${info.targetCount}/${info.hostCount} hosts`;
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
        Operator Shell for remote servers.
      </text>
      <text> </text>
      <SetupLine
        ok={hasModel}
        label="Model"
        value={info.modelLabel ?? 'not configured'}
        {...(hasModel ? {} : { action: '/models' })}
      />
      <SetupLine
        ok={hasHosts}
        label="Hosts"
        value={hasHosts ? `${info.hostCount} configured` : 'not configured'}
        {...(hasHosts ? {} : { action: '/hosts' })}
      />
      {hasHosts ? (
        <SetupLine
          ok={info.targetCount > 0}
          label="Target"
          value={targetValue}
          {...(info.targetCount > 0 ? {} : { action: '/target' })}
        />
      ) : null}
      <text> </text>
      {readyCommands(hasModel, hasHosts).map((line) => (
        <text key={line.map(([command]) => command).join(' ')} wrapMode="none" truncate>
          {line.map(([command, description], index) => (
            <React.Fragment key={command}>
              {index > 0 ? <span fg={theme.text.faint}>{GLYPHS.separator}</span> : null}
              <span fg={theme.hue.accent[200]}>{command}</span>
              <span fg={theme.text.muted}>{` ${description}`}</span>
            </React.Fragment>
          ))}
        </text>
      ))}
      <text> </text>
      <text fg={theme.text.faint} wrapMode="none" truncate>
        <span fg={theme.text.muted}>Tab</span> focus
        {GLYPHS.separator}
        <span fg={theme.text.muted}>Space</span> target
        {GLYPHS.separator}
        <span fg={theme.text.muted}>Enter</span> ask
        {GLYPHS.separator}
        <span fg={theme.text.muted}>{KEY_LABELS.ctrlP}</span> commands
      </text>
    </box>
  );
}

/** Execution summary; the click target mirrors Ctrl+O. */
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
  const [hovered, setHovered] = React.useState(false);
  const click = useClickToggle(() => props.onToggleTurn?.(row.turnId));
  return (
    <box
      flexDirection="column"
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      {...click}
    >
      <text wrapMode="word">
        <span fg={hovered ? theme.text.base : active ? theme.hue.accent[200] : theme.text.muted}>
          {line}
        </span>
      </text>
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

export interface RowStyles {
  syntaxStyle: SyntaxStyle;
  finalSyntaxStyle: SyntaxStyle;
  onToggleTurn?: (id: string) => void;
}

export function RowContent(props: RowStyles & { row: TranscriptRow }): React.ReactNode {
  const theme = useTheme();
  const { row, syntaxStyle } = props;
  switch (row.kind) {
    case 'welcome':
      return <Welcome info={row.info} />;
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
