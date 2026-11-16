import { describe, expect, it } from 'vitest';
import { toOpshMouse } from '../../src/ui/opentuiInput.js';

const modifiers = { shift: false, alt: false, ctrl: false };

describe('OpenTUI mouse translation', () => {
  it('converts global zero-based coordinates to one-based terminal cells', () => {
    expect(toOpshMouse({ type: 'down', button: 0, x: 4, y: 9, modifiers })).toEqual({
      action: 'press',
      button: 'left',
      x: 5,
      y: 10,
      shift: false,
      alt: false,
      ctrl: false,
    });
  });

  it('maps drag, release, and buttons', () => {
    expect(toOpshMouse({ type: 'drag', button: 2, x: 0, y: 0, modifiers })).toMatchObject({
      action: 'drag',
      button: 'right',
      x: 1,
      y: 1,
    });
    expect(toOpshMouse({ type: 'up', button: 1, x: 2, y: 3, modifiers })).toMatchObject({
      action: 'release',
      button: 'middle',
    });
  });

  it('maps wheel direction and modifiers', () => {
    expect(
      toOpshMouse({
        type: 'scroll',
        button: 64,
        x: 3,
        y: 4,
        modifiers: { shift: true, alt: false, ctrl: true },
        scroll: { direction: 'up', delta: 1 },
      }),
    ).toEqual({
      action: 'wheel',
      button: 'none',
      x: 4,
      y: 5,
      wheel: -1,
      shift: true,
      alt: false,
      ctrl: true,
    });
    expect(
      toOpshMouse({
        type: 'scroll',
        button: 65,
        x: 0,
        y: 0,
        modifiers,
        scroll: { direction: 'down', delta: 1 },
      }),
    ).toMatchObject({ action: 'wheel', wheel: 1 });
  });

  it('ignores hover and unrelated events', () => {
    expect(toOpshMouse({ type: 'move', button: 3, x: 0, y: 0, modifiers })).toBeUndefined();
    expect(toOpshMouse({ type: 'over', button: 3, x: 0, y: 0, modifiers })).toBeUndefined();
  });
});
