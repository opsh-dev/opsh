import React from 'react';
import type { SyntaxStyle } from '@opentui/core';
import type { TranscriptItem } from '../types.js';
import { riskColor, theme } from '../theme.js';
import { countLabel, formatDuration, formatStatus } from '../format.js';
import {
  blockGapBefore,
  groupTone,
  hostLineCount,
  hostStatusLabel,
  hostStderr,
  hostStdout,
  toolParts,
  type HostOutputItem,
  type ToolGroup,
  type TranscriptBlock,
} from '../transcriptModel.js';
import { textAttributes } from './style.js';

function toneColor(tone: string | undefined): string {
  if (tone === 'error') return theme.error;
  if (tone === 'warn' || tone === 'warning') return theme.warning;
  if (tone === 'success') return theme.success;
  return theme.info;
}

function statusIcon(status: HostOutputItem['status']): string {
  if (status === 'ok') return '●';
  if (status === 'running') return '◐';
  if (status === 'timeout') return '!';
  if (status === 'failed') return '✗';
  if (status === 'blocked') return '■';
  return '○';
}

function statusColor(status: HostOutputItem['status']): string {
  if (status === 'ok') return theme.success;
  if (status === 'running' || status === 'timeout') return theme.warning;
  if (status === 'failed' || status === 'blocked') return theme.error;
  return theme.faint;
}

function railColor(group: ToolGroup): string {
  const tone = groupTone(group.outputs);
  if (tone === 'error') return theme.error;
  if (tone === 'warning') return theme.warning;
  if (tone === 'success') return theme.success;
  return theme.faint;
}

function Rail(props: {
  color: string;
  children: React.ReactNode;
  pad?: number;
}): React.ReactNode {
  return (
    <box
      border={['left']}
      borderColor={props.color}
      paddingLeft={props.pad ?? 1}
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

function HostSection(props: { item: HostOutputItem }): React.ReactNode {
  const { item } = props;
  const color = statusColor(item.status);
  const duration = item.durationMs > 0 ? ` · ${formatDuration(item.durationMs)}` : '';
  const lines = hostLineCount(item);
  const hidden = item.collapsed
    ? ` · ${lines > 0 ? `${countLabel(lines, 'line')} hidden · ` : ''}ctrl+o`
    : '';
  const stdout = hostStdout(item);
  const stderr = hostStderr(item);
  const both = Boolean(stdout && stderr);
  return (
    <box flexDirection="column" paddingLeft={2}>
      <text wrapMode="word">
        <span fg={color}>{statusIcon(item.status)} </span>
        <span attributes={textAttributes({ bold: true })} fg={theme.text}>{item.host}</span>
        <span fg={theme.faint}> · {hostStatusLabel(item)}{duration}{hidden}</span>
      </text>
      {item.collapsed ? null : (
        <>
          {item.status === 'running' ? <text fg={theme.warning}>… streaming</text> : null}
          {item.skippedReason ? (
            <text wrapMode="word" fg={theme.faint}>
              {item.status === 'blocked' ? 'reason: ' : 'skipped: '}
              {item.skippedReason}
            </text>
          ) : null}
          {item.error ? <text wrapMode="word" fg={theme.error}>{item.error}</text> : null}
          {both ? <text fg={theme.faint}>stdout</text> : null}
          {stdout ? <text wrapMode="word">{stdout}</text> : null}
          {both ? <text fg={theme.error}>stderr</text> : null}
          {stderr ? <text wrapMode="word" fg={theme.error}>{stderr}</text> : null}
          {!stdout && !stderr && item.status !== 'running' && !item.skippedReason && !item.error ? (
            <text fg={theme.faint}>(no output)</text>
          ) : null}
        </>
      )}
    </box>
  );
}

function ToolGroupBlock(props: { group: ToolGroup; syntaxStyle: SyntaxStyle }): React.ReactNode {
  const { group } = props;
  const parts = toolParts(group.tool);
  const byUser = group.tool.byUser === true;
  const totalHosts = Math.max(group.tool.hosts?.length ?? 0, group.outputs.length);
  const hostCount = `${totalHosts} ${totalHosts === 1 ? 'host' : 'hosts'}`;
  const userLine = byUser ? (group.tool.userCommand ?? parts.summary) : undefined;
  const shellLine = !byUser && parts.isCommand ? parts.summary : undefined;
  return (
    <Rail color={railColor(group)}>
      <text>
        {byUser ? (
          <span attributes={textAttributes({ bold: true })} fg={theme.muted}>You</span>
        ) : (
          <>
            <span fg={theme.muted}>{parts.icon} </span>
            <span attributes={textAttributes({ bold: true })} fg={theme.text}>{parts.label}</span>
          </>
        )}
        {parts.risk ? <span fg={riskColor(parts.risk)}>  {parts.risk}</span> : null}
        {!byUser && !parts.isCommand && parts.summary ? (
          <span fg={theme.muted}>  {parts.summary}</span>
        ) : null}
        <span fg={theme.faint}>  {hostCount}</span>
      </text>
      {userLine ? (
        <text wrapMode="word" attributes={textAttributes({ bold: true })} fg={theme.text}>{userLine}</text>
      ) : shellLine ? (
        <text wrapMode="word"><span fg={theme.accent}>$ </span>{shellLine}</text>
      ) : null}
      {group.outputs.length > 0 ? <text> </text> : null}
      {group.outputs.map((item, index) => (
        <React.Fragment key={item.id}>
          <HostSection item={item} />
          {index < group.outputs.length - 1 ? <text> </text> : null}
        </React.Fragment>
      ))}
    </Rail>
  );
}

function StandaloneHost(props: { item: HostOutputItem }): React.ReactNode {
  const { item } = props;
  const color = statusColor(item.status);
  const stdout = hostStdout(item);
  const stderr = hostStderr(item);
  const both = Boolean(stdout && stderr);
  return (
    <box flexDirection="column">
      <text wrapMode="word">
        <span fg={theme.faint}>{item.collapsed ? '▸ ' : '▾ '}</span>
        <span attributes={textAttributes({ bold: true })} fg={theme.text}>{item.host}</span>
        <span fg={theme.faint}> · </span>
        <span fg={color}>{hostStatusLabel(item)}</span>
        {item.durationMs > 0 ? <span fg={theme.faint}> · {formatDuration(item.durationMs)}</span> : null}
        {item.collapsed ? <span fg={theme.faint}> · ctrl+o</span> : null}
      </text>
      <text wrapMode="word"><span fg={theme.accent}>$ </span>{item.command}</text>
      {item.collapsed ? null : (
        <box flexDirection="column" paddingLeft={2}>
          {item.status === 'running' ? <text fg={theme.warning}>… streaming</text> : null}
          {item.skippedReason ? <text wrapMode="word" fg={theme.faint}>{item.skippedReason}</text> : null}
          {item.error ? <text wrapMode="word" fg={theme.error}>{item.error}</text> : null}
          {both ? <text fg={theme.faint}>stdout</text> : null}
          {stdout ? <text wrapMode="word">{stdout}</text> : null}
          {both ? <text fg={theme.error}>stderr</text> : null}
          {stderr ? <text wrapMode="word" fg={theme.error}>{stderr}</text> : null}
        </box>
      )}
    </box>
  );
}

function Block(props: {
  block: TranscriptBlock;
  syntaxStyle: SyntaxStyle;
}): React.ReactNode {
  const { block, syntaxStyle } = props;
  if (block.kind === 'tool-group') return <ToolGroupBlock group={block} syntaxStyle={syntaxStyle} />;

  const item = block as TranscriptItem;
  switch (item.kind) {
    case 'user':
      return (
        <Rail color={theme.accent}>
          <text attributes={textAttributes({ bold: true })} fg={theme.muted}>You</text>
          <text wrapMode="word">{item.text}</text>
        </Rail>
      );
    case 'assistant':
      return (
        <box flexDirection="column">
          <text>
            <span fg={theme.accent}>◆ </span>
            <span attributes={textAttributes({ bold: true })} fg={theme.text}>opsh</span>
            {item.streaming ? <span fg={theme.warning}> · responding</span> : null}
          </text>
          <box paddingLeft={2}>
            <Markdown content={item.text} syntaxStyle={syntaxStyle} streaming={item.streaming} />
          </box>
        </box>
      );
    case 'thinking':
      return (
        <box flexDirection="column">
          <text fg={theme.muted}>◇ thinking{item.streaming ? '…' : ''}</text>
          <box paddingLeft={2}>
            <text wrapMode="word" fg={theme.faint}>{item.text}</text>
          </box>
        </box>
      );
    case 'notice':
      return (
        <text wrapMode="word">
          <span fg={toneColor(item.tone)}>• </span>
          <span
            fg={item.tone === 'error' ? theme.error : item.tone === 'warn' ? theme.warning : theme.text}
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
              ? theme.error
              : item.tone === 'warn'
                ? theme.warning
                : item.tone === 'success'
                  ? theme.success
                  : theme.accent
          }
        >
          <text attributes={textAttributes({ bold: true })} fg={theme.muted}>You</text>
          <text attributes={textAttributes({ bold: true })} fg={theme.text}>{item.command}</text>
          {item.text ? (
            item.format === 'markdown' ? (
              <Markdown content={item.text} syntaxStyle={syntaxStyle} />
            ) : (
              <text wrapMode="word" fg={item.tone === 'error' ? theme.error : item.tone === 'warn' ? theme.warning : undefined}>
                {item.text}
              </text>
            )
          ) : null}
          {item.footer ? <text wrapMode="word" fg={theme.faint}>{item.footer}</text> : null}
        </Rail>
      );
    case 'tool': {
      const parts = toolParts(item);
      return (
        <text wrapMode="word">
          <span fg={theme.muted}>{parts.icon} </span>
          <span attributes={textAttributes({ bold: true })} fg={theme.purple}>{parts.label}</span>
          {parts.risk ? <span fg={riskColor(parts.risk)}> [{parts.risk}]</span> : null}
          <span> {parts.summary}</span>
        </text>
      );
    }
    case 'host-output':
      return <StandaloneHost item={item} />;
    case 'plan':
      return (
        <box flexDirection="column">
          <text>
            <span fg={theme.accent}>◇ plan</span>
            <span fg={theme.faint}> · {formatStatus(item.status)}</span>
          </text>
          <box paddingLeft={2}>
            <Markdown content={item.text} syntaxStyle={syntaxStyle} />
          </box>
        </box>
      );
    case 'summary':
      return (
        <box flexDirection="column">
          <text>
            <span fg={theme.success}>◆ summary</span>
            <span fg={theme.faint}> · {formatStatus(item.status)}</span>
          </text>
          <box paddingLeft={2}>
            <Markdown content={item.text} syntaxStyle={syntaxStyle} />
          </box>
        </box>
      );
    case 'report':
      return (
        <box flexDirection="column">
          <text attributes={textAttributes({ bold: true })} fg={toneColor(item.tone)}>{item.title}</text>
          <box paddingLeft={2}>
            <Markdown content={item.text} syntaxStyle={syntaxStyle} />
          </box>
          {item.footer ? <text fg={theme.faint}>{item.footer}</text> : null}
        </box>
      );
    case 'audit':
      return <text wrapMode="word" fg={theme.faint}>{item.text}</text>;
    default:
      return null;
  }
}

/** Native OpenTUI markdown/code/text blocks inside one scroll viewport. */
export const Transcript = React.memo(function Transcript(props: {
  blocks: TranscriptBlock[];
  syntaxStyle: SyntaxStyle;
}): React.ReactNode {
  return (
    <box flexDirection="column" minHeight={0} paddingX={1}>
      {props.blocks.map((block, index) => (
        <box
          key={block.kind === 'tool-group' ? block.id : block.id}
          flexDirection="column"
          marginTop={blockGapBefore(index > 0 ? props.blocks[index - 1] : undefined, block)}
        >
          <Block block={block} syntaxStyle={props.syntaxStyle} />
        </box>
      ))}
    </box>
  );
});
