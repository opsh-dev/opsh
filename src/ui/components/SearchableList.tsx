import React from 'react';
import type { BoxRenderable, ScrollBoxRenderable } from '@opentui/core';
import { GLYPHS, SPACING, moreLabel } from '../design.js';
import {
  clampWheelScroll,
  hasSelectionColumn,
  hasStatusColumn,
  listLabelColumns,
  listMetrics,
  matchRanges,
  selectionWindowStart,
  type ListModelItem,
} from '../menu/listModel.js';
import { wheelRows } from '../input/mouse.js';
import type { HostView } from '../../core/types.js';
import { HostStatusGlyph } from './Badge.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

export interface SearchListItem extends ListModelItem {
  /** Current value for a single-select list. */
  selected?: boolean;
  /** Host status glyph shown before the label. */
  status?: HostView['status'];
  disabled?: boolean;
}

export interface SearchableListState {
  cursor: boolean;
  checked: boolean;
}

export interface SearchableListProps<T extends SearchListItem> {
  items: readonly T[];
  index: number;
  maxRows: number;
  multiple?: boolean;
  selected?: readonly string[];
  /** Item id rendered with a danger background, such as an armed delete. */
  dangerId?: string;
  query?: string;
  emptyMessage?: string;
  loading?: boolean;
  onHover?: (index: number) => void;
  onChoose?: (index: number) => void;
  onToggle?: (index: number) => void;
  /** Optional swatch rendered after the label. */
  renderMeta?: (item: T, state: SearchableListState) => React.ReactNode;
  /**
   * Wrap long labels and scroll the whole list, keeping the selected row in
   * view. Used by the question answer chooser; menus and pickers stay on one
   * row per item.
   */
  wrap?: boolean;
  /** Optional ref to the wrapped list's native scrollbox. */
  scrollRef?: React.RefObject<ScrollBoxRenderable | null>;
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
export function SearchableList<T extends SearchListItem>(
  props: SearchableListProps<T>,
): React.ReactNode {
  if (props.wrap) return <WrappedSearchableList {...props} />;
  return <WindowedSearchableList {...props} />;
}

function WindowedSearchableList<T extends SearchListItem>(
  props: SearchableListProps<T>,
): React.ReactNode {
  const theme = useTheme();
  const [scrollStart, setScrollStart] = React.useState(() =>
    selectionWindowStart(props.items, props.index, props.maxRows, 0),
  );
  // Callers often rebuild their item arrays each render (theme swatches,
  // palette entries, context menus). Track row identity so those renders do not
  // reset a wheel-scrolled viewport.
  const itemsKey = props.items.map((item) => item.id).join('\u0000');
  const lastIndex = React.useRef(props.index);
  const lastItemsKey = React.useRef(itemsKey);
  const lastPointer = React.useRef<{ x: number; y: number } | null>(null);
  const metrics = listMetrics(props.items, props.maxRows, scrollStart);

  React.useLayoutEffect(() => {
    setScrollStart((current) => {
      let next = Math.min(current, metrics.maxStart);
      const itemsChanged = itemsKey !== lastItemsKey.current;
      if (itemsChanged) {
        lastItemsKey.current = itemsKey;
        next = 0;
      }
      if (itemsChanged || props.index !== lastIndex.current) {
        lastIndex.current = props.index;
        next = selectionWindowStart(
          props.items,
          props.index,
          props.maxRows,
          next,
        );
      }
      return next;
    });
  }, [itemsKey, props.index, props.maxRows, metrics.visibleRows, metrics.maxStart]);

  const viewItems = props.items.slice(
    metrics.start,
    metrics.start + metrics.visibleRows,
  );
  const labelWidth =
    props.renderMeta || props.items.some((item) => item.description)
      ? listLabelColumns(props.items)
      : 0;
  const statusColumn = hasStatusColumn(props.items);
  const selectionColumn = !props.multiple && hasSelectionColumn(props.items);
  // When a wheel-scrolled window starts mid-section, carry the section name in
  // the overflow row so grouped menus never lose their context.
  const sectionAbove =
    metrics.start > 0 ? props.items[metrics.start - 1]?.section : undefined;
  const firstSection = viewItems[0]?.section;
  const aboveLabel =
    metrics.hiddenAbove > 0
      ? `${moreLabel('up', metrics.hiddenAbove)}${
          // A new section already gets its own heading at the top of the
          // window; only a mid-section start needs the extra context.
          firstSection && firstSection === sectionAbove
            ? `${GLYPHS.separator}${firstSection}`
            : ''
        }`
      : '';

  if (props.loading) {
    return <text fg={theme.text.faint}>Loading{GLYPHS.ellipsis}</text>;
  }
  if (props.items.length === 0) {
    return <text fg={theme.text.faint}>{props.emptyMessage ?? 'No items'}</text>;
  }

  return (
    <box
      flexDirection="column"
      flexShrink={0}
      overflow="hidden"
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
          clampWheelScroll(current, delta, metrics.maxStart),
        );
      }}
    >
      {aboveLabel ? (
        <text fg={theme.text.faint} wrapMode="none" truncate>
          {aboveLabel}
        </text>
      ) : null}
      {viewItems.map((item, offset) => {
        const index = metrics.start + offset;
        const cursor = index === props.index;
        const checked = props.multiple
          ? (props.selected ?? []).includes(item.id)
          : Boolean(item.selected);
        const previousSection = props.items[index - 1]?.section;
        const disabled = item.disabled === true;
        const danger = item.id === props.dangerId;
        const meta = props.renderMeta?.(item, { cursor, checked });
        return (
          <React.Fragment key={`${item.id}:${index}`}>
            {item.section && item.section !== previousSection ? (
              <text
                fg={theme.text.faint}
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
              backgroundColor={
                danger
                  ? theme.background.action.destructive.base
                  : cursor
                    ? theme.background.raised.high
                    : undefined
              }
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
                <span
                  fg={
                    danger
                      ? theme.text.action.destructive.base
                      : disabled
                        ? theme.text.action.primary.disabled
                        : cursor
                          ? theme.hue.accent[200]
                          : theme.text.faint
                  }
                >
                  {cursor ? `${GLYPHS.cursor} ` : '  '}
                </span>
                {props.multiple ? (
                  <span fg={checked ? theme.text.feedback.success.base : theme.text.faint}>
                    {checked ? `${GLYPHS.checked} ` : `${GLYPHS.unchecked} `}
                  </span>
                ) : null}
                {selectionColumn ? (
                  <span fg={danger ? theme.text.action.destructive.base : theme.text.feedback.success.base}>
                    {checked ? `${GLYPHS.current} ` : '  '}
                  </span>
                ) : null}
                {statusColumn ? (
                  item.status ? (
                    <>
                      <HostStatusGlyph status={item.status} />{' '}
                    </>
                  ) : (
                    '  '
                  )
                ) : null}
                <span attributes={textAttributes({ bold: cursor || danger })}>
                  {labelSpans(
                    item.label.padEnd(labelWidth),
                    props.query ?? '',
                    danger
                      ? theme.text.action.destructive.base
                      : disabled
                        ? theme.text.action.primary.disabled
                        : cursor
                          ? theme.text.base
                          : theme.text.muted,
                    danger ? theme.text.action.destructive.base : theme.hue.accent[200],
                  )}
                </span>
                {meta ? (
                  <>
                    {' '}
                    {meta}
                  </>
                ) : null}
                {item.description ? (
                  <span fg={danger ? theme.text.action.destructive.base : theme.text.faint}>
                    {' '}
                    {item.description}
                  </span>
                ) : null}
              </text>
            </box>
          </React.Fragment>
        );
      })}
      {metrics.hiddenBelow > 0 ? (
        <text fg={theme.text.faint} wrapMode="none" truncate>
          {moreLabel('down', metrics.hiddenBelow)}
        </text>
      ) : null}
    </box>
  );
}

/**
 * Answer-list variant: every row grows to fit its wrapped label, the list is a
 * native scrollbox, and the selected row is revealed as the cursor moves. This
 * mirrors the way opencode renders form choices; menus keep the one-row list
 * above.
 */
function WrappedSearchableList<T extends SearchListItem>(
  props: SearchableListProps<T>,
): React.ReactNode {
  const theme = useTheme();
  const localScroll = React.useRef<ScrollBoxRenderable>(null);
  const scroll = props.scrollRef ?? localScroll;
  const rows = React.useRef(new Map<number, BoxRenderable>());
  const lastPointer = React.useRef<{ x: number; y: number } | null>(null);
  const [contentHeight, setContentHeight] = React.useState(0);
  const itemsKey = props.items.map((item) => item.id).join('\u0000');
  const statusColumn = hasStatusColumn(props.items);
  const selectionColumn = !props.multiple && hasSelectionColumn(props.items);

  const reveal = React.useCallback((): void => {
    const box = scroll.current;
    const row = rows.current.get(props.index);
    if (!box || !row) return;
    const align = row.height > box.viewport.height ? 'start' : 'nearest';
    box.scrollChildIntoView(row, { align, inset: 1 });
  }, [props.index]);

  React.useEffect(reveal, [reveal, itemsKey, props.maxRows, contentHeight]);

  if (props.loading) {
    return <text fg={theme.text.faint}>Loading{GLYPHS.ellipsis}</text>;
  }
  if (props.items.length === 0) {
    return <text fg={theme.text.faint}>{props.emptyMessage ?? 'No items'}</text>;
  }

  return (
    <scrollbox
      ref={scroll}
      width="100%"
      height={props.maxRows}
      flexShrink={0}
      scrollY
      scrollX={false}
      verticalScrollbarOptions={{
        visible: contentHeight > props.maxRows,
        trackOptions: {
          backgroundColor: theme.background.raised.base,
          foregroundColor: theme.scrollbar.base,
        },
      }}
      horizontalScrollbarOptions={{ visible: false }}
      onSizeChange={() => reveal()}
    >
      <box
        flexDirection="column"
        width="100%"
        onSizeChange={function () {
          setContentHeight(this.height);
        }}
      >
        {props.items.map((item, index) => {
          const cursor = index === props.index;
          const checked = props.multiple
            ? (props.selected ?? []).includes(item.id)
            : Boolean(item.selected);
          const previousSection = props.items[index - 1]?.section;
          const disabled = item.disabled === true;
          const danger = item.id === props.dangerId;
          const meta = props.renderMeta?.(item, { cursor, checked });
          return (
            <React.Fragment key={`${item.id}:${index}`}>
              {item.section && item.section !== previousSection ? (
                <text
                  fg={theme.text.faint}
                  wrapMode="none"
                  truncate
                  attributes={textAttributes({ bold: true })}
                >
                  {item.section}
                </text>
              ) : null}
              <box
                ref={(node) => {
                  if (node) rows.current.set(index, node);
                  else rows.current.delete(index);
                }}
                flexDirection="row"
                alignItems="flex-start"
                flexShrink={0}
                paddingX={SPACING.xs}
                backgroundColor={
                  danger
                    ? theme.background.action.destructive.base
                    : cursor
                      ? theme.background.raised.high
                      : undefined
                }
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
                <text
                  flexShrink={0}
                  fg={
                    danger
                      ? theme.text.action.destructive.base
                      : disabled
                        ? theme.text.action.primary.disabled
                        : cursor
                          ? theme.hue.accent[200]
                          : theme.text.faint
                  }
                >
                  {cursor ? `${GLYPHS.cursor} ` : '  '}
                  {props.multiple ? (
                    <span fg={checked ? theme.text.feedback.success.base : theme.text.faint}>
                      {checked ? `${GLYPHS.checked} ` : `${GLYPHS.unchecked} `}
                    </span>
                  ) : null}
                  {selectionColumn ? (
                    <span fg={danger ? theme.text.action.destructive.base : theme.text.feedback.success.base}>
                      {checked ? `${GLYPHS.current} ` : '  '}
                    </span>
                  ) : null}
                  {statusColumn ? (
                    item.status ? (
                      <>
                        <HostStatusGlyph status={item.status} />{' '}
                      </>
                    ) : (
                      '  '
                    )
                  ) : null}
                </text>
                <box flexGrow={1} minWidth={0} flexDirection="column">
                  <text
                    wrapMode="word"
                    width="100%"
                    fg={
                      danger
                        ? theme.text.action.destructive.base
                        : disabled
                          ? theme.text.action.primary.disabled
                          : cursor
                            ? theme.text.base
                            : theme.text.muted
                    }
                    attributes={textAttributes({ bold: cursor || danger })}
                  >
                    {labelSpans(
                      item.label,
                      props.query ?? '',
                      danger
                        ? theme.text.action.destructive.base
                        : disabled
                          ? theme.text.action.primary.disabled
                          : cursor
                            ? theme.text.base
                            : theme.text.muted,
                      danger ? theme.text.action.destructive.base : theme.hue.accent[200],
                    )}
                  </text>
                  {item.description ? (
                    <text
                      wrapMode="word"
                      width="100%"
                      fg={danger ? theme.text.action.destructive.base : theme.text.faint}
                    >
                      {item.description}
                    </text>
                  ) : null}
                  {meta ? (
                    <text wrapMode="word" width="100%" fg={theme.text.faint}>
                      {meta}
                    </text>
                  ) : null}
                </box>
              </box>
            </React.Fragment>
          );
        })}
      </box>
    </scrollbox>
  );
}
