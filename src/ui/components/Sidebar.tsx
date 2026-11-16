import React from 'react';
import { Box, Text } from 'ink';
import type { HostView } from '../../core/types.js';
import { theme } from '../theme.js';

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
}): React.ReactElement {
  const rows: React.ReactNode[] = [];
  let lastGroup: string | undefined;
  props.hosts.forEach((view, index) => {
    const group = view.host.group ?? view.host.tags[0] ?? 'ungrouped';
    if (group !== lastGroup) {
      if (lastGroup !== undefined) rows.push(<Text key={`gap-${group}-${index}`}> </Text>);
      const groupWidth = Math.max(4, props.width - 3);
      rows.push(
        <Text key={`g-${group}-${index}`} color={theme.faint} bold>
          {group.length > groupWidth ? `${group.slice(0, groupWidth - 1)}…` : group}
        </Text>,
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
      <Text key={view.host.name}>
        <Text color={cursor ? theme.accent : theme.faint}>{cursor ? '›' : ' '}</Text>
        {' '}
        <Text color={style.color}>{style.icon}</Text>
        {' '}
        <Text color={selected ? theme.accent : theme.faint}>{selected ? '▌' : ' '}</Text>
        {' '}
        <Text bold={selected || cursor} color={selected || cursor ? theme.text : theme.muted}>
          {name}
        </Text>
        <Text color={theme.faint}>{reconnect}</Text>
      </Text>,
    );
  });

  const footer = props.width < 30
    ? ['c/x/r connect', 'a/e/d edit', 'space target', 'tab focus']
    : ['space target · tab focus', 'c/x/r connect', 'a/e/d add/edit/delete'];
  const maxRows = Math.max(1, props.height - 2 - footer.length);
  const overflow = rows.length > maxRows;
  const visible = rows.slice(0, overflow ? Math.max(1, maxRows - 1) : maxRows);
  const ruleWidth = Math.max(1, props.width - 3);

  return (
    <Box
      flexDirection="column"
      width={props.width}
      height={props.height}
      flexShrink={0}
      borderStyle="single"
      borderTop={false}
      borderBottom={false}
      borderLeft={false}
      borderColor={props.focused ? theme.accent : theme.border}
      paddingX={1}
      overflow="hidden"
    >
      <Box justifyContent="space-between">
        <Text bold color={theme.muted}>
          HOSTS
        </Text>
        <Text>
          <Text color={theme.text}>{props.targetHosts.length}</Text>
          <Text color={theme.faint}>/{props.hosts.length}</Text>
        </Text>
      </Box>
      {visible.length ? (
        visible
      ) : (
        <>
          <Text color={theme.muted}>No hosts yet.</Text>
          <Text color={theme.faint}>Press a to add one.</Text>
        </>
      )}
      {overflow ? <Text color={theme.faint}>… more hosts</Text> : null}
      <Box flexGrow={1} />
      <Text color={theme.border}>{'─'.repeat(ruleWidth)}</Text>
      {footer.map((line) => (
        <Text key={line} color={theme.faint}>
          {line}
        </Text>
      ))}
    </Box>
  );
});
