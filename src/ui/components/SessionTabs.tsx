import React from 'react';
import { GLYPHS, SPACING } from '../design.js';
import type { SessionTabState } from '../state.js';
import {
  SESSION_TAB_ARROWS_WIDTH,
  SESSION_TAB_NEW_WIDTH,
  SESSION_TAB_WIDTH,
  sessionTabWindow,
} from '../sessionTabs.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

/**
 * One row of every saved session plus the current one. The window follows the
 * active tab; the arrows page through the rest.
 */
export function SessionTabs(props: {
  tabs: readonly SessionTabState[];
  activeId?: string;
  width: number;
  disabled?: boolean;
  opacity?: number;
  onSelect: (id: string) => void;
  onNew: () => void;
}): React.ReactNode {
  const theme = useTheme();
  const [start, setStart] = React.useState(0);
  const available = Math.max(
    SESSION_TAB_WIDTH,
    props.width - SPACING.xs * 2 - SESSION_TAB_NEW_WIDTH - SESSION_TAB_ARROWS_WIDTH,
  );
  const maxVisible = Math.max(1, Math.floor(available / SESSION_TAB_WIDTH));
  const activeIndex = props.tabs.findIndex((tab) => tab.id === props.activeId);

  React.useEffect(() => {
    setStart((current) => {
      const maxStart = Math.max(0, props.tabs.length - maxVisible);
      const clamped = Math.max(0, Math.min(maxStart, current));
      if (activeIndex < 0) return clamped;
      if (activeIndex < clamped) return activeIndex;
      if (activeIndex >= clamped + maxVisible) {
        return Math.min(maxStart, activeIndex - maxVisible + 1);
      }
      return clamped;
    });
  }, [activeIndex, maxVisible, props.tabs.length]);

  const window = sessionTabWindow(props.tabs, start, available);
  const canNew = props.width >= SESSION_TAB_WIDTH + SESSION_TAB_NEW_WIDTH + SPACING.xs * 2;
  const page = (delta: number): void => {
    const maxStart = Math.max(0, props.tabs.length - maxVisible);
    setStart(Math.max(0, Math.min(maxStart, window.start + delta)));
  };

  return (
    <box
      flexDirection="row"
      width={props.width}
      height={2}
      flexShrink={0}
      paddingX={SPACING.xs}
      overflow="hidden"
      opacity={props.disabled ? Math.min(props.opacity ?? 1, 0.6) : props.opacity}
      border={['bottom']}
      borderColor={theme.border.base}
    >
      {window.hiddenLeft > 0 ? (
        <box
          width={1}
          height={1}
          flexShrink={0}
          onMouseDown={(event) => {
            event.stopPropagation();
            page(-maxVisible);
          }}
        >
          <text fg={theme.text.faint} wrapMode="none">
            {GLYPHS.chevronLeft}
          </text>
        </box>
      ) : null}
      {window.visible.map((tab) => {
        const active = tab.id === props.activeId;
        return (
          <box
            key={tab.id}
            width={SESSION_TAB_WIDTH}
            height={1}
            flexShrink={0}
            backgroundColor={active ? theme.background.raised.high : undefined}
            onMouseDown={(event) => {
              event.stopPropagation();
              if (!props.disabled && !active) props.onSelect(tab.id);
            }}
          >
            <text
              wrapMode="none"
              truncate
              attributes={textAttributes({ bold: active })}
              fg={active ? theme.text.base : theme.text.muted}
            >
              {tab.label}
            </text>
          </box>
        );
      })}
      {window.hiddenRight > 0 ? (
        <box
          width={1}
          height={1}
          flexShrink={0}
          onMouseDown={(event) => {
            event.stopPropagation();
            page(maxVisible);
          }}
        >
          <text fg={theme.text.faint} wrapMode="none">
            {GLYPHS.chevronRight}
          </text>
        </box>
      ) : null}
      {canNew ? (
        <box
          width={SESSION_TAB_NEW_WIDTH}
          height={1}
          flexShrink={0}
          onMouseDown={(event) => {
            event.stopPropagation();
            if (!props.disabled) props.onNew();
          }}
        >
          <text fg={theme.text.muted} wrapMode="none">
            {` ${GLYPHS.plus} `}
          </text>
        </box>
      ) : null}
    </box>
  );
}
