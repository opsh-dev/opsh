import React from 'react';
import type { SyntaxStyle } from '@opentui/core';
import { runningColor, toneColor } from '../../theme.js';
import { GLYPHS, SPACING } from '../../design.js';
import { formatDuration, formatStatus } from '../../format.js';
import type { ThinkingItem, TranscriptBlock } from '../../transcript/blocks.js';
import type { TranscriptItem } from '../../transcript/types.js';
import { textAttributes } from '../style.js';
import { useTheme } from '../ThemeProvider.js';
import { HostSection, StandaloneHost, ToolGroupBlock, ToolStep } from './HostBlocks.js';
import { Markdown, Rail, useClickToggle } from './primitives.js';
import { UserPrompt } from './UserPrompt.js';
import { useExpanded } from './viewState.js';

/** A reasoning row inside the expanded execution block. */
function ReasoningRow(props: { item: ThinkingItem }): React.ReactNode {
  const theme = useTheme();
  const { item } = props;
  // Reasoning rows stay compact until clicked; their text needs no extra
  // global toggle once the row itself is expanded.
  const [expanded, toggle] = useExpanded(props.item.id, false);
  const click = useClickToggle(toggle);
  const duration =
    item.durationMs && item.durationMs > 0
      ? `${GLYPHS.separator}${formatDuration(item.durationMs)}`
      : item.streaming
        ? `${GLYPHS.separator}${GLYPHS.ellipsis}`
        : '';
  return (
    <box flexDirection="column" {...click}>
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

export function StepBlock(props: {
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

export function Block(props: {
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
