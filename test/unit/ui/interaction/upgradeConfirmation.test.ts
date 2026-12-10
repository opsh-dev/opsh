import { describe, expect, it, vi } from 'vitest';
import { HINTS } from '../../../../src/ui/design.js';
import { formHints, formTone } from '../../../../src/ui/components/FormBody.js';
import {
  InteractionController,
  type InteractionDeps,
} from '../../../../src/ui/interaction/interactionController.js';
import { initialUIState, type UIState } from '../../../../src/ui/state.js';

function setup() {
  let state: UIState = initialUIState();
  const deps = {
    getState: () => state,
    update: (patch: Partial<UIState>) => {
      state = { ...state, ...patch };
    },
    setSessionAttention: vi.fn(),
    sessionTitle: () => undefined,
    notice: vi.fn(),
    error: vi.fn(),
    deleteHost: async () => {},
    deleteSession: async () => false,
    createGroup: vi.fn(),
    renameGroup: vi.fn(),
    deleteGroup: vi.fn(),
    saveHostForm: vi.fn(),
    getPrivateKeys: () => [],
    setPrivateKeys: vi.fn(),
    isInitialized: () => false,
  } as unknown as InteractionDeps;
  return {
    controller: new InteractionController(deps),
    get interaction() {
      return state.interaction;
    },
  };
}

describe('upgrade confirmation', () => {
  it('shows the current and new release and resolves accepted', async () => {
    const harness = setup();
    const pending = harness.controller.requestUpgradeConfirmation('0.1.9', '0.2.0');
    expect(harness.interaction).toMatchObject({
      type: 'confirm',
      action: 'upgrade',
      title: 'Update opsh to 0.2.0?',
      detail: expect.stringContaining('Current version   0.1.9'),
    });
    harness.controller.respondConfirm(true);
    await expect(pending).resolves.toBe(true);
  });

  it('resolves cancelled without installing', async () => {
    const harness = setup();
    const pending = harness.controller.requestUpgradeConfirmation('0.1.9', '0.2.0');
    harness.controller.respondConfirm(false);
    await expect(pending).resolves.toBe(false);
  });

  it('uses an informational tone and install wording', () => {
    const interaction = {
      type: 'confirm',
      action: 'upgrade',
      title: 'Update opsh to 0.2.0?',
      detail: '',
    } as const;
    expect(formTone(interaction)).toBe('accent');
    expect(formHints(interaction)).toEqual([HINTS.install, HINTS.decline]);
  });
});
