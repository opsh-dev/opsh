import { describe, expect, it } from 'vitest';
import { AppController } from '../../src/ui/AppController.js';
import type { TranscriptItem } from '../../src/ui/types.js';

function lastCommand(controller: AppController): Extract<TranscriptItem, { kind: 'command' }> | undefined {
  return [...controller.getSnapshot().transcript]
    .reverse()
    .find((item): item is Extract<TranscriptItem, { kind: 'command' }> => item.kind === 'command');
}

describe('command tone consistency', () => {
  it('treats /clear and /reset as successful state changes', async () => {
    const controller = new AppController();
    await controller.handleSlash('/clear');
    expect(lastCommand(controller)?.tone).toBe('success');
    await controller.handleSlash('/reset');
    expect(lastCommand(controller)?.tone).toBe('success');
  });

  it('uses success when the sidebar changes and info for a no-op', async () => {
    const controller = new AppController();
    await controller.handleSlash('/sidebar hide');
    expect(lastCommand(controller)?.tone).toBe('success');
    await controller.handleSlash('/sidebar hide');
    expect(lastCommand(controller)?.tone).toBe('info');
  });
});
