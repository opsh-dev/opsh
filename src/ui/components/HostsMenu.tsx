import React from 'react';
import type { HostView } from '../../core/types.js';
import {
  GLYPHS,
  HINTS,
  OVERLAY,
  SPACING,
  fitHints,
  overlayBodyRows,
} from '../design.js';
import { menuEmptyMessage } from '../commandMenu.js';
import { hostStatusStyle } from '../hostStatus.js';
import { buildSidebarEntries, windowSidebar } from '../sidebarModel.js';
import type { CommandMenuState } from '../state.js';
import { runningColor } from '../theme.js';
import { textAttributes } from './style.js';
import { HostStatusGlyph } from './Badge.js';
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
      emptyMessage={menuEmptyMessage(props.menu)}
      onHover={props.onHover}
      onChoose={() => props.onChoose()}
      onToggle={() => props.onToggle()}
      renderMeta={(item) => <HostStatusGlyph status={item.status} />}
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
  const allTargeted =
    props.hosts.length > 0 && props.targetHosts.length === props.hosts.length;

  return (
    <box
      width={props.width}
      flexDirection="column"
      border={['right']}
      borderColor={theme.border.base}
      paddingRight={SPACING.xs}
      marginRight={SPACING.xs}
      flexShrink={0}
    >
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={textAttributes({ bold: true })} fg={theme.text.muted}>
          HOSTS
        </text>
        <text>
          <span fg={theme.text.base}>{targeted}</span>
          <span fg={theme.text.faint}>/{props.hosts.length}</span>
          {props.width >= 24 && props.hosts.length > 0 ? (
            <span fg={theme.text.faint}> targeted</span>
          ) : null}
        </text>
      </box>
      {entries.length === 0 ? (
        <text fg={theme.text.muted} wrapMode="none" truncate>
          No hosts yet.
        </text>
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
                fg={theme.text.faint}
              >
                {entry.label}
              </text>
            );
          }
          if (entry.kind === 'empty') {
            return (
              <text key={entry.key} fg={theme.text.faint} wrapMode="none" truncate>
                {'  '}(empty)
              </text>
            );
          }
          const style = hostStatusStyle(theme, entry.view.status);
          const isTargeted = props.targetHosts.includes(entry.view.host.name);
          const reconnect =
            entry.view.status === 'reconnecting' && entry.view.attempt > 0
              ? ` ${GLYPHS.reconnect}${entry.view.attempt}`
              : '';
          const nameWidth = Math.max(4, props.width - 8 - reconnect.length);
          const name =
            entry.view.host.name.length > nameWidth
              ? `${entry.view.host.name.slice(0, nameWidth - 1)}${GLYPHS.ellipsis}`
              : entry.view.host.name;
          return (
            <text key={entry.key} wrapMode="none" truncate>
              <span fg={style.color}>{style.icon}</span>
              {' '}
              <span fg={theme.hue.accent[200]}>{isTargeted ? GLYPHS.target : ' '}</span>
              {' '}
              <span
                fg={
                  isTargeted && !allTargeted
                    ? theme.text.base
                    : theme.text.muted
                }
              >
                {name}
              </span>
              <span fg={runningColor(theme)}>{reconnect}</span>
            </text>
          );
        })
      )}
      {overflow ? (
        <text fg={theme.text.faint} wrapMode="none" truncate>
          {GLYPHS.moreDown} {preview.hiddenBelow} more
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
  /** Step name shown in the workspace header; defaults to the section title. */
  title?: string;
  hint: string;
  /** Embedded forms render their own footer hints. */
  showHints?: boolean;
  right: (size: { width: number; height: number }) => React.ReactNode;
}): React.ReactNode {
  const theme = useTheme();
  const width = Math.min(OVERLAY.workspaceWidth, Math.max(OVERLAY.minWidth, props.width));
  const showHints = props.showHints !== false;
  const bodyRows = overlayBodyRows(props.maxHeight, {
    subtitle: true,
    hints: showHints,
  });
  const nested = props.menu ? props.menu.kind !== 'hosts' : false;
  const hints = showHints
    ? fitHints(
        [
          HINTS.move,
          ...(props.menu?.multiple ? [HINTS.toggle, HINTS.apply] : [HINTS.select]),
          nested ? HINTS.back : HINTS.close,
        ],
        width - 4,
      )
    : [];
  const wide = width >= 64;
  const previewWidth = Math.max(18, Math.min(30, Math.floor(width * 0.32)));
  const rightWidth = Math.max(12, width - 4 - previewWidth - (wide ? 1 : 0));
  const counter =
    props.menu && props.menu.items.length > 1
      ? `${props.menu.index + 1}/${props.menu.items.length}`
      : '';

  return (
    <OverlayFrame
      title={props.title ?? 'Hosts'}
      subtitle={props.hint}
      headerRight={counter ? <text fg={theme.text.faint}>{counter}</text> : undefined}
      width={width}
      hints={hints}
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
        <box
          flexDirection="column"
          flexGrow={1}
          alignItems={showHints ? undefined : 'center'}
        >
          {props.right({ width: rightWidth, height: bodyRows })}
        </box>
      </box>
    </OverlayFrame>
  );
}
