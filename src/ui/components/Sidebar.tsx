import React from 'react';
import type { HostView } from '../../core/types.js';
import { theme } from '../theme.js';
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
 */
export const Sidebar = React.memo(function Sidebar(props: {
  hosts: HostView[];
  targetHosts: string[];
  index: number;
  focused: boolean;
  width: number;
  height: number;
}): React.ReactNode {
  const rows: React.ReactNode[] = [];
  let lastGroup: string | undefined;
  props.hosts.forEach((view, index) => {
    const group = view.host.group ?? view.host.tags[0] ?? 'ungrouped';
    if (group !== lastGroup) {
      if (lastGroup !== undefined) rows.push(<text key={`gap-${group}-${index}`}> </text>);
      const groupWidth = Math.max(4, props.width - 3);
      rows.push(
        <text key={`g-${group}-${index}`} fg={theme.faint} attributes={textAttributes({ bold: true })}>
          {group.length > groupWidth ? `${group.slice(0, groupWidth - 1)}…` : group}
        </text>,
      );
      lastGroup = group;
    }
    const style = STATUS_STYLE[view.status];
    const selected = props.targetHosts.includes(view.host.name);
    const cursor = props.focused && index === props.index;
    const reconnect = view.status === 'reconnecting' && view.attempt > 0 ? ` ${view.attempt}` : '';
    const nameWidth = Math.max(4, props.width - 9 - reconnect.length);
    const name = view.host.name.length > nameWidth ? `${view.host.name.slice(0, nameWidth - 1)}…` : view.host.name;
    rows.push(
      <text key={view.host.name} wrapMode="none" truncate>
        <span fg={cursor ? theme.accent : theme.faint}>{cursor ? '›' : ' '}</span>
        {' '}
        <span fg={style.color}>{style.icon}</span>
        {' '}
        <span fg={selected ? theme.accent : theme.faint}>{selected ? '▌' : ' '}</span>
        {' '}
        <span
          attributes={textAttributes({ bold: selected || cursor })}
          fg={selected || cursor ? theme.text : theme.muted}
        >
          {name}
        </span>
        <span fg={theme.faint}>{reconnect}</span>
      </text>,
    );
  });

  // Keep the footer at four lines at every width so its rule lines up with the
  // top rule of the prompt bar instead of drifting up by a row. The key column
  // is padded so the descriptions line up.
  const footer: Array<[string, string]> = props.width < 30
    ? [['c/x/r', 'connect'], ['a/e/d', 'edit'], ['space', 'target'], ['tab', 'focus']]
    : [['c/x/r', 'connect'], ['a/e/d', 'add/edit/delete'], ['space', 'target'], ['tab', 'focus']];
  const maxRows = Math.max(1, props.height - 2 - footer.length);
  const overflow = rows.length > maxRows;
  const visible = rows.slice(0, overflow ? Math.max(1, maxRows - 1) : maxRows);
  const ruleWidth = Math.max(1, props.width - 3);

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
    >
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={textAttributes({ bold: true })} fg={theme.muted}>
          HOSTS
        </text>
        <text>
          <span fg={theme.text}>{props.targetHosts.length}</span>
          <span fg={theme.faint}>/{props.hosts.length}</span>
        </text>
      </box>
      {visible.length ? (
        visible
      ) : (
        <>
          <text fg={theme.muted}>No hosts yet.</text>
          <text fg={theme.faint}>Press a to add one.</text>
        </>
      )}
      {overflow ? <text fg={theme.faint}>… more hosts</text> : null}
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
