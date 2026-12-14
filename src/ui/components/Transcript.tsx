import React from 'react';
import type {
  BoxRenderable,
  MouseEvent as OpenTuiMouseEvent,
  ScrollBoxRenderable,
  SyntaxStyle,
} from '@opentui/core';
import { useRenderer } from '@opentui/react';
import type { TranscriptRow } from '../transcript/transcriptRows.js';
import { rowSpan, rowWindow, type RowWindow } from '../transcript/virtualRows.js';
import { RowContent, type RowStyles } from './transcript/RowContent.js';
import { ViewStateContext, type TranscriptViewState } from './transcript/viewState.js';

/** A mounted row that reports its laid-out height. */
const RowFrame = React.memo(function RowFrame(
  props: RowStyles & {
    row: TranscriptRow;
    nodes: Map<string, BoxRenderable>;
    onHeight: (key: string, height: number) => void;
    onTurnMenu?: (turnId: string, x: number, y: number) => void;
  },
): React.ReactNode {
  const { row, nodes, onHeight, onTurnMenu, ...styles } = props;
  const { key } = row;
  const ref = React.useRef<BoxRenderable>(null);
  React.useLayoutEffect(() => {
    if (ref.current) nodes.set(key, ref.current);
    return () => {
      nodes.delete(key);
    };
  }, [key, nodes]);
  return (
    <box
      ref={ref}
      flexDirection="column"
      flexShrink={0}
      paddingTop={row.gap}
      onSizeChange={() => {
        if (ref.current) onHeight(key, ref.current.height);
      }}
      onMouseDown={(event: OpenTuiMouseEvent) => {
        if (event.button !== 2 || row.kind !== 'prompt') return;
        const turnId = row.item.sessionTurnId;
        if (!turnId) return;
        event.stopPropagation();
        onTurnMenu?.(turnId, event.x, event.y);
      }}
    >
      <RowContent row={row} {...styles} />
    </box>
  );
});

/**
 * Native OpenTUI markdown/code/text rows inside one scroll viewport. Only rows
 * near the viewport are mounted; the rest are blank space of the same height, so
 * layout and paint cost do not grow with the session.
 */
export const Transcript = React.memo(function Transcript(props: {
  rows: readonly TranscriptRow[];
  scroll: React.RefObject<ScrollBoxRenderable | null>;
  viewportHeight: number;
  width: number;
  view: TranscriptViewState;
  syntaxStyle: SyntaxStyle;
  finalSyntaxStyle: SyntaxStyle;
  onToggleTurn?: (id: string) => void;
  onTurnMenu?: (turnId: string, x: number, y: number) => void;
}): React.ReactNode {
  const { rows, scroll, viewportHeight, view } = props;
  const { heights } = view;
  const renderer = useRenderer();
  const [nodes] = React.useState(() => new Map<string, BoxRenderable>());
  const mounted = React.useRef<RowWindow>({ start: 0, end: 0 });
  const listeners = React.useRef(new Set<() => void>());
  const pending = React.useRef(false);

  const isFollowing = (): boolean => {
    const box = scroll.current;
    return !box || Math.round(box.scrollTop) >= Math.round(box.scrollHeight) - viewportHeight;
  };
  const currentWindow = (): RowWindow => {
    const next = rowWindow(rows, heights, {
      top: isFollowing() ? undefined : scroll.current!.scrollTop,
      height: viewportHeight,
    });
    if (!renderer.hasSelection) return next;
    // Unmounting a selected row would drop its text from the copy.
    return {
      start: Math.min(next.start, mounted.current.start),
      end: Math.min(rows.length, Math.max(next.end, mounted.current.end)),
    };
  };

  // The window is external state: it depends on the native scroll position and
  // measured heights. Subscribing this way re-renders before the next frame.
  const subscribe = React.useCallback(
    (listener: () => void) => {
      const bar = scroll.current?.verticalScrollBar;
      const all = listeners.current;
      all.add(listener);
      bar?.on('change', listener);
      return () => {
        all.delete(listener);
        bar?.off('change', listener);
      };
    },
    [scroll],
  );
  const windowKey = React.useSyncExternalStore(subscribe, () => {
    const next = currentWindow();
    return `${next.start}:${next.end}`;
  });
  const [start, end] = windowKey.split(':').map(Number) as [number, number];

  const onHeight = React.useCallback(
    (key: string, height: number) => {
      if (!heights.set(key, height) || pending.current) return;
      // Heights arrive during native layout; one notification covers the frame.
      pending.current = true;
      queueMicrotask(() => {
        pending.current = false;
        for (const listener of listeners.current) listener();
      });
    },
    [heights],
  );

  React.useLayoutEffect(() => {
    const previous = mounted.current;
    mounted.current = { start, end };
    heights.prune(rows);
    const box = scroll.current;
    if (!box || isFollowing() || previous.start === start) return;
    // Rows entering above the viewport may differ from the space they replace.
    // Hold the first visible row still while the new layout settles.
    for (let index = Math.max(start, previous.start); index < Math.min(end, previous.end); index++) {
      const node = nodes.get(rows[index]!.key);
      if (!node || node.screenY + node.height <= box.screenY) continue;
      const release = box.anchor(node);
      box.afterLayout(release);
      return;
    }
  });

  const before = rowSpan(rows, heights, 0, start);
  const after = rowSpan(rows, heights, end, rows.length);
  return (
    <ViewStateContext.Provider value={view}>
      <box flexDirection="column" minHeight={0} paddingX={1} paddingBottom={1}>
        {before > 0 ? <box height={before} flexShrink={0} /> : null}
        {rows.slice(start, end).map((row) => (
          <RowFrame
            key={row.key}
            row={row}
            nodes={nodes}
            onHeight={onHeight}
            syntaxStyle={props.syntaxStyle}
            finalSyntaxStyle={props.finalSyntaxStyle}
            width={Math.max(1, props.width - 2)}
            onToggleTurn={props.onToggleTurn}
            onTurnMenu={props.onTurnMenu}
          />
        ))}
        {after > 0 ? <box height={after} flexShrink={0} /> : null}
      </box>
    </ViewStateContext.Provider>
  );
});
