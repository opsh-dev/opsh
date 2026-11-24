import { describe, expect, it, vi } from 'vitest';
import { AppController } from '../../../../src/ui/AppController.js';

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('native selection clipboard', () => {
  it('copies selection text through the installed clipboard service', async () => {
    const controller = new AppController();
    const write = vi.fn().mockResolvedValue(undefined);
    controller.setClipboard(write);

    controller.copySelection('hello world');
    await settle();

    expect(write).toHaveBeenCalledWith('hello world');
    expect(controller.getSnapshot().toast).toMatchObject({
      text: 'Copied to clipboard',
      tone: 'success',
    });
  });

  it('does not copy empty selections', async () => {
    const controller = new AppController();
    const write = vi.fn().mockResolvedValue(undefined);
    controller.setClipboard(write);

    controller.copySelection('  \n ');
    await settle();

    expect(write).not.toHaveBeenCalled();
    expect(controller.getSnapshot().toast).toBeUndefined();
  });

  it('turns clipboard failures into a toast instead of an unhandled rejection', async () => {
    const controller = new AppController();
    controller.setClipboard(vi.fn().mockRejectedValue(new Error('no clipboard method is available')));

    controller.copySelection('hello');
    await settle();

    expect(controller.getSnapshot().toast).toMatchObject({
      text: 'Clipboard copy failed: no clipboard method is available',
      tone: 'error',
    });
  });
});
