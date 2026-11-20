import React from 'react';
import { OPSH_VERSION } from '../../config/defaults.js';
import type { ApprovalMode } from '../../config/types.js';
import { suggestionWindow, type Suggestion } from '../slash.js';
import { formatStatus } from '../format.js';
import { policyColor } from '../theme.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

/**
 * Flat top bar: brand and secondary labels on the left, connection state and
 * usage on the right. A single rule underneath separates it from the body.
 */
export const Header = React.memo(function Header(props: {
  width: number;
  connected: number;
  total: number;
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
  opacity?: number;
}): React.ReactNode {
  const theme = useTheme();
  const tokens = props.usage.inputTokens + props.usage.outputTokens;
  const usage = tokens > 0
    ? `${formatTokens(tokens)} tok${props.width >= 100 ? ` · $${props.usage.costUsd.toFixed(4)}` : ''}`
    : '';
  const compact = props.width < 72;
  const minimal = props.width < 50;
  return (
    <box
      flexDirection="row"
      height={2}
      flexShrink={0}
      border={['bottom']}
      borderColor={theme.border}
      justifyContent="space-between"
      paddingX={1}
      overflow="hidden"
      opacity={props.opacity}
    >
      <box flexShrink={1} minWidth={0} marginRight={2}>
        <text selectable={false} wrapMode="none" truncate>
          <span attributes={textAttributes({ bold: true })} fg={theme.accent}>
            ❯
          </span>
          <span attributes={textAttributes({ bold: true })} fg={theme.text}>
            {' '}
            opsh
          </span>
          {minimal ? null : <span fg={theme.faint}> v{OPSH_VERSION}</span>}
          {compact ? null : <span fg={theme.muted}> · operator shell</span>}
        </text>
      </box>
      <box flexShrink={0}>
        <text selectable={false} wrapMode="none" truncate>
          <span fg={props.connected > 0 ? theme.success : theme.faint}>●</span>
          <span fg={theme.text}> {props.connected}</span>
          <span fg={theme.muted}>/{props.total}</span>
          {minimal ? null : <span fg={theme.muted}> hosts</span>}
          {usage && !compact ? <span fg={theme.muted}> · {usage}</span> : null}
        </text>
      </box>
    </box>
  );
});

export function InputBar(props: {
  width: number;
  editor: React.ReactNode;
  inputRows: number;
  totalInputLines: number;
  focused: boolean;
  targetLabel: string;
  modelLabel: string;
  effort: string;
  approvalMode: ApprovalMode;
  approvalLocked: boolean;
  scrollBack: number;
  suggestions: Suggestion[];
  suggestionIndex: number;
  maxSuggestionRows?: number;
}): React.ReactNode {
  const theme = useTheme();
  // The input area is where the operator acts, so it carries the mode color.
  // Peach stays the brand/focus accent for the rest of the chrome.
  const modeColor = policyColor(theme, props.approvalMode);
  const suggestionView = suggestionWindow(
    props.suggestions,
    props.suggestionIndex,
    props.maxSuggestionRows ?? 8,
  );
  const selectedSuggestion = Math.min(props.suggestionIndex, Math.max(0, props.suggestions.length - 1));
  const labelWidth = Math.min(
    18,
    Math.max(0, ...suggestionView.items.map((entry) => entry.label.length)),
  );
  let status = '';
  let compactStatus = '';
  if (props.suggestions.length > 0) {
    const counter =
      props.suggestions.length > suggestionView.items.length
        ? ` · ${selectedSuggestion + 1}/${props.suggestions.length}`
        : '';
    status = `Tab/Enter complete · ↑/↓ move${counter}`;
    compactStatus = `Tab/Enter · ↑/↓${counter}`;
  } else if (props.scrollBack > 0) {
    status = `scrolled ↑ ${props.scrollBack} line(s) · Ctrl+End to follow`;
    compactStatus = `↑ ${props.scrollBack} lines · Ctrl+End`;
  } else if (props.totalInputLines > props.inputRows) {
    status = `input · ${props.inputRows}/${props.totalInputLines} lines · ↑/↓ move`;
    compactStatus = `input ${props.inputRows}/${props.totalInputLines}`;
  } else if (props.focused && props.totalInputLines > 1) {
    status = '↑/↓ lines · Ctrl+J newline';
    compactStatus = '↑/↓ lines · Ctrl+J';
  }
  const statusWidth = Math.max(14, Math.floor((props.width - 2) * 0.42));
  // Keep the palette hint visible when no contextual hint is active. It
  // shortens before it crowds the mode/target/model on narrow panes.
  const idleStatus =
    props.width >= 48 ? 'Ctrl+P commands' : props.width >= 28 ? 'Ctrl+P' : '';
  const contextualStatus = status.length > 0;
  const shownStatus = contextualStatus
    ? status.length <= statusWidth
      ? status
      : compactStatus
    : idleStatus;

  return (
    <box
      flexDirection="column"
      border={['top', 'bottom']}
      borderColor={props.focused ? modeColor : theme.border}
      flexShrink={0}
    >
      {props.suggestions.length > 0 ? (
        <box
          flexDirection="column"
          backgroundColor={theme.panel}
          marginBottom={1}
          flexShrink={0}
        >
          {suggestionView.items.map((entry, offset) => {
            const index = suggestionView.start + offset;
            const selected = index === selectedSuggestion;
            return (
              <box
                key={`${entry.kind}-${entry.label}`}
                paddingX={1}
                backgroundColor={selected ? theme.border : undefined}
                flexShrink={0}
              >
                <text
                  fg={selected ? theme.accent : undefined}
                  wrapMode="none"
                  truncate
                >
                  {selected ? '› ' : '  '}
                  <span attributes={textAttributes({ bold: selected })} fg={theme.text}>
                    {entry.label.padEnd(labelWidth)}
                  </span>
                  <span fg={theme.muted}> {entry.description}</span>
                </text>
              </box>
            );
          })}
        </box>
      ) : null}
      <box flexDirection="column" paddingX={1} flexShrink={0}>
        <box flexDirection="row" height={props.inputRows} flexShrink={0} minWidth={0}>
          <box flexDirection="column" width={2} flexShrink={0}>
            {Array.from({ length: props.inputRows }, (_, index) => (
              <text
                key={index}
                selectable={false}
                fg={index === 0 ? (props.focused ? modeColor : theme.faint) : theme.faint}
              >
                {index === 0 ? '❯ ' : '│ '}
              </text>
            ))}
          </box>
          <box flexGrow={1} flexShrink={1} minWidth={0}>
            {props.editor}
          </box>
        </box>
        {/* Keep the status row from crowding the cursor line. */}
        <box height={1} flexShrink={0} />
        <box flexDirection="row" justifyContent="space-between">
          <box flexGrow={1} flexShrink={1} minWidth={0} marginRight={1} paddingLeft={2}>
            <text selectable={false} wrapMode="none" truncate>
              <span fg={policyColor(theme, props.approvalMode)}>
                {formatStatus(props.approvalMode)}
                {props.approvalLocked ? ' (locked)' : ''}
              </span>
              <span fg={theme.faint}> · </span>
              <span fg={theme.text}>{props.targetLabel}</span>
              <span fg={theme.faint}> · </span>
              <span fg={theme.muted}>{props.modelLabel}</span>
              {props.effort !== 'default' && props.width >= 64 ? (
                <>
                  <span fg={theme.faint}> (</span>
                  <span fg={theme.yellow}>{props.effort}</span>
                  <span fg={theme.faint}>)</span>
                </>
              ) : null}
            </text>
          </box>
          {shownStatus ? (
            <box flexShrink={0} width={Math.min(shownStatus.length, statusWidth)}>
              <text selectable={false} fg={theme.faint} wrapMode="none" truncate>
                {contextualStatus ? (
                  shownStatus
                ) : (
                  <>
                    <span fg={theme.text}>Ctrl+P</span>
                    {shownStatus.length > 'Ctrl+P'.length ? (
                      <span fg={theme.faint}> commands</span>
                    ) : null}
                  </>
                )}
              </text>
            </box>
          ) : null}
        </box>
      </box>
    </box>
  );
}
