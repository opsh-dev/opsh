import { describe, expect, it } from 'vitest';
import {
  collectionMenuItems,
  groupMenuItems,
  hostMenuItems,
} from '../../src/ui/components/SidebarMenu.js';

describe('sidebar context menu', () => {
  it('mirrors the host shortcuts in the same order', () => {
    const items = hostMenuItems(false);

    expect(items.map((item) => item.id)).toEqual([
      'connect',
      'disconnect',
      'reconnect',
      'edit',
      'delete',
      'target',
    ]);
    expect(items.map((item) => item.hint)).toEqual(['c', 'x', 'r', 'e', 'd', 'Space']);
  });

  it('labels the target action from the current target set', () => {
    expect(hostMenuItems(true).find((item) => item.id === 'target')?.label).toBe(
      'Untarget host',
    );
    expect(hostMenuItems(false).find((item) => item.id === 'target')?.label).toBe(
      'Target host',
    );
  });

  it('offers group-scoped actions on headings', () => {
    expect(groupMenuItems().map((item) => item.id)).toEqual([
      'add',
      'rename-group',
      'move-group-up',
      'move-group-down',
      'delete-group',
    ]);
  });

  it('offers collection actions on empty space', () => {
    expect(collectionMenuItems().map((item) => item.id)).toEqual([
      'new-group',
      'add',
    ]);
    expect(collectionMenuItems().map((item) => item.hint)).toEqual(['n', 'a']);
  });
});
