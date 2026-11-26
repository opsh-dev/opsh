import { filterMenuItems, menuRoot, NO_MATCH_MENU_ITEM } from './menu.js';
import {
  menuDefinitions,
  type MenuDefinition,
  type MenuDeps,
  type MenuNavigation,
} from './menuDefinitions.js';
import type { MenuArgs, MenuKind, MenuState } from './types.js';

/**
 * Owns the open menu: opening, nesting, cursor, search, and selection for
 * every menu, picker, palette, and context menu. What each one shows and does
 * lives in `menuDefinitions.ts`.
 */
export class MenuController implements MenuNavigation {
  private readonly definitions: Record<MenuKind, MenuDefinition>;

  constructor(private readonly deps: MenuDeps) {
    this.definitions = menuDefinitions(deps, this);
  }

  private get current(): MenuState | undefined {
    return this.deps.getState().menu;
  }

  /** Replace whatever is open with a new top-level menu. */
  open(kind: MenuKind, args: MenuArgs = {}, anchor?: { x: number; y: number }): void {
    const menu = this.build(kind, args);
    if (menu) this.show({ ...menu, ...(anchor ? { anchor } : {}) });
  }

  push(kind: MenuKind, args: MenuArgs = {}): void {
    const parent = this.current;
    const menu = this.build(kind, args);
    if (!menu) return;
    this.show({
      ...menu,
      ...(parent ? { parent } : {}),
      ...(parent?.anchor ? { anchor: parent.anchor } : {}),
    });
  }

  /** Esc: return to the previous step, rebuilt from fresh state, or close. */
  back(): void {
    let parent = this.current?.parent;
    while (parent) {
      const menu = this.rebuild(parent);
      if (menu) {
        this.show(menu);
        return;
      }
      parent = parent.parent;
    }
    this.close();
  }

  close(): void {
    if (this.current) this.show(undefined);
  }

  refresh(): void {
    const menu = this.current;
    if (!menu) return;
    const fresh = this.rebuild(menu);
    if (!fresh) return;
    // Keep an armed destructive row highlighted across a resize/refresh.
    this.show({
      ...fresh,
      ...(menu.danger ? { danger: menu.danger } : {}),
      ...(menu.warning ? { warning: menu.warning } : {}),
    });
  }

  finish(): void {
    const root = this.current && menuRoot(this.current);
    if (root?.kind === 'hosts') this.show(this.rebuild(root));
    else this.close();
  }

  switchTab(tab: string): void {
    const menu = this.current;
    if (!menu?.tabs || (menu.args?.tab ?? menu.tabs[0]?.id) === tab) return;
    const next = this.build(menu.kind, { ...menu.args, tab });
    if (next) this.show({ ...next, ...(menu.parent ? { parent: menu.parent } : {}) });
  }

  nextTab(delta: number): void {
    const menu = this.current;
    if (!menu?.tabs) return;
    const active = menu.tabs.findIndex((tab) => tab.id === (menu.args?.tab ?? menu.tabs?.[0]?.id));
    const next = menu.tabs[(active + delta + menu.tabs.length) % menu.tabs.length];
    if (next) this.switchTab(next.id);
  }

  /** Arrow keys: one row, wrapping at the ends. */
  move(delta: number): void {
    const menu = this.current;
    if (!menu || menu.items.length === 0) return;
    if (menu.inputFocused && !menu.search) return;
    this.setIndex((menu.index + delta + menu.items.length) % menu.items.length);
  }

  /** Page keys: several rows, stopping at the ends. */
  page(delta: number): void {
    const menu = this.current;
    if (!menu || (menu.inputFocused && !menu.search)) return;
    this.setIndex(menu.index + delta);
  }

  /** Absolute selection for mouse hover; repeated events are idempotent. */
  setIndex(index: number): void {
    const menu = this.current;
    if (!menu || menu.items.length === 0) return;
    const next = Math.max(0, Math.min(menu.items.length - 1, Math.trunc(index)));
    if (next === menu.index) return;
    this.deps.update({ menu: { ...menu, index: next } });
    this.definitions[menu.kind].highlight?.(menu.items[next]!);
  }

  /** Toggle the item under the cursor in a multi-select menu. */
  toggle(): void {
    const menu = this.current;
    if (!menu || !menu.multiple || menu.inputFocused) return;
    const item = menu.items[menu.index];
    if (!item) return;
    let selected: string[];
    if (item.id === 'all') {
      selected = menu.selected.includes('all') ? [] : ['all'];
    } else {
      const withoutAll = menu.selected.filter((id) => id !== 'all');
      selected = withoutAll.includes(item.id)
        ? withoutAll.filter((id) => id !== item.id)
        : [...withoutAll, item.id];
    }
    this.deps.update({ menu: { ...menu, selected } });
  }

  setInput(value: string): void {
    const menu = this.current;
    if (!menu?.input) return;
    this.deps.update({
      menu: {
        ...menu,
        input: { ...menu.input, value },
        ...(menu.search
          ? { items: filterMenuItems(menu.allItems ?? menu.items, value), index: 0 }
          : {}),
      },
    });
  }

  focusInput(focused: boolean): void {
    const menu = this.current;
    if (!menu?.input) return;
    const next = menu.search ? true : focused;
    if (menu.inputFocused === next) return;
    this.deps.update({ menu: { ...menu, inputFocused: next } });
  }

  choose(): void {
    const menu = this.current;
    if (!menu) return;
    const definition = this.definitions[menu.kind];
    if (menu.input && menu.inputFocused && !menu.search) {
      definition.submit?.(menu.input.value.trim(), menu);
      return;
    }
    if (menu.multiple) {
      definition.apply?.(menu);
      return;
    }
    const item = menu.items[menu.index];
    if (item && item.id !== NO_MATCH_MENU_ITEM) definition.choose?.(item, menu);
  }

  private build(kind: MenuKind, args: MenuArgs): MenuState | undefined {
    const menu = this.definitions[kind].build(args);
    return menu && { ...menu, args };
  }

  /** Same step with fresh rows, keeping the cursor on the same item. */
  private rebuild(menu: MenuState): MenuState | undefined {
    const fresh = this.build(menu.kind, menu.args ?? {});
    if (!fresh) return undefined;
    const id = menu.items[menu.index]?.id;
    const index = fresh.items.findIndex((item) => item.id === id);
    return {
      ...fresh,
      index: index >= 0 ? index : fresh.index,
      ...(menu.parent ? { parent: menu.parent } : {}),
      ...(menu.anchor ? { anchor: menu.anchor } : {}),
    };
  }

  private show(menu: MenuState | undefined): void {
    const previous = this.current;
    this.deps.update({ menu });
    if (previous && previous.kind !== menu?.kind) this.definitions[previous.kind].leave?.();
  }
}
