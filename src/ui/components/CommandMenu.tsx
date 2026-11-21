import React from 'react';
import { stableSuggestionWindow } from '../slash.js';
import type { CommandMenuState } from '../state.js';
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
  const scrollStart = React.useRef(0);
  const view = stableSuggestionWindow(
    menu.items,
    menu.index,
    visibleRows,
    scrollStart.current,
  );
  scrollStart.current = view.start;
  const labelWidth = Math.min(
    24,
    Math.max(10, ...menu.items.map((item) => item.label.length)),
  );
  const inputWidth = Math.max(8, width - labelWidth - 8);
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
            {menu.input.label.padEnd(labelWidth)}:{' '}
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
          {view.items.map((item, offset) => {
            const index = view.start + offset;
            const cursor = (menu.search || !menu.inputFocused) && index === menu.index;
            const checked = menu.multiple
              ? menu.selected.includes(item.id)
              : Boolean(item.selected);
            const previousSection = offset > 0 ? view.items[offset - 1]?.section : undefined;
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
                  onMouseMove={() => {
                    if (!menu.search) props.onFocusInput(false);
                    props.onHover(index);
                  }}
                  onMouseDown={(event) => {
                    event.stopPropagation();
                    if (event.button !== 0) return;
                    event.preventDefault();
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
          {view.start > 0 ? (
            <text fg={theme.faint}>↑ {view.start} more</text>
          ) : null}
          {view.start + view.items.length < menu.items.length ? (
            <text fg={theme.faint}>
              ↓ {menu.items.length - view.start - view.items.length} more
            </text>
          ) : null}
        </box>
      ) : null}
    </box>
  );
}
