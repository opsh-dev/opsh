import React from 'react';
import { GLYPHS, HINTS, KEY_LABELS } from '../design.js';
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
  hint: string;
}

export interface SidebarMenuState {
  title: string;
  x: number;
  y: number;
}

/** Per-host menu: only actions that act on the right-clicked host. */
export function hostMenuItems(targeted: boolean): SidebarMenuItem[] {
  return [
    { id: 'connect', label: 'Connect', hint: 'c' },
    { id: 'disconnect', label: 'Disconnect', hint: 'x' },
    { id: 'reconnect', label: 'Reconnect', hint: 'r' },
    { id: 'edit', label: 'Edit host', hint: 'e' },
    { id: 'delete', label: 'Delete host', hint: 'd' },
    { id: 'target', label: targeted ? 'Untarget host' : 'Target host', hint: KEY_LABELS.space },
  ];
}

/** Group menu for a heading or an empty group row. */
export function groupMenuItems(): SidebarMenuItem[] {
  return [
    { id: 'add', label: 'Add host here', hint: 'a' },
    { id: 'rename-group', label: 'Rename group', hint: '' },
    { id: 'move-group-up', label: 'Move group up', hint: GLYPHS.moreUp },
    { id: 'move-group-down', label: 'Move group down', hint: GLYPHS.moreDown },
    { id: 'delete-group', label: 'Delete group', hint: 'd' },
  ];
}

/** Collection menu for a right-click on empty sidebar space. */
export function collectionMenuItems(): SidebarMenuItem[] {
  return [
    { id: 'new-group', label: 'New group', hint: 'n' },
    { id: 'add', label: 'Add host', hint: 'a' },
  ];
}

const MENU_WIDTH = 31;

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
  const width = Math.min(MENU_WIDTH, Math.max(12, props.appWidth));
  const maxRows = Math.max(1, props.rows - 8);
  const height = Math.min(maxRows, props.items.length) + 5;
  const left = Math.max(0, Math.min(props.menu.x, props.appWidth - width));
  const top = Math.max(0, Math.min(props.menu.y, props.rows - height));
  return (
    <box position="absolute" left={left} top={top} width={width} zIndex={20} flexDirection="column">
      <OverlayFrame
        title={props.menu.title}
        width={width}
        hints={[HINTS.move, HINTS.select, HINTS.close]}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <SearchableList
          items={props.items.map((item) => ({
            id: item.id,
            label: item.label,
            description: item.hint,
          }))}
          index={props.index}
          maxRows={maxRows}
          emptyMessage="No actions"
          onHover={props.onHover}
          onChoose={props.onSelect}
        />
      </OverlayFrame>
    </box>
  );
}
