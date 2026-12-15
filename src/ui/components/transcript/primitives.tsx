import React from 'react';
import type { MouseEvent as OpenTuiMouseEvent, SyntaxStyle } from '@opentui/core';
import { SPACING } from '../../design.js';
import { isClickRelease } from '../../input/mouse.js';
import type { ToolGroup } from '../../transcript/blocks.js';
import { groupTone } from '../../transcript/toolGroup.js';
import type { useTheme } from '../ThemeProvider.js';

/**
 * Toggle on a left click, but leave drag selections alone so transcript text
 * can be highlighted without activating the row.
 */
export function useClickToggle(toggle: () => void): {
  onMouseDown: (event: OpenTuiMouseEvent) => void;
  onMouseDrag: () => void;
  onMouseUp: (event: OpenTuiMouseEvent) => void;
} {
  const press = React.useRef<{ x: number; y: number; dragged: boolean } | null>(null);
  return {
    onMouseDown: (event) => {
      if (event.button !== 0) return;
      press.current = { x: event.x, y: event.y, dragged: false };
    },
    onMouseDrag: () => {
      if (press.current) press.current.dragged = true;
    },
    onMouseUp: (event) => {
      if (event.button !== 0) return;
      const start = press.current;
      press.current = null;
      if (!start || !isClickRelease(start, event, start.dragged)) return;
      toggle();
    },
  };
}

export function railColor(theme: ReturnType<typeof useTheme>, group: ToolGroup): string {
  const tone = groupTone(group.outputs, group.tool.ok);
  if (tone === 'error') return theme.text.feedback.error.base;
  if (tone === 'warning') return theme.text.feedback.warning.base;
  if (tone === 'success') return theme.text.feedback.success.base;
  return theme.text.faint;
}

/** Subtle alternating surface so adjacent host outputs are easy to scan. */
export function hostSurface(theme: ReturnType<typeof useTheme>, host: string): string {
  let hash = 0;
  for (const char of host) hash = (hash + char.codePointAt(0)!) % 2;
  return hash === 0 ? theme.background.raised.base : theme.background.raised.high;
}

export function Rail(props: {
  color: string;
  children: React.ReactNode;
  pad?: number;
  background?: string;
  onMouseOver?: () => void;
  onMouseOut?: () => void;
}): React.ReactNode {
  return (
    <box
      border={['left']}
      borderColor={props.color}
      backgroundColor={props.background}
      paddingLeft={props.pad ?? SPACING.xs}
      flexDirection="column"
      onMouseOver={props.onMouseOver}
      onMouseOut={props.onMouseOut}
    >
      {props.children}
    </box>
  );
}

export function Markdown(props: {
  content: string;
  syntaxStyle: SyntaxStyle;
  streaming?: boolean;
}): React.ReactNode {
  return (
    <markdown
      content={props.content}
      syntaxStyle={props.syntaxStyle}
      streaming={props.streaming}
      conceal
    />
  );
}

export function useActiveTicker(active: boolean): void {
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setTick((tick) => tick + 1), 120);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [active]);
}
