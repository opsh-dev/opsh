import React from 'react';
import type { HostView } from '../../core/types.js';
import { hostStatusStyle } from '../hostStatus.js';
import { buildSidebarEntries, windowSidebar } from '../sidebarModel.js';
import { suggestionWindow } from '../slash.js';
import type { CommandMenuState } from '../state.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

/**
 * The /hosts root menu. A compact host-status preview sits beside a grouped
 * action list so host maintenance does not need a separate "list hosts" item.
 */
export function HostsMenu(props: {
  menu: CommandMenuState;
  hosts: HostView[];
  groups: string[];
  targetHosts: string[];
  width: number;
  maxHeight: number;
  onMove: (delta: number) => void;
  onChoose: () => void;
}): React.ReactNode {
  const theme = useTheme();
  const width = Math.min(96, Math.max(24, props.width));
  // Title, hint, and the two border rows.
  const chromeRows = 4;
  const bodyRows = Math.max(1, props.maxHeight - chromeRows);
  const sectionCount = new Set(
    props.menu.items.flatMap((item) => (item.section ? [item.section] : [])),
  ).size;
  const maxItemRows = Math.max(1, bodyRows - sectionCount);
  const overflow = props.menu.items.length > maxItemRows;
  const visibleItemRows = Math.max(1, maxItemRows - (overflow ? 2 : 0));
  const view = suggestionWindow(props.menu.items, props.menu.index, visibleItemRows);
  const labelWidth = Math.min(
    24,
    Math.max(10, ...props.menu.items.map((item) => item.label.length)),
  );
  const wide = width >= 64;
  const previewWidth = Math.max(18, Math.min(30, Math.floor(width * 0.32)));
  const counter = `${props.menu.index + 1}/${props.menu.items.length}`;

  const entries = buildSidebarEntries(props.hosts, props.groups, false);
  let previewCapacity = Math.max(1, bodyRows - 1);
  const previewOverflow = entries.length > previewCapacity;
  if (previewOverflow) previewCapacity = Math.max(1, previewCapacity - 1);
  const preview = windowSidebar(entries, -1, previewCapacity, 0);
  const targeted = props.hosts.filter((view) =>
    props.targetHosts.includes(view.host.name),
  ).length;

  return (
    <box
      width={width}
      flexDirection="column"
      borderStyle="single"
      borderColor={theme.border}
      backgroundColor={theme.panel}
      paddingX={1}
      flexShrink={0}
    >
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={textAttributes({ bold: true })} fg={theme.text}>
          Hosts
        </text>
        <text fg={theme.faint}>esc cancel</text>
      </box>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={theme.faint} wrapMode="none" truncate>
          Enter selects · Esc cancels
        </text>
        <text fg={theme.faint}> {counter}</text>
      </box>
      <box flexDirection="row">
        {wide ? (
          <box
            width={previewWidth}
            flexDirection="column"
            border={['right']}
            borderColor={theme.border}
            paddingRight={1}
            marginRight={1}
            flexShrink={0}
          >
            <box flexDirection="row" justifyContent="space-between">
              <text attributes={textAttributes({ bold: true })} fg={theme.muted}>
                HOSTS
              </text>
              <text>
                <span fg={theme.text}>{targeted}</span>
                <span fg={theme.faint}>/{props.hosts.length}</span>
              </text>
            </box>
            {entries.length === 0 ? (
              <text fg={theme.muted}>No hosts yet.</text>
            ) : (
              preview.visible.map((entry) => {
                if (entry.kind === 'gap') return <text key={entry.key}> </text>;
                if (entry.kind === 'group') {
                  return (
                    <text
                      key={entry.key}
                      wrapMode="none"
                      truncate
                      attributes={textAttributes({ bold: true })}
                      fg={theme.faint}
                    >
                      {entry.label}
                    </text>
                  );
                }
                if (entry.kind === 'empty') {
                  return (
                    <text key={entry.key} fg={theme.faint} wrapMode="none" truncate>
                      {'  '}(empty)
                    </text>
                  );
                }
                const style = hostStatusStyle(theme, entry.view.status);
                const isTargeted = props.targetHosts.includes(entry.view.host.name);
                const nameWidth = Math.max(4, previewWidth - 8);
                const name =
                  entry.view.host.name.length > nameWidth
                    ? `${entry.view.host.name.slice(0, nameWidth - 1)}…`
                    : entry.view.host.name;
                return (
                  <text key={entry.key} wrapMode="none" truncate>
                    <span fg={style.color}>{style.icon}</span>
                    {' '}
                    <span fg={theme.accent}>{isTargeted ? '▌' : ' '}</span>
                    {' '}
                    <span fg={isTargeted ? theme.text : theme.muted}>{name}</span>
                  </text>
                );
              })
            )}
            {previewOverflow ? (
              <text fg={theme.faint} wrapMode="none" truncate>
                … {preview.hiddenBelow} more
              </text>
            ) : null}
          </box>
        ) : null}
        <box flexDirection="column" flexGrow={1}>
          {view.items.map((item, offset) => {
            const index = view.start + offset;
            const cursor = index === props.menu.index;
            const previousSection = offset > 0 ? view.items[offset - 1]?.section : undefined;
            return (
              <React.Fragment key={item.id}>
                {item.section && item.section !== previousSection ? (
                  <text
                    fg={theme.faint}
                    wrapMode="none"
                    truncate
                    attributes={textAttributes({ bold: true })}
                  >
                    {item.section}
                  </text>
                ) : null}
                <box
                  height={1}
                  flexShrink={0}
                  paddingX={1}
                  backgroundColor={cursor ? theme.border : undefined}
                  onMouseMove={() => {
                    if (index !== props.menu.index) props.onMove(index - props.menu.index);
                  }}
                  onMouseDown={(event) => {
                    event.stopPropagation();
                    if (event.button !== 0) return;
                    event.preventDefault();
                    if (index !== props.menu.index) props.onMove(index - props.menu.index);
                    props.onChoose();
                  }}
                >
                  <text wrapMode="none" truncate>
                    <span fg={cursor ? theme.accent : theme.faint}>{cursor ? '› ' : '  '}</span>
                    <span
                      attributes={textAttributes({ bold: cursor })}
                      fg={cursor ? theme.text : theme.muted}
                    >
                      {item.label.padEnd(labelWidth)}
                    </span>
                    {item.description ? (
                      <span fg={theme.faint}> {item.description}</span>
                    ) : null}
                  </text>
                </box>
              </React.Fragment>
            );
          })}
          {view.start > 0 ? (
            <text fg={theme.faint}>↑ {view.start} more</text>
          ) : null}
          {view.start + view.items.length < props.menu.items.length ? (
            <text fg={theme.faint}>
              ↓ {props.menu.items.length - view.start - view.items.length} more
            </text>
          ) : null}
        </box>
      </box>
    </box>
  );
}
