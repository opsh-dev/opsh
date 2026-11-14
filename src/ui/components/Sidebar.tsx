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

export function Sidebar(props: {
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
      rows.push(
        <Text key={`g-${group}-${index}`} dimColor>
          {group.length > props.width - 2 ? `${group.slice(0, props.width - 4)}…` : group}
        </Text>,
      );
      lastGroup = group;
    }
    const style = STATUS_STYLE[view.status];
    const selected = props.targetHosts.includes(view.host.name);
    const cursor = props.focused && index === props.index ? '›' : ' ';
    const nameWidth = Math.max(6, props.width - 8);
    const name = view.host.name.length > nameWidth ? `${view.host.name.slice(0, nameWidth - 1)}…` : view.host.name;
    const reconnect = view.status === 'reconnecting' && view.attempt > 0 ? ` ${view.attempt}` : '';
    rows.push(
      <Text key={view.host.name} color={props.focused && index === props.index ? 'cyan' : undefined}>
        {cursor}
        {selected ? '▪' : ' '} <Text color={style.color}>{style.icon}</Text> {name}
        <Text dimColor>{reconnect}</Text>
      </Text>,
    );
  });
  const maxRows = Math.max(2, props.height - 5);
  const visible = rows.slice(0, maxRows);
  return (
    <Box flexDirection="column" width={props.width} borderStyle="single" borderColor={props.focused ? 'cyan' : 'gray'} paddingX={1}>
      <Text bold dimColor>
        HOSTS {props.targetHosts.length}/{props.hosts.length}
      </Text>
      {visible.length ? visible : <Text dimColor>No hosts. Press a to add.</Text>}
      <Box flexGrow={1} />
      <Text dimColor>Tab focus · Space select</Text>
      <Text dimColor>c/x/r · a/e/d · Ctrl+P</Text>
    </Box>
  );
}
