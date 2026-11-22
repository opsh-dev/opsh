import React from 'react';
import { HINTS, KEY_LABELS, OVERLAY, overlayWidth, type KeyHint } from '../design.js';
import { menuBreadcrumb } from '../commandMenu.js';
import type { CommandMenuState } from '../state.js';
import { TRANSPARENT } from '../theme.js';
import { OverlayFrame } from './OverlayFrame.js';
import { SearchableList } from './SearchableList.js';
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
  const width = overlayWidth(props.width, OVERLAY.menuWidth);
  // Title, subtitle, key hints, and the two border rows; the input adds one.
  const chromeRows = 5 + (menu.input ? 1 : 0);
  const maxRows = Math.max(1, props.maxHeight - chromeRows);
  const inputLabelWidth = menu.input ? menu.input.label.length : 0;
  const inputWidth = Math.max(8, width - inputLabelWidth - 8);
  const counter =
    menu.items.length > 1 ? `${menu.index + 1}/${menu.items.length}` : '';
  const breadcrumb = menuBreadcrumb(menu);
  const hints: KeyHint[] = [
    HINTS.move,
    menu.multiple ? HINTS.toggle : HINTS.select,
    ...(menu.input ? [{ keys: KEY_LABELS.tab, label: 'search' }] : []),
    HINTS.back,
  ];

  return (
    <OverlayFrame
      title={menu.title}
      subtitle={breadcrumb ? `${breadcrumb} · ${menu.hint}` : menu.hint}
      headerRight={counter ? <text fg={theme.text.muted}> {counter}</text> : undefined}
      width={width}
      hints={hints}
      onMouseDown={(event) => event.stopPropagation()}
    >
      {menu.input ? (
        <box flexDirection="row" onMouseDown={() => props.onFocusInput(true)}>
          <text fg={menu.inputFocused ? theme.accent.primary : theme.text.secondary}>
            {menu.input.label}:{' '}
          </text>
          <input
            width={inputWidth}
            value={menu.input.value}
            focused={menu.inputFocused}
            placeholder={menu.input.placeholder}
            backgroundColor={TRANSPARENT}
            textColor={menu.inputFocused ? theme.text.primary : theme.text.secondary}
            focusedTextColor={theme.text.primary}
            cursorColor={theme.accent.primary}
            selectionBg={theme.accent.primary}
            selectionFg={theme.text.inverse}
            onInput={(value) => props.onInputChange(value)}
            onSubmit={() => props.onSubmitInput()}
          />
        </box>
      ) : null}
      <SearchableList
        items={menu.items}
        index={menu.index}
        maxRows={maxRows}
        multiple={menu.multiple}
        selected={menu.selected}
        query={menu.input?.value ?? ''}
        emptyMessage="No matches"
        onHover={props.onHover}
        onChoose={() => props.onChoose()}
        onToggle={() => props.onToggle()}
      />
    </OverlayFrame>
  );
}
