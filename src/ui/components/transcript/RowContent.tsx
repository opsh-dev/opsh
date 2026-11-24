import React from 'react';
import type { SyntaxStyle } from '@opentui/core';
import { runningColor } from '../../theme.js';
import { GLYPHS, KEY_LABELS, SPACING } from '../../design.js';
import type { TranscriptRow } from '../../transcript/transcriptRows.js';
import { retrySummaryLine, turnSummaryLine, TURN_SPINNER_FRAMES } from '../../transcript/turnSummary.js';
import type { AgentTurnRetryState } from '../../transcript/types.js';
import { textAttributes } from '../style.js';
import { useTheme } from '../ThemeProvider.js';
import { Block, StepBlock } from './Blocks.js';
import { CommandTurnView } from './CommandTurn.js';
import { Markdown, Rail, useActiveTicker } from './primitives.js';
import { UserPrompt } from './UserPrompt.js';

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
