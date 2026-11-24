import React from 'react';
import type { SyntaxStyle } from '@opentui/core';
import { toneColor } from '../../theme.js';
import { GLYPHS, SPACING } from '../../design.js';
import { formatStatus } from '../../format.js';
import type { CommandResultSection, CommandTurnBlock } from '../../transcript/blocks.js';
import { textAttributes } from '../style.js';
import { useTheme } from '../ThemeProvider.js';
import { HostSection, ToolGroupBlock } from './HostBlocks.js';
import { Markdown, Rail } from './primitives.js';
import { UserPrompt } from './UserPrompt.js';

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
export function CommandTurnView(props: {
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
