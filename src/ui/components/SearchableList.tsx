import React from 'react';
import { GLYPHS, SPACING } from '../design.js';
import {
  listMetrics,
  matchRanges,
  selectionWindowStart,
  wheelScrollStart,
  type ListModelItem,
} from '../listModel.js';
import { wheelRows } from '../mouse.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

export interface SearchListItem extends ListModelItem {
  /** Current value for a single-select list. */
  selected?: boolean;
  disabled?: boolean;
}

export interface SearchableListState {
  cursor: boolean;
  checked: boolean;
}

/** Split a label into normal and matched spans for search highlighting. */
function labelSpans(
  label: string,
  query: string,
  normal: string,
  match: string,
): React.ReactNode[] {
  const ranges = matchRanges(label, query);
  if (ranges.length === 0) return [<span key="all" fg={normal}>{label}</span>];
  const spans: React.ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((range, index) => {
    if (range.start > cursor) {
      spans.push(
        <span key={`text-${index}`} fg={normal}>
          {label.slice(cursor, range.start)}
        </span>,
      );
    }
    spans.push(
      <span key={`match-${index}`} fg={match} attributes={textAttributes({ bold: true })}>
        {label.slice(range.start, range.end)}
      </span>,
    );
    cursor = range.end;
  });
  if (cursor < label.length) {
    spans.push(
      <span key="tail" fg={normal}>
        {label.slice(cursor)}
      </span>,
    );
  }
  return spans;
}

/**
 * The shared list body for every picker and menu. It owns section headings,
 * windowing, hover/mouse selection, match highlighting, and empty/loading
 * states. The caller owns the selected index and whether the list is multi
 * select.
 */
export function SearchableList(props: {
  items: readonly SearchListItem[];
  index: number;
  maxRows: number;
  multiple?: boolean;
  selected?: readonly string[];
  query?: string;
  emptyMessage?: string;
  loading?: boolean;
  onHover?: (index: number) => void;
  onChoose?: (index: number) => void;
  onToggle?: (index: number) => void;
  /** Optional swatch or badge rendered after the label. */
  renderMeta?: (item: SearchListItem, state: SearchableListState) => React.ReactNode;
}): React.ReactNode {
  const theme = useTheme();
  const [scrollStart, setScrollStart] = React.useState(() => {
    const initial = listMetrics(props.items, props.maxRows, 0);
    return selectionWindowStart(props.items, props.index, initial.visibleRows, 0);
  });
  const lastIndex = React.useRef(props.index);
  const lastItems = React.useRef(props.items);
  const lastRows = React.useRef(props.maxRows);
  const lastPointer = React.useRef<{ x: number; y: number } | null>(null);
  const metrics = listMetrics(props.items, props.maxRows, scrollStart);

  React.useLayoutEffect(() => {
    setScrollStart((current) => {
      let next = Math.min(current, metrics.maxStart);
      const itemsChanged =
        props.items !== lastItems.current || props.maxRows !== lastRows.current;
      if (itemsChanged) {
        lastItems.current = props.items;
        lastRows.current = props.maxRows;
        next = 0;
      }
      if (itemsChanged || props.index !== lastIndex.current) {
        lastIndex.current = props.index;
        next = selectionWindowStart(
          props.items,
          props.index,
          metrics.visibleRows,
          next,
        );
      }
      return next;
    });
  }, [props.items, props.index, props.maxRows, metrics.visibleRows, metrics.maxStart]);

  const viewItems = props.items.slice(
    metrics.start,
    metrics.start + metrics.visibleRows,
  );
  const labelWidth = Math.min(
    28,
    Math.max(10, ...props.items.map((item) => item.label.length)),
  );

  if (props.loading) {
    return <text fg={theme.text.muted}>Loading{GLYPHS.ellipsis}</text>;
  }
  if (props.items.length === 0) {
    return <text fg={theme.text.muted}>{props.emptyMessage ?? 'No items'}</text>;
  }

  return (
    <box
      flexDirection="column"
      onMouseDown={(event) => {
        lastPointer.current = { x: event.x, y: event.y };
        event.stopPropagation();
      }}
      onMouseScroll={(event) => {
        const delta = wheelRows(event);
        if (delta === 0) return;
        lastPointer.current = { x: event.x, y: event.y };
        event.stopPropagation();
        event.preventDefault();
        setScrollStart((current) =>
          wheelScrollStart(
            current,
            delta,
            props.items.length,
            metrics.visibleRows,
          ),
        );
      }}
    >
      {viewItems.map((item, offset) => {
        const index = metrics.start + offset;
        const cursor = index === props.index;
        const checked = props.multiple
          ? (props.selected ?? []).includes(item.id)
          : Boolean(item.selected);
        const previousSection = offset > 0 ? viewItems[offset - 1]?.section : undefined;
        const disabled = item.disabled === true;
        return (
          <React.Fragment key={`${item.id}:${index}`}>
            {item.section && item.section !== previousSection ? (
              <text
                fg={theme.text.muted}
                wrapMode="none"
                truncate
                attributes={textAttributes({ bold: true })}
              >
                {item.section}
              </text>
            ) : null}
            <box
              height={1}
              flexShrink={0}
              paddingX={SPACING.xs}
              backgroundColor={cursor ? theme.bg.selected : undefined}
              onMouseMove={(event) => {
                const last = lastPointer.current;
                if (last && last.x === event.x && last.y === event.y) return;
                lastPointer.current = { x: event.x, y: event.y };
                if (!disabled) props.onHover?.(index);
              }}
              onMouseDown={(event) => {
                event.stopPropagation();
                if (event.button !== 0 || disabled) return;
                event.preventDefault();
                lastPointer.current = { x: event.x, y: event.y };
                props.onHover?.(index);
                if (props.multiple) props.onToggle?.(index);
                else props.onChoose?.(index);
              }}
            >
              <text wrapMode="none" truncate>
                <span fg={disabled ? theme.state.disabled : cursor ? theme.accent.primary : theme.text.muted}>
                  {cursor ? `${GLYPHS.cursor} ` : '  '}
                </span>
                {props.multiple ? (
                  <span fg={checked ? theme.status.success : theme.text.muted}>
                    {checked ? `${GLYPHS.checked} ` : `${GLYPHS.unchecked} `}
                  </span>
                ) : null}
                <span attributes={textAttributes({ bold: cursor })}>
                  {labelSpans(
                    item.label.padEnd(labelWidth),
                    props.query ?? '',
                    disabled
                      ? theme.state.disabled
                      : cursor
                        ? theme.text.primary
                        : theme.text.secondary,
                    theme.accent.primary,
                  )}
                </span>
                {props.renderMeta?.(item, { cursor, checked })}
                {item.description ? (
                  <span fg={theme.text.muted}> {item.description}</span>
                ) : null}
                {!props.multiple && checked ? (
                  <span fg={theme.status.success}>{GLYPHS.active}</span>
                ) : null}
              </text>
            </box>
          </React.Fragment>
        );
      })}
      {metrics.hiddenAbove > 0 ? (
        <text fg={theme.text.muted}>
          {GLYPHS.moreUp} {metrics.hiddenAbove} more
        </text>
      ) : null}
      {metrics.hiddenBelow > 0 ? (
        <text fg={theme.text.muted}>
          {GLYPHS.moreDown} {metrics.hiddenBelow} more
        </text>
      ) : null}
    </box>
  );
}
