import React from 'react';
import type { SyntaxStyle } from '@opentui/core';
import { riskColor, runningColor } from '../../theme.js';
import { GLYPHS, KEY_LABELS, SPACING } from '../../design.js';
import { countLabel, formatDuration } from '../../format.js';
import { hostOutputStyle } from '../../hosts/hostStatus.js';
import type { HostOutputItem, ToolGroup } from '../../transcript/blocks.js';
import {
  hostActivity,
  hostLineCount,
  hostStatusLabel,
  hostStderr,
  hostStdout,
  hostTailPreview,
} from '../../transcript/hostOutputText.js';
import { groupIcon, groupTone, toolHostSuffix, toolNote, toolParts, toolStepLine } from '../../transcript/toolGroup.js';
import { textAttributes } from '../style.js';
import { useTheme } from '../ThemeProvider.js';
import { hostSurface, Rail, railColor, useClickToggle } from './primitives.js';
import { UserPrompt } from './UserPrompt.js';
import { useExpanded } from './viewState.js';

function DiffBlock(props: { diff: string }): React.ReactNode {
  const theme = useTheme();
  return (
    <box paddingLeft={SPACING.sm} width="100%">
      <diff
        diff={props.diff}
        wrapMode="word"
        width="100%"
        fg={theme.text.base}
        addedBg={theme.diff.background.added}
        removedBg={theme.diff.background.removed}
        contextBg={theme.diff.background.context}
        addedContentBg={theme.diff.background.added}
        removedContentBg={theme.diff.background.removed}
        contextContentBg={theme.diff.background.context}
        addedSignColor={theme.diff.text.added}
        removedSignColor={theme.diff.text.removed}
        lineNumberFg={theme.text.faint}
        lineNumberBg={theme.diff.lineNumber.background.added}
      />
    </box>
  );
}

export const HostSection = React.memo(function HostSection(props: {
  item: HostOutputItem;
  compact?: boolean;
  hideHeader?: boolean;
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
      {props.hideHeader ? null : (
        <text wrapMode="word" fg={theme.text.base}>
          <span fg={style.color}>{style.icon} </span>
          <span attributes={textAttributes({ bold: true })} fg={theme.text.base}>{item.host}</span>
          <span fg={theme.text.faint}> · {hostStatusLabel(item)}{duration}{hidden}</span>
        </text>
      )}
      {item.collapsed ? null : props.compact ? (
        <>
          {item.status === 'running' ? <text fg={runningColor(theme)}>{GLYPHS.ellipsis} {hostActivity(item)}</text> : null}
          {item.skippedReason ? (
            <text wrapMode="word" fg={theme.text.faint}>
              {item.status === 'blocked' ? 'reason: ' : 'skipped: '}
              {item.skippedReason}
            </text>
          ) : null}
          {item.error ? <text wrapMode="word" fg={theme.text.feedback.error.base}>{item.error}</text> : null}
          {item.diff ? (
            <DiffBlock diff={item.diff} />
          ) : (
            <>
              {tail && tail.earlier > 0 ? (
                <text fg={theme.text.faint}>({countLabel(tail.earlier, 'earlier line')})</text>
              ) : null}
              {tail?.text ? <text wrapMode="word" fg={theme.text.base}>{tail.text}</text> : null}
              {!tail?.text && item.status !== 'running' && !item.skippedReason && !item.error ? (
                <text fg={theme.text.faint}>(no output)</text>
              ) : null}
            </>
          )}
        </>
      ) : (
        <>
          {item.status === 'running' ? <text fg={runningColor(theme)}>{GLYPHS.ellipsis} {hostActivity(item)}</text> : null}
          {item.skippedReason ? (
            <text wrapMode="word" fg={theme.text.faint}>
              {item.status === 'blocked' ? 'reason: ' : 'skipped: '}
              {item.skippedReason}
            </text>
          ) : null}
          {item.error ? <text wrapMode="word" fg={theme.text.feedback.error.base}>{item.error}</text> : null}
          {item.diff ? <DiffBlock diff={item.diff} /> : null}
          {both && !item.diff ? <text fg={theme.text.faint}>stdout</text> : null}
          {stdout && !item.diff ? <text wrapMode="word" fg={theme.text.base}>{stdout}</text> : null}
          {both && !item.diff ? <text fg={theme.text.feedback.error.base}>stderr</text> : null}
          {stderr && !item.diff ? <text wrapMode="word" fg={theme.text.feedback.error.base}>{stderr}</text> : null}
          {!stdout && !stderr && !item.diff && item.status !== 'running' && !item.skippedReason && !item.error ? (
            <text fg={theme.text.faint}>(no output)</text>
          ) : null}
        </>
      )}
    </box>
  );
});

export function ToolGroupBlock(props: {
  group: ToolGroup;
  syntaxStyle: SyntaxStyle;
  compact?: boolean;
}): React.ReactNode {
  const theme = useTheme();
  const { group } = props;
  const parts = toolParts(group.tool);
  const icon = groupIcon(group.outputs, group.tool.ok);
  const hostSuffix = toolHostSuffix(group.tool, group.outputs);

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
            <span fg={theme.text.muted}>{icon} </span>
            <span attributes={textAttributes({ bold: true })} fg={theme.text.base}>{parts.label}</span>
            {parts.risk ? <span fg={riskColor(theme, parts.risk)}> · {parts.risk}</span> : null}
            {!parts.isCommand && parts.summary ? (
              <span fg={theme.text.muted}> · {parts.summary}</span>
            ) : null}
            {hostSuffix ? <span fg={theme.text.faint}>{hostSuffix}</span> : null}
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

export const StandaloneHost = React.memo(function StandaloneHost(props: {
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
          {item.status === 'running' ? <text fg={runningColor(theme)}>{GLYPHS.ellipsis} {hostActivity(item)}</text> : null}
          {item.skippedReason ? <text wrapMode="word" fg={theme.text.faint}>{item.skippedReason}</text> : null}
          {item.error ? <text wrapMode="word" fg={theme.text.feedback.error.base}>{item.error}</text> : null}
          {item.diff ? <DiffBlock diff={item.diff} /> : null}
          {both && !item.diff ? <text fg={theme.text.faint}>stdout</text> : null}
          {stdout && !item.diff ? <text wrapMode="word" fg={theme.text.base}>{stdout}</text> : null}
          {both && !item.diff ? <text fg={theme.text.feedback.error.base}>stderr</text> : null}
          {stderr && !item.diff ? <text wrapMode="word" fg={theme.text.feedback.error.base}>{stderr}</text> : null}
        </box>
      )}
    </box>
  );
});

export function ToolStep(props: { group: ToolGroup }): React.ReactNode {
  const theme = useTheme();
  // Tool/command blocks start as one compact line; clicking the line reveals
  // the per-host output without hiding the whole turn.
  const [expanded, toggle] = useExpanded(props.group.id, false);
  const [hovered, setHovered] = React.useState(false);
  const click = useClickToggle(toggle);
  const note = expanded ? undefined : toolNote(props.group);
  const singleLocal =
    props.group.outputs.length === 1 && props.group.outputs[0]?.host === 'local';
  const tone = groupTone(props.group.outputs, props.group.tool.ok);
  const color =
    tone === 'error'
      ? theme.text.feedback.error.base
      : hovered
        ? theme.text.base
        : theme.text.muted;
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
        onMouseOver={() => setHovered(true)}
        onMouseOut={() => setHovered(false)}
        {...click}
      >
        <text wrapMode="word">
          <span fg={theme.text.faint}>{expanded ? `${GLYPHS.expand} ` : `${GLYPHS.collapse} `}</span>
          <span fg={color}>{toolStepLine(props.group)}</span>
        </text>
        {note ? (
          <box paddingLeft={SPACING.sm}>
            <text wrapMode="word" fg={theme.text.muted}>{note}</text>
          </box>
        ) : null}
      </box>
      {expanded ? (
        <box flexDirection="column">
          {props.group.outputs.map((item) => (
            <HostSection key={item.id} item={item} compact hideHeader={singleLocal} />
          ))}
        </box>
      ) : null}
    </Rail>
  );
}
