import React, { useRef } from 'react';
import type { MouseEvent as OpenTuiMouseEvent } from '@opentui/core';
import type { HostView } from '../../core/types.js';
import { theme } from '../theme.js';
import { buildSidebarEntries, windowSidebar } from '../sidebarModel.js';
import { textAttributes } from './style.js';

const STATUS_STYLE: Record<HostView['status'], { icon: string; color: string }> = {
  connected: { icon: '●', color: theme.success },
  connecting: { icon: '◐', color: theme.warning },
  reconnecting: { icon: '◌', color: theme.warning },
  'auth-failed': { icon: '✗', color: theme.error },
  error: { icon: '✗', color: theme.error },
  disconnected: { icon: '○', color: theme.faint },
};

/**
 * Host inventory. The pane is unframed: a single vertical rule separates it
 * from the transcript, and the rule brightens while the pane has focus.
 *
 * The list is windowed around the cursor, so a long inventory still shows the
 * selected host. Overflow counters name how many hosts are hidden on each side.
 */
export const Sidebar = React.memo(function Sidebar(props: {
  hosts: HostView[];
  targetHosts: string[];
  index: number;
  focused: boolean;
  width: number;
  height: number;
  onMouseDown?: (event: OpenTuiMouseEvent) => void;
  onSelectHost?: (index: number) => void;
  onHostMenu?: (index: number, x: number, y: number) => void;
}): React.ReactNode {
  const entries = buildSidebarEntries(props.hosts);

  // Keep the footer at four lines at every width so its rule lines up with the
  // top rule of the prompt bar instead of drifting up by a row. The key column
  // is padded so the descriptions line up.
  const footer: Array<[string, string]> = props.width < 30
    ? [['c/x/r', 'connect'], ['a/e/d', 'edit'], ['space', 'target'], ['tab', 'focus']]
    : [['c/x/r', 'connect'], ['a/e/d', 'add/edit/delete'], ['space', 'target'], ['tab', 'focus']];

  // The header and the footer rule take two rows; an overflow counter takes one
  // more. The rest is the host window. The scroll position is remembered so the
  // list only moves when the cursor leaves the visible area.
  const capacity = Math.max(1, props.height - 2 - footer.length);
  // Gap rows are decorative. Drop them before hiding hosts from the counter.
  let list = entries;
  if (entries.length > capacity) {
    const compact = buildSidebarEntries(props.hosts, false);
    if (compact.length <= capacity) list = compact;
  }
  const overflow = list.length > capacity;
  const showCounter = overflow && capacity > 2;
  const windowSize = Math.max(1, capacity - (showCounter ? 1 : 0));
  const scroll = useRef(0);
  const { visible, start, hiddenAbove, hiddenBelow } = windowSidebar(
    list,
    props.index,
    windowSize,
    scroll.current,
  );
  scroll.current = start;

  const more: string[] = [];
  if (hiddenAbove > 0) more.push(`↑${hiddenAbove}`);
  if (hiddenBelow > 0) more.push(`↓${hiddenBelow}`);

  const ruleWidth = Math.max(1, props.width - 3);
  // Every host is targeted by default; per-row markers and brighter names only
  // add information when the target set is a subset.
  const allTargeted =
    props.hosts.length > 0 && props.targetHosts.length === props.hosts.length;
  const showTargetLabel = props.hosts.length > 0 && props.width >= 24;

  return (
    <box
      flexDirection="column"
      width={props.width}
      height={props.height}
      flexShrink={0}
      border={['right']}
      borderColor={props.focused ? theme.accent : theme.border}
      paddingX={1}
      overflow="hidden"
      onMouseDown={props.onMouseDown}
    >
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={textAttributes({ bold: true })} fg={theme.muted}>
          HOSTS
        </text>
        <text>
          <span fg={theme.text}>{props.targetHosts.length}</span>
          <span fg={theme.faint}>/{props.hosts.length}</span>
          {showTargetLabel ? <span fg={theme.faint}> targeted</span> : null}
        </text>
      </box>
      {entries.length === 0 ? (
        <>
          <text fg={theme.muted}>No hosts yet.</text>
          <text fg={theme.faint}>Press a to add one.</text>
        </>
      ) : (
        visible.map((entry) => {
          if (entry.kind === 'gap') return <text key={entry.key}> </text>;
          if (entry.kind === 'group') {
            const groupWidth = Math.max(4, props.width - 3);
            return (
              <text
                key={entry.key}
                fg={theme.faint}
                attributes={textAttributes({ bold: true })}
              >
                {entry.label.length > groupWidth
                  ? `${entry.label.slice(0, groupWidth - 1)}…`
                  : entry.label}
              </text>
            );
          }
          const view = entry.view;
          const style = STATUS_STYLE[view.status];
          const targeted = props.targetHosts.includes(view.host.name);
          const cursor = props.focused && entry.index === props.index;
          const reconnect =
            view.status === 'reconnecting' && view.attempt > 0
              ? ` ↻${view.attempt}`
              : '';
          const nameWidth = Math.max(4, props.width - 9 - reconnect.length);
          const name =
            view.host.name.length > nameWidth
              ? `${view.host.name.slice(0, nameWidth - 1)}…`
              : view.host.name;
          const emphasized = cursor || (targeted && !allTargeted);
          return (
            <box
              key={entry.key}
              height={1}
              flexShrink={0}
              backgroundColor={cursor ? theme.panel : undefined}
              onMouseDown={(event) => {
                if (event.button === 0) {
                  event.stopPropagation();
                  props.onSelectHost?.(entry.index);
                } else if (event.button === 2) {
                  event.stopPropagation();
                  props.onHostMenu?.(entry.index, event.x, event.y);
                }
              }}
            >
              <text wrapMode="none" truncate>
                <span fg={cursor ? theme.accent : theme.faint}>{cursor ? '›' : ' '}</span>
                {' '}
                <span fg={style.color}>{style.icon}</span>
                {' '}
                {/* The marker is the target state, so it keeps the target
                    color even when every host is targeted; names stay muted in
                    that default state to avoid shouting. */}
                <span fg={theme.accent}>{targeted ? '▌' : ' '}</span>
                {' '}
                <span
                  attributes={textAttributes({ bold: cursor })}
                  fg={emphasized ? theme.text : theme.muted}
                >
                  {name}
                </span>
                <span fg={theme.warning}>{reconnect}</span>
              </text>
            </box>
          );
        })
      )}
      {showCounter && more.length > 0 ? (
        <text fg={theme.faint} wrapMode="none" truncate>
          … {more.join(' · ')}
        </text>
      ) : null}
      <box flexGrow={1} />
      <text fg={theme.border}>{'─'.repeat(ruleWidth)}</text>
      {footer.map(([keys, action]) => (
        <text key={keys} wrapMode="none" truncate>
          <span fg={theme.muted}>{keys.padEnd(6)}</span>
          <span fg={theme.faint}>{action}</span>
        </text>
      ))}
    </box>
  );
});
