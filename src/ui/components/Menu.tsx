import React from 'react';
import {
  GLYPHS,
  OVERLAY,
  OVERLAY_ROWS,
  menuWidth,
  overlayBodyRows,
  overlayContentWidth,
} from '../design.js';
import type { DialogAction, DialogActionGroups } from '../dialogActions.js';
import { THEME_SWATCHES, menuActions, menuColumns, menuEmptyMessage, menuTitle } from '../menu/menu.js';
import type { MenuState } from '../menu/types.js';
import { themeModelFor } from '../theme.js';
import { FormField } from './FormField.js';
import { OverlayFrame } from './OverlayFrame.js';
import { SearchableList } from './SearchableList.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

export interface MenuHandlers {
  onHover: (index: number) => void;
  onToggle: () => void;
  onChoose: () => void;
  onInputChange: (value: string) => void;
  onFocusInput: (focused: boolean) => void;
  onTab: (tab: string) => void;
  onBack: () => void;
  onRename?: () => void;
  onDelete?: () => void;
}

export function menuActionGroups(
  menu: MenuState,
  handlers: MenuHandlers,
): DialogActionGroups | undefined {
  const actions: DialogAction[] = menuActions(menu).flatMap((action) => {
    const onTrigger =
      action.id === 'toggle'
        ? handlers.onToggle
        : action.id === 'edit'
          ? () => handlers.onFocusInput(true)
          : action.id === 'list'
            ? () => handlers.onFocusInput(false)
            : action.id === 'rename'
              ? handlers.onRename
              : handlers.onDelete;
    return [{ label: action.label, key: action.key, ...(onTrigger ? { onTrigger } : {}) }];
  });
  return actions.length > 0 ? { secondary: actions } : undefined;
}

/** Field and list of a menu, without the frame around them. */
export function MenuBody(props: {
  menu: MenuState;
  width: number;
  maxRows: number;
  handlers: MenuHandlers;
}): React.ReactNode {
  const { menu, handlers } = props;
  const theme = useTheme();
  const swatches = (id: string): React.ReactNode =>
    themeModelFor(id, theme.mode)
      .categorical.slice(0, THEME_SWATCHES)
      .map((scale, index) => (
        <span key={`${id}-${index}`} fg={scale[200]}>
          {GLYPHS.swatch}
        </span>
      ));
  return (
    <>
      {menu.input ? (
        <FormField
          label={menu.input.label}
          width={props.width}
          focused={menu.inputFocused === true}
          value={menu.input.value}
          placeholder={menu.input.placeholder}
          onFocus={() => handlers.onFocusInput(true)}
          onInput={handlers.onInputChange}
          onSubmit={handlers.onChoose}
        />
      ) : null}
      {menu.listHidden ? null : (
        <SearchableList
          items={menu.items}
          index={menu.index}
          maxRows={Math.max(1, props.maxRows - (menu.input ? 1 : 0))}
          multiple={menu.multiple}
          selected={menu.selected}
          query={menu.search ? menu.input?.value ?? '' : ''}
          dangerId={menu.danger}
          emptyMessage={menuEmptyMessage(menu)}
          onHover={handlers.onHover}
          onChoose={handlers.onChoose}
          onToggle={handlers.onToggle}
          {...(menu.kind === 'theme' ? { renderMeta: (item) => swatches(item.id) } : {})}
        />
      )}
    </>
  );
}

function MenuTabs(props: {
  menu: MenuState;
  onTab: (tab: string) => void;
}): React.ReactNode {
  const theme = useTheme();
  const tabs = props.menu.tabs ?? [];
  const active = props.menu.args?.tab ?? tabs[0]?.id;
  return (
    <box flexDirection="row">
      {tabs.map((tab, index) => (
        <React.Fragment key={tab.id}>
          {index > 0 ? <text fg={theme.text.faint}>{GLYPHS.separator}</text> : null}
          <box
            onMouseDown={(event) => {
              event.stopPropagation();
              props.onTab(tab.id);
            }}
          >
            <text
              attributes={textAttributes({ bold: true, underline: tab.id === active })}
              fg={tab.id === active ? theme.hue.accent[200] : theme.text.muted}
            >
              {tab.label}
            </text>
          </box>
        </React.Fragment>
      ))}
    </box>
  );
}

/**
 * Every floating menu: slash-command pickers, the command palette, themes, and
 * right-click menus. `menu.anchor` places it at the pointer; otherwise the
 * caller centers it. Width follows the content up to the shared maximum.
 */
export function Menu(props: {
  menu: MenuState;
  /** Pane the menu must fit inside. */
  width: number;
  height: number;
  handlers: MenuHandlers;
}): React.ReactNode {
  const { menu } = props;
  const theme = useTheme();
  const width = menuWidth(
    props.width,
    menuColumns(menu),
    menu.tabs ? OVERLAY.listWidth : OVERLAY.menuWidth,
  );
  const contentWidth = overlayContentWidth(width);
  const actions = menuActionGroups(menu, props.handlers);
  const maxRows = overlayBodyRows(props.height, {
    subtitle: Boolean(menu.warning),
    footer: Boolean(actions),
  });
  const frame = (
    <OverlayFrame
      title={menuTitle(menu)}
      subtitle={
        menu.warning ? (
          <span fg={theme.text.feedback.warning.base}>{menu.warning}</span>
        ) : undefined
      }
      headerRight={menu.tabs ? <MenuTabs menu={menu} onTab={props.handlers.onTab} /> : undefined}
      width={width}
      actions={actions}
      onClose={menu.anchor ? undefined : props.handlers.onBack}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <MenuBody
        key={`${menu.kind}:${menuTitle(menu)}:${menu.args?.tab ?? ''}`}
        menu={menu}
        width={contentWidth}
        maxRows={maxRows}
        handlers={props.handlers}
      />
    </OverlayFrame>
  );
  if (!menu.anchor) return frame;
  const height =
    OVERLAY_ROWS.border +
    OVERLAY_ROWS.title +
    (actions ? OVERLAY_ROWS.footer : 0) +
    Math.min(maxRows, Math.max(1, menu.items.length));
  return (
    <box
      position="absolute"
      left={Math.max(0, Math.min(menu.anchor.x, props.width - width))}
      top={Math.max(0, Math.min(menu.anchor.y, props.height - height))}
      width={width}
      zIndex={20}
      flexDirection="column"
    >
      {frame}
    </box>
  );
}
