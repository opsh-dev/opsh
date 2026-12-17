import React, { useRef, useState } from 'react';
import type { BoxRenderable, MouseEvent as OpenTuiMouseEvent } from '@opentui/core';
import type { HostView } from '../../core/types.js';
import { hostGroup, UNGROUPED } from '../../core/group.js';
import { GLYPHS, KEY_LABELS, SPACING } from '../design.js';
import { hostStatusStyle } from '../hosts/hostStatus.js';
import { buildSidebarEntries, sidebarHeading, windowSidebar } from '../hosts/sidebarModel.js';
import { runningColor } from '../theme.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

/**
 * Host inventory. The pane is unframed: a single vertical rule separates it
 * from the transcript, and the rule brightens while the pane has focus.
 *
 * The list is windowed around the cursor, so a long inventory still shows the
 * selected host. Overflow counters name how many hosts are hidden on each side.
 */
export const Sidebar = React.memo(function Sidebar(props: {
  hosts: HostView[];
  groups: string[];
  targetHosts: string[];
  index: number;
  focused: boolean;
  width: number;
  height: number;
  /** Dim the pane while a floating menu owns the foreground. */
  opacity?: number;
  onMouseDown?: (event: OpenTuiMouseEvent) => void;
  onSelectHost?: (index: number) => void;
  onHostMenu?: (index: number, x: number, y: number) => void;
  onGroupMenu?: (group: string, x: number, y: number) => void;
  onCollectionMenu?: (x: number, y: number) => void;
  onMoveHost?: (host: string, group: string | null) => void;
  onMoveGroup?: (group: string, target: string | null) => void;
  onResize?: (width: number) => void;
}): React.ReactNode {
  const theme = useTheme();
  const entries = buildSidebarEntries(props.hosts, props.groups);

  // Keep the footer at four hint rows at every width so its rule lines up with
  // the top rule of the prompt bar. One layout avoids the sidebar changing
  // shape when the terminal width crosses a breakpoint.
  const footer: Array<[string, string]> = [
    ['c/x/r', 'connect'],
    ['a/e/d', 'host'],
    [KEY_LABELS.space, 'target'],
    ['g/m/n', 'group'],
  ];

  // The header and the footer rule take two rows; an overflow counter takes one
  // more. The rest is the host window. The scroll position is remembered so the
  // list only moves when the cursor leaves the visible area.
  const capacity = Math.max(1, props.height - 2 - footer.length);
  // Gap rows are decorative. Drop them before hiding hosts from the counter.
  let list = entries;
  if (entries.length > capacity) {
    const compact = buildSidebarEntries(props.hosts, props.groups, false);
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

  const root = useRef<BoxRenderable>(null);
  const resizing = useRef(false);
  const dragHost = useRef<string | null>(null);
  const dragGroup = useRef<string | null>(null);
  const dropGroup = useRef<string | undefined>(undefined);
  const [dragging, setDragging] = useState<'host' | 'group' | null>(null);
  const [dropHighlight, setDropHighlight] = useState<string | undefined>(undefined);

  const END = '\u0000';
  const dropTargetAt = (x: number, y: number): string | undefined => {
    const box = root.current;
    if (!box) return undefined;
    if (x < box.screenX || x >= box.screenX + props.width) return undefined;
    if (y < box.screenY || y >= box.screenY + props.height) return undefined;
    const index = y - box.screenY - 1;
    const entry = visible[index];
    if (entry) {
      if (entry.kind === 'host') return hostGroup(entry.view.host);
      if (entry.kind === 'group') return entry.label;
      if (entry.kind === 'empty') return entry.group;
      return undefined;
    }
    return index >= visible.length ? END : undefined;
  };
  const updateDrop = (group: string | undefined): void => {
    if (dropGroup.current === group) return;
    dropGroup.current = group;
    setDropHighlight(group);
  };
  const finishDrag = (): void => {
    const host = dragHost.current;
    const group = dragGroup.current;
    const target = dropGroup.current;
    dragHost.current = null;
    dragGroup.current = null;
    dropGroup.current = undefined;
    setDragging(null);
    setDropHighlight(undefined);
    if (target === undefined) return;
    if (host && target !== END) {
      props.onMoveHost?.(host, target === UNGROUPED ? null : target);
    } else if (group) {
      props.onMoveGroup?.(
        group,
        target === UNGROUPED || target === END ? null : target,
      );
    }
  };

  const more: string[] = [];
  if (hiddenAbove > 0) more.push(`${GLYPHS.moreUp}${hiddenAbove}`);
  if (hiddenBelow > 0) more.push(`${GLYPHS.moreDown}${hiddenBelow}`);

  const ruleWidth = Math.max(1, props.width - 3);
  const ruleHint =
    ruleWidth >= 'tab focus'.length + 2
      ? 'tab focus'
      : ruleWidth >= 'tab'.length + 2
        ? 'tab'
        : '';
  const hintWidth = ruleHint.length > 0 ? ruleHint.length + 2 : 0;
  const leftRule = Math.max(0, Math.floor((ruleWidth - hintWidth) / 2));
  const rightRule = Math.max(0, ruleWidth - leftRule - hintWidth);
  // Group drags show an insertion line: reuse the gap row before the target
  // group when possible, otherwise draw one extra row above it.
  const groupDragTarget = dragging === 'group' ? dropHighlight : undefined;
  const dragSourceGroup = dragging === 'group' ? dragGroup.current : null;
  let replaceGap = -1;
  let lineBefore = -1;
  if (groupDragTarget !== undefined && groupDragTarget !== dragSourceGroup) {
    if (groupDragTarget === END) {
      lineBefore = visible.length;
    } else {
      const targetIndex = visible.findIndex(
        (entry) =>
          (entry.kind === 'group' && entry.label === groupDragTarget) ||
          (entry.kind === 'empty' && entry.group === groupDragTarget),
      );
      const sourceIndex = dragSourceGroup
        ? visible.findIndex(
            (entry) =>
              (entry.kind === 'group' && entry.label === dragSourceGroup) ||
              (entry.kind === 'empty' && entry.group === dragSourceGroup),
          )
        : -1;
      if (targetIndex >= 0) {
        if (sourceIndex >= 0 && sourceIndex < targetIndex) {
          // Dragging down: the line goes after the target group's contents.
          // An empty group has a placeholder row that belongs to the group.
          let end = targetIndex + 1;
          while (
            end < visible.length &&
            (visible[end]?.kind === 'host' || visible[end]?.kind === 'empty')
          ) {
            end += 1;
          }
          if (end < visible.length && visible[end]?.kind === 'gap') {
            replaceGap = end;
          } else {
            lineBefore = end;
          }
        } else if (targetIndex > 0 && visible[targetIndex - 1]?.kind === 'gap') {
          replaceGap = targetIndex - 1;
        } else {
          lineBefore = targetIndex;
        }
      }
    }
  }
  const dropLine = (key: string): React.ReactNode => (
    <text key={key} fg={theme.hue.accent[200]} wrapMode="none" truncate>
      {GLYPHS.rule.repeat(ruleWidth)}
    </text>
  );
  // Every host is targeted by default; per-row markers and brighter names only
  // add information when the target set is a subset.
  const allTargeted =
    props.hosts.length > 0 && props.targetHosts.length === props.hosts.length;
  const connected = props.hosts.filter((view) => view.status === 'connected').length;
  const connectedStyle = hostStatusStyle(theme, 'connected');
  const { showConnected, showTargetLabel } = sidebarHeading(
    ruleWidth,
    connected,
    props.targetHosts.length,
    props.hosts.length,
  );

  return (
    <box
      flexDirection="column"
      width={props.width}
      height={props.height}
      flexShrink={0}
      border={['right']}
      borderColor={props.focused ? theme.background.action.primary.focused : theme.border.base}
      paddingX={SPACING.xs}
      overflow="hidden"
      opacity={props.opacity}
      ref={root}
      onMouseDown={(event) => {
        const box = root.current;
        if (event.button === 0 && box && event.x >= box.screenX + props.width - 1) {
          event.stopPropagation();
          resizing.current = true;
          props.onMouseDown?.(event);
          return;
        }
        if (event.button === 2) {
          event.stopPropagation();
          props.onCollectionMenu?.(event.x, event.y);
          return;
        }
        props.onMouseDown?.(event);
      }}
      onMouseDrag={(event) => {
        if (!resizing.current || event.button !== 0) return;
        const box = root.current;
        if (!box) return;
        props.onResize?.(event.x - box.screenX + 1);
      }}
      onMouseDragEnd={() => {
        resizing.current = false;
      }}
      onMouseUp={() => {
        resizing.current = false;
      }}
    >
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={textAttributes({ bold: true })} fg={theme.text.muted}>
          HOSTS
          {showConnected ? (
            <span fg={connectedStyle.color}>
              {' '}
              {connectedStyle.icon}
              {connected}
            </span>
          ) : null}
        </text>
        <text>
          <span fg={theme.text.base}>{props.targetHosts.length}</span>
          <span fg={theme.text.faint}>/{props.hosts.length}</span>
          {showTargetLabel ? <span fg={theme.text.faint}> targeted</span> : null}
        </text>
      </box>
      {entries.length === 0 ? (
        <>
          <text fg={theme.text.muted} wrapMode="none" truncate>
            No hosts yet.
          </text>
          <text fg={theme.text.faint} wrapMode="none" truncate>
            Tab, then a to add.
          </text>
        </>
      ) : (
        visible.map((entry, entryIndex) => {
          if (entry.kind === 'gap') {
            return entryIndex === replaceGap ? (
              dropLine(entry.key)
            ) : (
              <text key={entry.key}> </text>
            );
          }
          if (entry.kind === 'group') {
            const groupWidth = Math.max(4, props.width - 3);
            const dropping = dragging === 'host' && dropHighlight === entry.label;
            const header = (
              <text
                key={entry.key}
                selectable={false}
                fg={dropping ? theme.hue.accent[200] : theme.text.faint}
                bg={dropping ? theme.background.raised.high : undefined}
                attributes={textAttributes({ bold: true })}
                onMouseDown={(event) => {
                  if (event.button !== 2) return;
                  event.stopPropagation();
                  props.onGroupMenu?.(entry.label, event.x, event.y);
                }}
                onMouseDrag={(event) => {
                  if (event.button !== 0) return;
                  if (!dragGroup.current && !dragHost.current) {
                    dragGroup.current = entry.label;
                    setDragging('group');
                  }
                  updateDrop(dropTargetAt(event.x, event.y));
                }}
                onMouseDragEnd={() => finishDrag()}
              >
                {entry.label.length > groupWidth
                  ? `${entry.label.slice(0, groupWidth - 1)}${GLYPHS.ellipsis}`
                  : entry.label}
              </text>
            );
            return entryIndex === lineBefore ? (
              <React.Fragment key={entry.key}>
                {dropLine(`drop-${entry.key}`)}
                {header}
              </React.Fragment>
            ) : (
              header
            );
          }
          if (entry.kind === 'empty') {
            const dropping = dragging === 'host' && dropHighlight === entry.group;
            const row = (
              <text
                key={entry.key}
                selectable={false}
                fg={dropping ? theme.hue.accent[200] : theme.text.faint}
                bg={dropping ? theme.background.raised.high : undefined}
                onMouseDown={(event) => {
                  if (event.button !== 2) return;
                  event.stopPropagation();
                  props.onGroupMenu?.(entry.group, event.x, event.y);
                }}
                onMouseDrag={(event) => {
                  if (event.button !== 0) return;
                  if (!dragGroup.current && !dragHost.current) {
                    dragGroup.current = entry.group;
                    setDragging('group');
                  }
                  updateDrop(dropTargetAt(event.x, event.y));
                }}
                onMouseDragEnd={() => finishDrag()}
              >
                {'  '}(empty)
              </text>
            );
            return entryIndex === lineBefore ? (
              <React.Fragment key={entry.key}>
                {dropLine(`drop-${entry.key}`)}
                {row}
              </React.Fragment>
            ) : (
              row
            );
          }
          const view = entry.view;
          const style = hostStatusStyle(theme, view.status);
          const targeted = props.targetHosts.includes(view.host.name);
          const cursor = props.focused && entry.index === props.index;
          const reconnect =
            view.status === 'reconnecting' && view.attempt > 0
              ? ` ${GLYPHS.reconnect}${view.attempt}`
              : '';
          const nameWidth = Math.max(4, props.width - 9 - reconnect.length);
          const name =
            view.host.name.length > nameWidth
              ? `${view.host.name.slice(0, nameWidth - 1)}${GLYPHS.ellipsis}`
              : view.host.name;
          const emphasized = cursor || (targeted && !allTargeted);
          return (
            <box
              key={entry.key}
              height={1}
              flexShrink={0}
              backgroundColor={cursor ? theme.background.raised.high : undefined}
              onMouseDown={(event) => {
                if (event.button === 0) {
                  event.stopPropagation();
                  props.onSelectHost?.(entry.index);
                } else if (event.button === 2) {
                  event.stopPropagation();
                  props.onHostMenu?.(entry.index, event.x, event.y);
                }
              }}
              onMouseDrag={(event) => {
                if (event.button !== 0) return;
                if (!dragHost.current) {
                  dragHost.current = view.host.name;
                  setDragging('host');
                }
                updateDrop(dropTargetAt(event.x, event.y));
              }}
              onMouseDragEnd={() => finishDrag()}
            >
              <text selectable={false} wrapMode="none" truncate>
                <span fg={cursor ? theme.hue.accent[200] : theme.text.faint}>{cursor ? GLYPHS.cursor : ' '}</span>
                {' '}
                <span fg={style.color}>{style.icon}</span>
                {' '}
                {/* The marker is the target state, so it keeps the target
                    color even when every host is targeted; names stay muted in
                    that default state to avoid shouting. */}
                <span fg={theme.hue.accent[200]}>{targeted ? GLYPHS.target : ' '}</span>
                {' '}
                <span
                  attributes={textAttributes({ bold: cursor })}
                  fg={emphasized ? theme.text.base : theme.text.muted}
                >
                  {name}
                </span>
                <span fg={runningColor(theme)}>{reconnect}</span>
              </text>
            </box>
          );
        })
      )}
      {showCounter && more.length > 0 ? (
        <text fg={theme.text.faint} wrapMode="none" truncate>
          {GLYPHS.ellipsis} {more.join(GLYPHS.separator)}
        </text>
      ) : null}
      {lineBefore === visible.length ? dropLine('drop-end') : null}
      <box flexGrow={1} />
      <text fg={theme.border.base} wrapMode="none" truncate>
        <span fg={theme.border.base}>{GLYPHS.rule.repeat(leftRule)}</span>
        {ruleHint ? <span fg={theme.text.faint}> {ruleHint} </span> : null}
        <span fg={theme.border.base}>{GLYPHS.rule.repeat(rightRule)}</span>
      </text>
      {footer.map(([keys, action]) => (
        <text key={keys} wrapMode="none" truncate>
          <span fg={theme.text.muted}>{keys.padEnd(6)}</span>
          <span fg={theme.text.faint}>{action}</span>
        </text>
      ))}
    </box>
  );
});
