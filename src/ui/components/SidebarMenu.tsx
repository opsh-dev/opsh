import React from 'react';
import { theme } from '../theme.js';
import { textAttributes } from './style.js';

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
  | 'move-group-down'
  | 'import-hosts';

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
    { id: 'target', label: targeted ? 'Untarget host' : 'Target host', hint: 'space' },
  ];
}

/** Group menu for a heading or an empty group row. */
export function groupMenuItems(): SidebarMenuItem[] {
  return [
    { id: 'add', label: 'Add host here', hint: 'a' },
    { id: 'rename-group', label: 'Rename group', hint: '' },
    { id: 'move-group-up', label: 'Move group up', hint: '↑' },
    { id: 'move-group-down', label: 'Move group down', hint: '↓' },
    { id: 'delete-group', label: 'Delete group', hint: 'd' },
  ];
}

/** Collection menu for a right-click on empty sidebar space. */
export function collectionMenuItems(): SidebarMenuItem[] {
  return [
    { id: 'new-group', label: 'New group', hint: '' },
    { id: 'add', label: 'Add host', hint: 'a' },
    { id: 'import-hosts', label: 'Import SSH config', hint: 'i' },
  ];
}

const MENU_WIDTH = 31;
const LABEL_WIDTH = 17;

/** Sidebar context menu anchored at the right-click position. */
export function SidebarMenu(props: {
  menu: SidebarMenuState;
  items: SidebarMenuItem[];
  appWidth: number;
  rows: number;
  onSelect: (index: number) => void;
}): React.ReactNode {
  const [selected, setSelected] = React.useState(0);
  const width = Math.min(MENU_WIDTH, Math.max(12, props.appWidth));
  const selectHeight = Math.max(1, Math.min(props.items.length, props.rows - 6));
  const height = selectHeight + 4;
  const left = Math.max(0, Math.min(props.menu.x, props.appWidth - width));
  const top = Math.max(0, Math.min(props.menu.y, props.rows - height));
  const optionAt = (y: number): number => y - top - 2;
  return (
    <box
      position="absolute"
      left={left}
      top={top}
      width={width}
      zIndex={20}
      flexDirection="column"
      borderStyle="single"
      borderColor={theme.border}
      backgroundColor={theme.panel}
      paddingX={1}
      onMouseMove={(event) => {
        const index = optionAt(event.y);
        if (index >= 0 && index < props.items.length) setSelected(index);
      }}
      onMouseDown={(event) => {
        event.stopPropagation();
        if (event.button !== 0) return;
        const index = optionAt(event.y);
        if (index >= 0 && index < props.items.length) {
          event.preventDefault();
          props.onSelect(index);
        }
      }}
    >
      <text
        attributes={textAttributes({ bold: true })}
        fg={theme.text}
        wrapMode="none"
        truncate
      >
        {props.menu.title}
      </text>
      <select
        options={props.items.map((item) => ({
          name: `${item.label.padEnd(LABEL_WIDTH)}${item.hint}`,
          description: '',
        }))}
        selectedIndex={selected}
        focused
        height={selectHeight}
        showDescription={false}
        showScrollIndicator={props.items.length > selectHeight}
        backgroundColor="transparent"
        textColor={theme.text}
        focusedTextColor={theme.text}
        selectedBackgroundColor={theme.accent}
        selectedTextColor={theme.background}
        onChange={setSelected}
        onSelect={props.onSelect}
      />
      <text fg={theme.faint} wrapMode="none" truncate>
        ↑/↓ · Enter · esc
      </text>
    </box>
  );
}
