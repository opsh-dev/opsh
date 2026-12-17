import React from 'react';
import type { ApprovalMode } from '../../config/types.js';
import { BREAKPOINTS, GLYPHS, KEY_LABELS, SPACING } from '../design.js';
import { stableSuggestionWindow, type Suggestion } from '../input/slash.js';
import { wheelScrollStart } from '../menu/listModel.js';
import { wheelRows } from '../input/mouse.js';
import { formatStatus } from '../format.js';
import { serverStatusStyle } from '../remote/serverStatus.js';
import type { ServerStatus } from '../remote/types.js';
import type { UpdateState } from '../state.js';
import { policyColor } from '../theme.js';
import { updateBadge } from '../updates.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

/**
 * Flat top bar: brand and secondary labels on the left, task server status on
 * the right once a server is connected. A single rule underneath separates it from the body.
 */
export const Header = React.memo(function Header(props: {
  width: number;
  server?: ServerStatus;
  update?: UpdateState;
  opacity?: number;
}): React.ReactNode {
  const theme = useTheme();
  const compact = props.width < BREAKPOINTS.compact;
  const minimal = props.width < BREAKPOINTS.minimal;
  const server = props.server ? serverStatusStyle(theme, props.server) : undefined;
  const badge = minimal ? undefined : updateBadge(props.update, props.width);
  return (
    <box
      flexDirection="row"
      height={2}
      flexShrink={0}
      border={['bottom']}
      borderColor={theme.border.base}
      justifyContent="space-between"
      alignItems="center"
      paddingX={SPACING.xs}
      overflow="hidden"
      opacity={props.opacity}
    >
      <box flexShrink={1} minWidth={0} marginRight={SPACING.sm}>
        <text selectable={false} wrapMode="none" truncate>
          <span attributes={textAttributes({ bold: true })} fg={theme.hue.accent[200]}>
            {GLYPHS.brand}
          </span>
          <span attributes={textAttributes({ bold: true })} fg={theme.text.base}>
            {' '}
            opsh
          </span>
          {badge ? (
            <span
              fg={
                badge.tone === 'warning'
                  ? theme.text.feedback.warning.base
                  : theme.text.faint
              }
            >
              {' '}
              {badge.text}
            </span>
          ) : null}
          {compact ? null : <span fg={theme.text.muted}> · operator shell</span>}
        </text>
      </box>
      {server ? (
        <box flexShrink={0}>
          <text selectable={false} wrapMode="none" truncate>
            <span fg={server.color}>{server.icon}</span>
            <span fg={props.server === 'private' ? theme.text.faint : theme.text.muted}> {server.label}</span>
          </text>
        </box>
      ) : null}
    </box>
  );
});

/** Popup on the transcript's last row, just above the prompt's top rule. */
export function JumpToBottom(props: {
  /** Row of the transcript pane to cover. */
  top: number;
  width: number;
  opacity?: number;
  onJump: () => void;
}): React.ReactNode {
  const theme = useTheme();
  const [hovered, setHovered] = React.useState(false);
  const full = `Jump to bottom (${KEY_LABELS.ctrlEnd}) ${GLYPHS.moreDown}`;
  const compact = `${KEY_LABELS.ctrlEnd} ${GLYPHS.moreDown}`;
  const label = full.length + 2 * SPACING.xs <= props.width ? full : compact;
  const left = Math.max(0, Math.floor((props.width - label.length - 2 * SPACING.xs) / 2));
  return (
    <box
      position="absolute"
      top={props.top}
      left={left}
      height={1}
      zIndex={1}
      paddingX={SPACING.xs}
      backgroundColor={hovered ? theme.background.raised.high : theme.background.raised.base}
      opacity={props.opacity}
      onMouseOver={() => setHovered(true)}
      onMouseOut={() => setHovered(false)}
      onMouseDown={(event) => {
        if (event.button === 0) props.onJump();
      }}
    >
      <text
        selectable={false}
        fg={hovered ? theme.text.base : theme.text.muted}
        wrapMode="none"
        truncate
      >
        {label}
      </text>
    </box>
  );
}

export function InputBar(props: {
  width: number;
  editor: React.ReactNode;
  inputRows: number;
  totalInputLines: number;
  /** The first prompt line is the first visible textarea row. */
  showPromptMarker: boolean;
  focused: boolean;
  targetLabel: string;
  branchLabel?: string;
  modelLabel: string;
  effort: string;
  approvalMode: ApprovalMode;
  approvalLocked: boolean;
  btwRunning?: boolean;
  suggestions: Suggestion[];
  suggestionIndex: number;
  maxSuggestionRows?: number;
  onSuggestionHover?: (index: number) => void;
  onSuggestionChoose?: (index: number) => void;
}): React.ReactNode {
  const theme = useTheme();
  // The input area is where the operator acts, so it carries the mode color.
  // Peach stays the brand/focus accent for the rest of the chrome.
  const modeColor = policyColor(theme, props.approvalMode);
  const maxSuggestionRows = props.maxSuggestionRows ?? 8;
  const suggestionSize = Math.max(1, Math.min(maxSuggestionRows, props.suggestions.length));
  const [suggestionScroll, setSuggestionScroll] = React.useState(0);
  const lastSuggestionIndex = React.useRef(props.suggestionIndex);
  const lastSuggestions = React.useRef(props.suggestions);
  const lastSuggestionRows = React.useRef(maxSuggestionRows);
  const lastPointer = React.useRef<{ x: number; y: number } | null>(null);
  const suggestionStart = Math.min(
    Math.max(0, suggestionScroll),
    Math.max(0, props.suggestions.length - suggestionSize),
  );
  const suggestionView = {
    items: props.suggestions.slice(suggestionStart, suggestionStart + suggestionSize),
    start: suggestionStart,
  };

  React.useLayoutEffect(() => {
    setSuggestionScroll((current) => {
      let next = current;
      const suggestionsChanged =
        props.suggestions !== lastSuggestions.current ||
        maxSuggestionRows !== lastSuggestionRows.current;
      if (suggestionsChanged) {
        lastSuggestions.current = props.suggestions;
        lastSuggestionRows.current = maxSuggestionRows;
        next = 0;
      }
      if (suggestionsChanged || props.suggestionIndex !== lastSuggestionIndex.current) {
        lastSuggestionIndex.current = props.suggestionIndex;
        next = stableSuggestionWindow(
          props.suggestions,
          props.suggestionIndex,
          maxSuggestionRows,
          next,
        ).start;
      }
      return next;
    });
  }, [props.suggestions, props.suggestionIndex, maxSuggestionRows]);
  const selectedSuggestion = Math.min(props.suggestionIndex, Math.max(0, props.suggestions.length - 1));
  const labelWidth = Math.min(
    18,
    Math.max(0, ...props.suggestions.map((entry) => entry.label.length)),
  );
  let status = '';
  let compactStatus = '';
  if (props.suggestions.length > 0) {
    const counter =
      props.suggestions.length > suggestionView.items.length
        ? ` · ${selectedSuggestion + 1}/${props.suggestions.length}`
        : '';
    status = `${KEY_LABELS.tab} complete${counter}`;
    compactStatus = `${KEY_LABELS.tab}${counter}`;
  } else if (props.totalInputLines > 1) {
    status = `${KEY_LABELS.upDown} move`;
    compactStatus = `${KEY_LABELS.upDown} move`;
  }
  const statusWidth = Math.max(14, Math.floor((props.width - 2) * 0.52));
  const shownStatus = status.length <= statusWidth ? status : compactStatus;

  return (
    <box
      flexDirection="column"
      border={['top', 'bottom']}
      borderColor={props.focused ? modeColor : theme.border.base}
      flexShrink={0}
    >
      {props.suggestions.length > 0 ? (
        <box
          flexDirection="column"
          backgroundColor={theme.background.raised.base}
          marginBottom={SPACING.xs}
          flexShrink={0}
          onMouseDown={(event) => {
            lastPointer.current = { x: event.x, y: event.y };
            event.stopPropagation();
          }}
          onMouseScroll={(event) => {
            const delta = wheelRows(event);
            if (delta === 0) return;
            lastPointer.current = { x: event.x, y: event.y };
            event.stopPropagation();
            event.preventDefault();
            setSuggestionScroll((current) =>
              wheelScrollStart(
                current,
                delta,
                props.suggestions.length,
                suggestionSize,
              ),
            );
          }}
        >
          {suggestionView.items.map((entry, offset) => {
            const index = suggestionView.start + offset;
            const selected = index === selectedSuggestion;
            return (
              <box
                key={`${entry.kind}-${entry.mentionPath ?? entry.label}`}
                paddingX={SPACING.xs}
                backgroundColor={selected ? theme.background.raised.high : undefined}
                flexShrink={0}
                onMouseMove={(event) => {
                  const last = lastPointer.current;
                  if (last && last.x === event.x && last.y === event.y) return;
                  lastPointer.current = { x: event.x, y: event.y };
                  props.onSuggestionHover?.(index);
                }}
                onMouseDown={(event) => {
                  event.stopPropagation();
                  if (event.button !== 0) return;
                  event.preventDefault();
                  lastPointer.current = { x: event.x, y: event.y };
                  props.onSuggestionHover?.(index);
                  props.onSuggestionChoose?.(index);
                }}
              >
                <text
                  fg={selected ? theme.hue.accent[200] : undefined}
                  wrapMode="none"
                  truncate
                >
                  {selected ? `${GLYPHS.cursor} ` : '  '}
                  <span
                    attributes={textAttributes({ bold: selected })}
                    fg={selected ? theme.text.base : theme.text.muted}
                  >
                    {entry.label.padEnd(labelWidth)}
                  </span>
                  {entry.description ? (
                    <span fg={theme.text.faint}> {entry.description}</span>
                  ) : null}
                </text>
              </box>
            );
          })}
        </box>
      ) : null}
      <box flexDirection="column" paddingX={SPACING.xs} flexShrink={0}>
        <box flexDirection="row" height={props.inputRows} flexShrink={0} minWidth={0}>
          <box flexDirection="column" width={SPACING.sm} flexShrink={0}>
            {Array.from({ length: props.inputRows }, (_, index) => (
              <text
                key={index}
                selectable={false}
                fg={
                  index === 0
                    ? props.focused
                      ? modeColor
                      : theme.text.faint
                    : theme.text.faint
                }
              >
                {index === 0 && props.showPromptMarker ? `${GLYPHS.brand} ` : '  '}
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
          <box flexGrow={1} flexShrink={1} minWidth={0} marginRight={1} paddingLeft={SPACING.sm}>
            <text selectable={false} wrapMode="none" truncate>
              <span fg={policyColor(theme, props.approvalMode)}>
                {formatStatus(props.approvalMode)}
                {props.approvalLocked ? ' (locked)' : ''}
              </span>
              <span fg={theme.text.faint}>{GLYPHS.separator}</span>
              <span fg={theme.text.base}>{props.targetLabel}</span>
              {props.branchLabel ? (
                <>
                  <span fg={theme.text.faint}>{GLYPHS.separator}</span>
                  <span fg={theme.hue.accent[200]}>
                    {GLYPHS.branch} {props.branchLabel}
                  </span>
                </>
              ) : null}
              <span fg={theme.text.faint}>{GLYPHS.separator}</span>
              <span fg={theme.text.muted}>{props.modelLabel}</span>
              {props.btwRunning ? (
                <>
                  <span fg={theme.text.faint}>{GLYPHS.separator}</span>
                  <span fg={theme.hue.accent[200]}>/btw</span>
                </>
              ) : null}
              {props.effort !== 'default' && props.width >= BREAKPOINTS.transcriptTarget ? (
                <>
                  <span fg={theme.text.faint}> (</span>
                  <span fg={theme.text.feedback.warning.base}>{props.effort}</span>
                  <span fg={theme.text.faint}>)</span>
                </>
              ) : null}
            </text>
          </box>
          {shownStatus ? (
            <box flexShrink={0} width={Math.min(shownStatus.length, statusWidth)}>
              <text selectable={false} fg={theme.text.faint} wrapMode="none" truncate>
                {shownStatus}
              </text>
            </box>
          ) : null}
        </box>
      </box>
    </box>
  );
}
