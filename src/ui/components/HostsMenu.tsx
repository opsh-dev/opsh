import React from 'react';
import type { HostView } from '../../core/types.js';
import { hostStatusStyle } from '../hostStatus.js';
import { buildSidebarEntries, windowSidebar } from '../sidebarModel.js';
import { stableSuggestionWindow } from '../slash.js';
import type { CommandMenuState } from '../state.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

/** Grouped action/picker list used in the right pane of the /hosts workspace. */
export function HostsActionList(props: {
  menu: CommandMenuState;
  maxRows: number;
  onHover: (index: number) => void;
  onToggle: () => void;
  onChoose: () => void;
}): React.ReactNode {
  const theme = useTheme();
  const { menu } = props;
  const sectionCount = new Set(
    menu.items.flatMap((item) => (item.section ? [item.section] : [])),
  ).size;
  const maxItemRows = Math.max(1, props.maxRows - sectionCount);
  const overflow = menu.items.length > maxItemRows;
  const visibleItemRows = Math.max(1, maxItemRows - (overflow ? 2 : 0));
  const scrollStart = React.useRef(0);
  const view = stableSuggestionWindow(
    menu.items,
    menu.index,
    visibleItemRows,
    scrollStart.current,
  );
  scrollStart.current = view.start;
  const labelWidth = Math.min(
    24,
    Math.max(10, ...menu.items.map((item) => item.label.length)),
  );

  return (
    <box flexDirection="column" flexGrow={1}>
      {view.items.map((item, offset) => {
        const index = view.start + offset;
        const cursor = index === menu.index;
        const checked = menu.multiple ? menu.selected.includes(item.id) : false;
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
                props.onHover(index);
              }}
              onMouseDown={(event) => {
                event.stopPropagation();
                if (event.button !== 0) return;
                event.preventDefault();
                props.onHover(index);
                if (menu.multiple) props.onToggle();
                else props.onChoose();
              }}
            >
              <text wrapMode="none" truncate>
                <span fg={cursor ? theme.accent : theme.faint}>{cursor ? '› ' : '  '}</span>
                {menu.multiple ? (
                  <span fg={checked ? theme.success : theme.faint}>
                    {checked ? '[x] ' : '[ ] '}
                  </span>
                ) : null}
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
      {view.start + view.items.length < menu.items.length ? (
        <text fg={theme.faint}>
          ↓ {menu.items.length - view.start - view.items.length} more
        </text>
      ) : null}
    </box>
  );
}

/** Left-hand host/group status preview, matching the main sidebar. */
function HostsPreview(props: {
  hosts: HostView[];
  groups: string[];
  targetHosts: string[];
  width: number;
  height: number;
}): React.ReactNode {
  const theme = useTheme();
  const entries = buildSidebarEntries(props.hosts, props.groups, false);
  let capacity = Math.max(1, props.height - 1);
  const overflow = entries.length > capacity;
  if (overflow) capacity = Math.max(1, capacity - 1);
  const preview = windowSidebar(entries, -1, capacity, 0);
  const targeted = props.hosts.filter((view) =>
    props.targetHosts.includes(view.host.name),
  ).length;

  return (
    <box
      width={props.width}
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
          const nameWidth = Math.max(4, props.width - 8);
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
      {overflow ? (
        <text fg={theme.faint} wrapMode="none" truncate>
          … {preview.hiddenBelow} more
        </text>
      ) : null}
    </box>
  );
}

/**
 * Persistent /hosts workspace. The host/group preview stays mounted while the
 * right pane changes between the action menu, pickers, forms, and confirmations.
 */
export function HostsWorkspace(props: {
  hosts: HostView[];
  groups: string[];
  targetHosts: string[];
  width: number;
  maxHeight: number;
  menu?: CommandMenuState;
  hint: string;
  right: (size: { width: number; height: number }) => React.ReactNode;
}): React.ReactNode {
  const theme = useTheme();
  const width = Math.min(96, Math.max(12, props.width));
  // Title, hint, and the two border rows.
  const chromeRows = 4;
  const bodyRows = Math.max(1, props.maxHeight - chromeRows);
  const wide = width >= 64;
  const previewWidth = Math.max(18, Math.min(30, Math.floor(width * 0.32)));
  const rightWidth = Math.max(12, width - 4 - previewWidth - (wide ? 1 : 0));
  const counter = props.menu
    ? `${props.menu.index + 1}/${props.menu.items.length}`
    : '';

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
          {props.hint}
        </text>
        {counter ? <text fg={theme.faint}> {counter}</text> : null}
      </box>
      <box flexDirection="row">
        {wide ? (
          <HostsPreview
            hosts={props.hosts}
            groups={props.groups}
            targetHosts={props.targetHosts}
            width={previewWidth}
            height={bodyRows}
          />
        ) : null}
        <box flexDirection="column" flexGrow={1}>
          {props.right({ width: rightWidth, height: bodyRows })}
        </box>
      </box>
    </box>
  );
}
