import React from 'react';
import {
  GLYPHS,
  HINTS,
  OVERLAY,
  fitHints,
  overlayBodyRows,
  overlayContentWidth,
  overlayWidth,
  type KeyHint,
} from '../design.js';
import { menuBreadcrumb, menuEmptyMessage } from '../commandMenu.js';
import type { CommandMenuState } from '../state.js';
import { HostStatusGlyph } from './Badge.js';
import { FormField } from './FormField.js';
import { OverlayFrame } from './OverlayFrame.js';
import { SearchableList } from './SearchableList.js';

function menuHints(menu: CommandMenuState, nested: boolean): KeyHint[] {
  const back = nested ? HINTS.back : HINTS.close;
  if (menu.kind === 'run') {
    return [HINTS.run, HINTS.cancel];
  }
  if (menu.search) return [HINTS.move, HINTS.select, back];
  const enter =
    menu.kind === 'effort' || menu.kind === 'policy' ? HINTS.apply : HINTS.select;
  if (menu.input && menu.inputFocused) {
    return [enter, HINTS.focusList, HINTS.cancel];
  }
  if (menu.multiple) {
    return [
      HINTS.move,
      HINTS.toggle,
      HINTS.apply,
      ...(menu.input ? [HINTS.focusInput] : []),
      back,
    ];
  }
  if (menu.input) {
    return [
      HINTS.move,
      enter,
      HINTS.focusInput,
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
  const { menu } = props;
  const width = overlayWidth(props.width, OVERLAY.menuWidth);
  const breadcrumb = menuBreadcrumb(menu);
  const nested = Boolean(breadcrumb);
  const subtitle = breadcrumb && menu.hint
    ? `${breadcrumb}${GLYPHS.separator}${menu.hint}`
    : breadcrumb ?? menu.hint;
  const hints = fitHints(menuHints(menu, nested), overlayContentWidth(width));
  const maxRows = overlayBodyRows(props.maxHeight, {
    subtitle: Boolean(subtitle),
    hints: true,
    extra: menu.input ? 1 : 0,
  });

  return (
    <OverlayFrame
      title={menu.title}
      subtitle={subtitle}
      counter={{ index: menu.index, total: menu.items.length }}
      width={width}
      hints={hints}
      onMouseDown={(event) => event.stopPropagation()}
    >
      {menu.input ? (
        <FormField
          label={menu.input.label}
          width={overlayContentWidth(width)}
          focused={menu.inputFocused === true}
          value={menu.input.value}
          placeholder={menu.input.placeholder}
          onFocus={() => props.onFocusInput(true)}
          onInput={(value) => props.onInputChange(value)}
          onSubmit={() => props.onSubmitInput()}
        />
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
