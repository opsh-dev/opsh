import React from 'react';
import {
  HINTS,
  OVERLAY_ROWS,
  contextMenuWidth,
  fitHints,
  overlayBodyRows,
  overlayContentWidth,
} from '../design.js';
import { OverlayFrame } from './OverlayFrame.js';
import { SearchableList } from './SearchableList.js';

type SidebarMenuAction =
  | 'connect'
  | 'disconnect'
  | 'reconnect'
  | 'add'
  | 'edit'
  | 'delete'
  | 'target'
  | 'new-group'
  | 'pick-group'
  | 'move-host'
  | 'rename-group'
  | 'delete-group'
  | 'move-group-up'
  | 'move-group-down';

export interface SidebarMenuItem {
  id: SidebarMenuAction;
  label: string;
  /** Optional context such as the current group in a move picker. */
  description?: string;
}

export interface SidebarMenuState {
  title: string;
  x: number;
  y: number;
}

/** Per-host menu: only actions that act on the right-clicked host. */
export function hostMenuItems(targeted: boolean): SidebarMenuItem[] {
  return [
    { id: 'connect', label: 'Connect' },
    { id: 'disconnect', label: 'Disconnect' },
    { id: 'reconnect', label: 'Reconnect' },
    { id: 'edit', label: 'Edit host' },
    { id: 'delete', label: 'Delete host' },
    { id: 'target', label: targeted ? 'Untarget host' : 'Target host' },
  ];
}

/** Group menu for a heading or an empty group row. */
export function groupMenuItems(): SidebarMenuItem[] {
  return [
    { id: 'add', label: 'Add host here' },
    { id: 'rename-group', label: 'Rename group' },
    { id: 'move-group-up', label: 'Move group up' },
    { id: 'move-group-down', label: 'Move group down' },
    { id: 'delete-group', label: 'Delete group' },
  ];
}

/** Collection menu for a right-click on empty sidebar space. */
export function collectionMenuItems(): SidebarMenuItem[] {
  return [
    { id: 'new-group', label: 'New group' },
    { id: 'add', label: 'Add host' },
  ];
}

/** Sidebar context menu anchored at the right-click position. */
export function SidebarMenu(props: {
  menu: SidebarMenuState;
  items: SidebarMenuItem[];
  index: number;
  appWidth: number;
  rows: number;
  onHover: (index: number) => void;
  onSelect: (index: number) => void;
}): React.ReactNode {
  const width = contextMenuWidth(props.appWidth);
  const maxRows = overlayBodyRows(Math.max(6, props.rows - 2), { hints: true });
  const height =
    Math.min(maxRows, props.items.length) +
    OVERLAY_ROWS.border +
    OVERLAY_ROWS.title +
    OVERLAY_ROWS.hints;
  const left = Math.max(0, Math.min(props.menu.x, props.appWidth - width));
  const top = Math.max(0, Math.min(props.menu.y, props.rows - height));
  const hints = fitHints([HINTS.move, HINTS.select, HINTS.close], overlayContentWidth(width));
  return (
    <box position="absolute" left={left} top={top} width={width} zIndex={20} flexDirection="column">
      <OverlayFrame
        title={props.menu.title}
        counter={{ index: props.index, total: props.items.length }}
        width={width}
        hints={hints}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <SearchableList
          items={props.items.map((item) => ({
            id: item.id,
            label: item.label,
            ...(item.description ? { description: item.description } : {}),
          }))}
          index={props.index}
          maxRows={maxRows}
          emptyMessage="No actions available"
          onHover={props.onHover}
          onChoose={props.onSelect}
        />
      </OverlayFrame>
    </box>
  );
}
