import React from 'react';
import type { HostView } from '../../core/types.js';
import {
  GLYPHS,
  OVERLAY,
  SPACING,
  fitHints,
  moreLabel,
  overlayBodyRows,
  overlayContentWidth,
  type KeyHint,
} from '../design.js';
import { hostStatusStyle } from '../hosts/hostStatus.js';
import { buildSidebarEntries, windowSidebar } from '../hosts/sidebarModel.js';
import { runningColor, type OverlayTone } from '../theme.js';
import { textAttributes } from './style.js';
import { OverlayFrame } from './OverlayFrame.js';
import { useTheme } from './ThemeProvider.js';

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
  let capacity = Math.max(1, props.height);
  const overflow = entries.length > capacity;
  if (overflow) capacity = Math.max(1, capacity - 1);
  const preview = windowSidebar(entries, -1, capacity, 0);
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
          {moreLabel('down', preview.hiddenBelow)}
        </text>
      ) : null}
    </box>
  );
}

/**
 * Persistent /hosts workspace. The host/group preview stays mounted while the
 * right pane changes between the action menu, pickers, forms, and
 * confirmations. Everything shares this one frame.
 */
export function HostsWorkspace(props: {
  hosts: HostView[];
  groups: string[];
  targetHosts: string[];
  width: number;
  maxHeight: number;
  title: React.ReactNode;
  hints: readonly KeyHint[];
  tone?: OverlayTone;
  right: (size: { width: number; height: number }) => React.ReactNode;
}): React.ReactNode {
  const width = Math.min(OVERLAY.workspaceWidth, Math.max(OVERLAY.minWidth, props.width));
  const hints = fitHints(props.hints, overlayContentWidth(width));
  const bodyRows = overlayBodyRows(props.maxHeight, { hints: hints.length > 0 });
  const wide = width >= 64;
  const previewWidth = Math.max(18, Math.min(30, Math.floor(width * 0.32)));
  const rightWidth = Math.max(
    12,
    overlayContentWidth(width) - (wide ? previewWidth + SPACING.xs : 0),
  );

  return (
    <OverlayFrame
      title={props.title}
      width={width}
      tone={props.tone}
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
        <box flexDirection="column" flexGrow={1}>
          {props.right({ width: rightWidth, height: bodyRows })}
        </box>
      </box>
    </OverlayFrame>
  );
}
