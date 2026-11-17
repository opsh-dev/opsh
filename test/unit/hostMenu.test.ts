import { describe, expect, it } from 'vitest';
import { hostMenuActions } from '../../src/ui/components/HostMenu.js';

describe('host context menu', () => {
  it('mirrors the sidebar shortcuts in the same order', () => {
    const actions = hostMenuActions(false);

    expect(actions.map((action) => action.id)).toEqual([
      'connect',
      'disconnect',
      'reconnect',
      'add',
      'edit',
      'delete',
      'target',
    ]);
    expect(actions.map((action) => action.hint)).toEqual([
      'c',
      'x',
      'r',
      'a',
      'e',
      'd',
      'space',
    ]);
  });

  it('labels the target action from the current target set', () => {
    expect(hostMenuActions(true).find((action) => action.id === 'target')?.label).toBe(
      'Untarget host',
    );
    expect(hostMenuActions(false).find((action) => action.id === 'target')?.label).toBe(
      'Target host',
    );
  });
});
