import React from 'react';
import { theme } from '../theme.js';
import { textAttributes } from './style.js';

type HostMenuAction =
  | 'connect'
  | 'disconnect'
  | 'reconnect'
  | 'add'
  | 'edit'
  | 'delete'
  | 'target';

interface HostMenuActionOption {
  id: HostMenuAction;
  label: string;
  hint: string;
}

export interface HostMenuState {
  host: string;
  x: number;
  y: number;
}

/** Actions mirror the sidebar keys: c/x/r, a/e/d, space. */
export function hostMenuActions(targeted: boolean): HostMenuActionOption[] {
  return [
    { id: 'connect', label: 'Connect', hint: 'c' },
    { id: 'disconnect', label: 'Disconnect', hint: 'x' },
    { id: 'reconnect', label: 'Reconnect', hint: 'r' },
    { id: 'add', label: 'Add host', hint: 'a' },
    { id: 'edit', label: 'Edit host', hint: 'e' },
    { id: 'delete', label: 'Delete host', hint: 'd' },
    { id: 'target', label: targeted ? 'Untarget host' : 'Target host', hint: 'space' },
  ];
}

const MENU_WIDTH = 30;

/** Host context menu anchored at the right-click position. */
export function HostMenu(props: {
  menu: HostMenuState;
  actions: HostMenuActionOption[];
  appWidth: number;
  rows: number;
  onSelect: (index: number) => void;
}): React.ReactNode {
  const [selected, setSelected] = React.useState(0);
  const width = Math.min(MENU_WIDTH, Math.max(12, props.appWidth));
  const height = props.actions.length + 4;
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
        if (index >= 0 && index < props.actions.length) setSelected(index);
      }}
      onMouseDown={(event) => {
        event.stopPropagation();
        if (event.button !== 0) return;
        const index = optionAt(event.y);
        if (index >= 0 && index < props.actions.length) {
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
        {props.menu.host}
      </text>
      <select
        options={props.actions.map((action) => ({
          name: `${action.label.padEnd(16)}${action.hint}`,
          description: '',
        }))}
        selectedIndex={selected}
        focused
        height={props.actions.length}
        showDescription={false}
        showScrollIndicator={false}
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
