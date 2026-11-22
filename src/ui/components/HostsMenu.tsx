import React from 'react';
import type { HostView } from '../../core/types.js';
import { GLYPHS, HINTS, OVERLAY, SPACING } from '../design.js';
import { hostStatusStyle } from '../hostStatus.js';
import { buildSidebarEntries, windowSidebar } from '../sidebarModel.js';
import type { CommandMenuState } from '../state.js';
import { textAttributes } from './style.js';
import { OverlayFrame } from './OverlayFrame.js';
import { SearchableList } from './SearchableList.js';
import { useTheme } from './ThemeProvider.js';

/** Grouped action/picker list used in the right pane of the /hosts workspace. */
export function HostsActionList(props: {
  menu: CommandMenuState;
  maxRows: number;
  onHover: (index: number) => void;
  onToggle: () => void;
  onChoose: () => void;
}): React.ReactNode {
  return (
    <SearchableList
      items={props.menu.items}
      index={props.menu.index}
      maxRows={props.maxRows}
      multiple={props.menu.multiple}
      selected={props.menu.selected}
      emptyMessage="No actions available"
      onHover={props.onHover}
      onChoose={() => props.onChoose()}
      onToggle={() => props.onToggle()}
    />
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
      borderColor={theme.border.default}
      paddingRight={SPACING.xs}
      marginRight={SPACING.xs}
      flexShrink={0}
    >
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={textAttributes({ bold: true })} fg={theme.text.secondary}>
          HOSTS
        </text>
        <text>
          <span fg={theme.text.primary}>{targeted}</span>
          <span fg={theme.text.muted}>/{props.hosts.length}</span>
        </text>
      </box>
      {entries.length === 0 ? (
        <text fg={theme.text.secondary}>No hosts yet.</text>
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
                fg={theme.text.muted}
              >
                {entry.label}
              </text>
            );
          }
          if (entry.kind === 'empty') {
            return (
              <text key={entry.key} fg={theme.text.muted} wrapMode="none" truncate>
                {'  '}(empty)
              </text>
            );
          }
          const style = hostStatusStyle(theme, entry.view.status);
          const isTargeted = props.targetHosts.includes(entry.view.host.name);
          const nameWidth = Math.max(4, props.width - 8);
          const name =
            entry.view.host.name.length > nameWidth
              ? `${entry.view.host.name.slice(0, nameWidth - 1)}${GLYPHS.ellipsis}`
              : entry.view.host.name;
          return (
            <text key={entry.key} wrapMode="none" truncate>
              <span fg={style.color}>{style.icon}</span>
              {' '}
              <span fg={theme.host.tag}>{isTargeted ? GLYPHS.target : ' '}</span>
              {' '}
              <span fg={isTargeted ? theme.text.primary : theme.text.secondary}>{name}</span>
            </text>
          );
        })
      )}
      {overflow ? (
        <text fg={theme.text.muted} wrapMode="none" truncate>
          {GLYPHS.ellipsis} {preview.hiddenBelow} more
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
  /** Embedded forms render their own footer hints. */
  showHints?: boolean;
  right: (size: { width: number; height: number }) => React.ReactNode;
}): React.ReactNode {
  const theme = useTheme();
  const width = Math.min(OVERLAY.workspaceWidth, Math.max(OVERLAY.minWidth, props.width));
  // Title, hint, optional key hints, and the two border rows.
  const chromeRows = (props.showHints === false ? 4 : 5);
  const bodyRows = Math.max(1, props.maxHeight - chromeRows);
  const wide = width >= 64;
  const previewWidth = Math.max(18, Math.min(30, Math.floor(width * 0.32)));
  const rightWidth = Math.max(12, width - 4 - previewWidth - (wide ? 1 : 0));
  const counter = props.menu
    ? `${props.menu.index + 1}/${props.menu.items.length}`
    : '';

  return (
    <OverlayFrame
      title="Hosts"
      subtitle={props.hint}
      headerRight={counter ? <text fg={theme.text.muted}> {counter}</text> : undefined}
      width={width}
      hints={props.showHints === false ? [] : [HINTS.select, HINTS.back]}
      onMouseDown={(event) => event.stopPropagation()}
    >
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
    </OverlayFrame>
  );
}
