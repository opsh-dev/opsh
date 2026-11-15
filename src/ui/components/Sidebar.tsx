import React from 'react';
import { Box, Text } from 'ink';
import type { HostView } from '../../core/types.js';

const STATUS_STYLE: Record<HostView['status'], { icon: string; color: string }> = {
  connected: { icon: '●', color: 'green' },
  connecting: { icon: '◐', color: 'yellow' },
  reconnecting: { icon: '◌', color: 'yellow' },
  'auth-failed': { icon: '✗', color: 'red' },
  error: { icon: '✗', color: 'red' },
  disconnected: { icon: '○', color: 'gray' },
};

export const Sidebar = React.memo(function Sidebar(props: {
  hosts: HostView[];
  targetHosts: string[];
  index: number;
  focused: boolean;
  width: number;
  height: number;
}): React.ReactElement {
  const rows: React.ReactNode[] = [];
  let lastGroup: string | undefined;
  props.hosts.forEach((view, index) => {
    const group = view.host.group ?? view.host.tags[0] ?? 'ungrouped';
    if (group !== lastGroup) {
      const groupWidth = Math.max(4, props.width - 4);
      rows.push(
        <Text key={`g-${group}-${index}`} dimColor bold>
          {group.length > groupWidth ? `${group.slice(0, groupWidth - 1)}…` : group}
        </Text>,
      );
      lastGroup = group;
    }
    const style = STATUS_STYLE[view.status];
    const selected = props.targetHosts.includes(view.host.name);
    const cursor = props.focused && index === props.index ? '›' : ' ';
    const reconnect = view.status === 'reconnecting' && view.attempt > 0 ? ` ${view.attempt}` : '';
    const nameWidth = Math.max(4, props.width - 9 - reconnect.length);
    const name = view.host.name.length > nameWidth ? `${view.host.name.slice(0, nameWidth - 1)}…` : view.host.name;
    rows.push(
      <Text key={view.host.name} color={props.focused && index === props.index ? 'cyan' : undefined}>
        {cursor}
        <Text color={selected ? 'cyan' : undefined}>{selected ? '▪' : ' '}</Text>{' '}
        <Text color={style.color}>{style.icon}</Text> {name}
        <Text dimColor>{reconnect}</Text>
      </Text>,
    );
  });

  const footer = props.width < 30
    ? ['c/x/r connect', 'a/e/d edit', 'Space target', 'Tab focus']
    : ['c/x/r connect/close/retry', 'a/e/d add/edit/delete', 'Space target · Tab focus'];
  const maxRows = Math.max(1, props.height - 3 - footer.length);
  const overflow = rows.length > maxRows;
  const visible = rows.slice(0, overflow ? Math.max(1, maxRows - 1) : maxRows);

  return (
    <Box
      flexDirection="column"
      width={props.width}
      height={props.height}
      flexShrink={0}
      borderStyle="round"
      borderColor={props.focused ? 'cyan' : 'gray'}
      paddingX={1}
      overflow="hidden"
    >
      <Text bold dimColor>
        HOSTS {props.targetHosts.length}/{props.hosts.length}
      </Text>
      {visible.length ? visible : <Text dimColor>No hosts. Press a to add.</Text>}
      {overflow ? <Text dimColor>… more hosts</Text> : null}
      <Box flexGrow={1} />
      {footer.map((line) => (
        <Text key={line} dimColor>
          {line}
        </Text>
      ))}
    </Box>
  );
});
