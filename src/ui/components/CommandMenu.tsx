import React from 'react';
import {
  GLYPHS,
  HINTS,
  KEY_LABELS,
  OVERLAY,
  SPACING,
  fitHints,
  overlayBodyRows,
  overlayWidth,
  type KeyHint,
} from '../design.js';
import { menuBreadcrumb, menuEmptyMessage } from '../commandMenu.js';
import type { CommandMenuState } from '../state.js';
import { TRANSPARENT } from '../theme.js';
import { HostStatusGlyph } from './Badge.js';
import { OverlayFrame } from './OverlayFrame.js';
import { SearchableList } from './SearchableList.js';
import { useTheme } from './ThemeProvider.js';

function menuHints(menu: CommandMenuState, nested: boolean): KeyHint[] {
  const back = nested ? HINTS.back : HINTS.close;
  if (menu.kind === 'run') {
    return [{ keys: KEY_LABELS.enter, label: 'run' }, HINTS.cancel];
  }
  if (menu.search) return [HINTS.move, HINTS.select, back];
  const enter =
    menu.kind === 'effort' || menu.kind === 'policy' ? HINTS.apply : HINTS.select;
  if (menu.input && menu.inputFocused) {
    return [enter, { keys: KEY_LABELS.tab, label: 'list' }, HINTS.cancel];
  }
  if (menu.multiple) {
    return [
      HINTS.move,
      HINTS.toggle,
      HINTS.apply,
      ...(menu.input ? [{ keys: KEY_LABELS.tab, label: 'edit' }] : []),
      back,
    ];
  }
  if (menu.input) {
    return [
      HINTS.move,
      enter,
      { keys: KEY_LABELS.tab, label: 'edit' },
      back,
    ];
  }
  return [HINTS.move, enter, back];
}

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
  const inputLabelWidth = menu.input ? menu.input.label.length : 0;
  const inputWidth = Math.max(8, width - inputLabelWidth - 8);
  const counter =
    menu.items.length > 1 ? `${menu.index + 1}/${menu.items.length}` : '';
  const breadcrumb = menuBreadcrumb(menu);
  const nested = Boolean(breadcrumb);
  const subtitle = breadcrumb && menu.hint
    ? `${breadcrumb}${GLYPHS.separator}${menu.hint}`
    : breadcrumb ?? menu.hint;
  const hints = fitHints(menuHints(menu, nested), width - 4);
  const maxRows = overlayBodyRows(props.maxHeight, {
    subtitle: Boolean(subtitle),
    hints: true,
    extra: menu.input ? 1 : 0,
  });

  return (
    <OverlayFrame
      title={menu.title}
      subtitle={subtitle}
      headerRight={counter ? <text fg={theme.text.muted}>{counter}</text> : undefined}
      width={width}
      hints={hints}
      onMouseDown={(event) => event.stopPropagation()}
    >
      {menu.input ? (
        <box
          flexDirection="row"
          backgroundColor={theme.bg.input}
          paddingX={SPACING.xs}
          onMouseDown={(event) => {
            event.stopPropagation();
            props.onFocusInput(true);
          }}
        >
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
      {menu.listHidden ? null : (
        <SearchableList
          items={menu.items}
          index={menu.index}
          maxRows={maxRows}
          multiple={menu.multiple}
          selected={menu.selected}
          query={menu.input?.value ?? ''}
          emptyMessage={menuEmptyMessage(menu)}
          onHover={props.onHover}
          onChoose={() => props.onChoose()}
          onToggle={() => props.onToggle()}
          renderMeta={(item) => <HostStatusGlyph status={item.status} />}
        />
      )}
    </OverlayFrame>
  );
}
