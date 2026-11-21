import React from 'react';
import { stableSuggestionWindow } from '../slash.js';
import type { CommandMenuState } from '../state.js';
import { wheelRows } from '../mouse.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

/**
 * Modal picker opened by a slash command. Single-select menus apply on Enter or
 * click; multi-select menus apply the checked set. Commands never accept an
 * inline argument, so every parameter has exactly one input path.
 */
export function CommandMenu(props: {
  menu: CommandMenuState;
  width: number;
  maxHeight: number;
  onHover: (index: number) => void;
  onToggle: () => void;
  onChoose: () => void;
  onInputChange: (value: string) => void;
  onFocusInput: (focused: boolean) => void;
  onSubmitInput: () => void;
}): React.ReactNode {
  const theme = useTheme();
  const { menu } = props;
  const width = Math.min(72, Math.max(12, props.width));
  // Title, hint, and the two border rows; the input adds one more.
  const chromeRows = 4 + (menu.input ? 1 : 0);
  const maxRows = Math.max(1, props.maxHeight - chromeRows);
  const sectionCount = new Set(
    menu.items.flatMap((item) => (item.section ? [item.section] : [])),
  ).size;
  const maxItemRows = Math.max(1, maxRows - sectionCount);
  const overflow = menu.items.length > maxItemRows;
  const visibleRows = Math.max(1, maxItemRows - (overflow ? 2 : 0));
  const windowSize = Math.max(1, Math.min(visibleRows, menu.items.length));
  const maxStart = Math.max(0, menu.items.length - windowSize);
  const [scrollStart, setScrollStart] = React.useState(() =>
    stableSuggestionWindow(menu.items, menu.index, visibleRows, 0).start,
  );
  const lastIndex = React.useRef(menu.index);
  const lastItems = React.useRef(menu.items);
  const lastInput = React.useRef(menu.input?.value ?? '');
  // The wheel scrolls the viewport without moving the selection. Re-anchor
  // the window only when the selection or the filtered list actually changes.
  React.useLayoutEffect(() => {
    setScrollStart((current) => {
      let next = Math.min(current, maxStart);
      if (menu.items !== lastItems.current) {
        lastItems.current = menu.items;
        next = 0;
      }
      const input = menu.input?.value ?? '';
      if (input !== lastInput.current) {
        lastInput.current = input;
        next = 0;
      }
      if (menu.index !== lastIndex.current) {
        lastIndex.current = menu.index;
        next = stableSuggestionWindow(menu.items, menu.index, visibleRows, next).start;
      }
      return next;
    });
  }, [menu.index, menu.items, menu.input?.value, visibleRows, maxStart]);
  // The wheel scrolls the list under a stationary pointer. Ignore the hover
  // events that layout emits for the new row at the same coordinates, so the
  // highlight does not snap back until the pointer actually moves.
  const lastPointer = React.useRef<{ x: number; y: number } | null>(null);
  const start = Math.min(scrollStart, maxStart);
  const viewItems = menu.items.slice(start, start + windowSize);
  const labelWidth = Math.min(
    24,
    Math.max(10, ...menu.items.map((item) => item.label.length)),
  );
  // The search label is content-sized; padding it to the item-column width
  // would push the textbox far from the label in lists with long names.
  const inputLabelWidth = menu.input ? menu.input.label.length : 0;
  const inputWidth = Math.max(8, width - inputLabelWidth - 8);
  const counter =
    menu.items.length > 1 ? `${menu.index + 1}/${menu.items.length}` : '';

  return (
    <box
      width={width}
      flexDirection="column"
      borderStyle="single"
      borderColor={theme.border}
      backgroundColor={theme.panel}
      paddingX={1}
      flexShrink={0}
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
        setScrollStart((current) => {
          const base = Math.min(current, maxStart);
          return Math.max(0, Math.min(maxStart, base + delta));
        });
      }}
    >
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={textAttributes({ bold: true })} fg={theme.text}>
          {menu.title}
        </text>
        <text fg={theme.faint}>esc cancel</text>
      </box>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={theme.faint} wrapMode="none" truncate>
          {menu.hint}
        </text>
        {counter ? <text fg={theme.faint}> {counter}</text> : null}
      </box>
      {menu.input ? (
        <box flexDirection="row" onMouseDown={() => props.onFocusInput(true)}>
          <text fg={menu.inputFocused ? theme.accent : theme.muted}>
            {menu.input.label}:{' '}
          </text>
          <input
            width={inputWidth}
            value={menu.input.value}
            focused={menu.inputFocused}
            placeholder={menu.input.placeholder}
            backgroundColor="transparent"
            textColor={menu.inputFocused ? theme.text : theme.muted}
            focusedTextColor={theme.text}
            cursorColor={theme.accent}
            selectionBg={theme.accent}
            selectionFg={theme.background}
            onInput={(value) => props.onInputChange(value)}
            onSubmit={() => props.onSubmitInput()}
          />
        </box>
      ) : null}
      {menu.items.length > 0 ? (
        <box flexDirection="column">
          {viewItems.map((item, offset) => {
            const index = start + offset;
            const cursor = (menu.search || !menu.inputFocused) && index === menu.index;
            const checked = menu.multiple
              ? menu.selected.includes(item.id)
              : Boolean(item.selected);
            const previousSection = offset > 0 ? viewItems[offset - 1]?.section : undefined;
            return (
              <React.Fragment key={item.id}>
                {item.section && item.section !== previousSection ? (
                  <text
                    fg={theme.faint}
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
                  paddingX={1}
                  backgroundColor={cursor ? theme.border : undefined}
                  onMouseMove={(event) => {
                    const last = lastPointer.current;
                    if (last && last.x === event.x && last.y === event.y) return;
                    lastPointer.current = { x: event.x, y: event.y };
                    if (!menu.search) props.onFocusInput(false);
                    props.onHover(index);
                  }}
                  onMouseDown={(event) => {
                    event.stopPropagation();
                    if (event.button !== 0) return;
                    event.preventDefault();
                    lastPointer.current = { x: event.x, y: event.y };
                    if (!menu.search) props.onFocusInput(false);
                    props.onHover(index);
                    if (menu.multiple) props.onToggle();
                    else props.onChoose();
                  }}
                >
                  <text wrapMode="none" truncate>
                    <span fg={cursor ? theme.accent : theme.faint}>{cursor ? '› ' : '  '}</span>
                    {menu.multiple ? (
                      <span fg={checked ? theme.success : theme.faint}>
                        {checked ? '[x] ' : '[ ] '}
                      </span>
                    ) : null}
                    <span
                      attributes={textAttributes({ bold: cursor })}
                      fg={cursor ? theme.text : theme.muted}
                    >
                      {item.label.padEnd(labelWidth)}
                    </span>
                    {item.description ? (
                      <span fg={theme.faint}> {item.description}</span>
                    ) : null}
                    {!menu.multiple && checked ? (
                      <span fg={theme.success}> · active</span>
                    ) : null}
                  </text>
                </box>
              </React.Fragment>
            );
          })}
          {start > 0 ? (
            <text fg={theme.faint}>↑ {start} more</text>
          ) : null}
          {start + viewItems.length < menu.items.length ? (
            <text fg={theme.faint}>
              ↓ {menu.items.length - start - viewItems.length} more
            </text>
          ) : null}
        </box>
      ) : null}
    </box>
  );
}
