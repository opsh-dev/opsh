import { describe, expect, it, vi } from 'vitest';
import type { ApprovalRequest } from '../../../../src/core/types.js';
import { InteractionController, type InteractionDeps } from '../../../../src/ui/interaction/interactionController.js';
import { approvalDialogLayout } from '../../../../src/ui/interaction/approvalView.js';
import { initialUIState, type UIState } from '../../../../src/ui/state.js';

function request(confirmation: string): ApprovalRequest {
  return {
    id: 'a',
    kind: 'command',
    title: 'Approve DESTRUCTIVE command?',
    detail: 'type it',
    hosts: ['web-01'],
    confirmation,
  };
}

function setup() {
  let state: UIState = { ...initialUIState(), sessionId: 'ses_a' };
  const notice = vi.fn();
  const deps = {
    getState: () => state,
    update: (patch: Partial<UIState>) => {
      state = { ...state, ...patch };
    },
    setSessionAttention: vi.fn(),
    sessionTitle: () => undefined,
    notice,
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
    notice,
    get interaction() {
      return state.interaction;
    },
  };
}

describe('typed approval confirmation', () => {
  it('refuses to approve until the exact phrase is typed', async () => {
    const harness = setup();
    const pending = harness.controller.requestApproval(request('DESTROY'));

    harness.controller.respondApproval(true);
    expect(harness.notice).toHaveBeenCalledWith('Type DESTROY to approve this action.', 'warn');
    expect(harness.interaction?.type).toBe('approval');

    harness.controller.setApprovalConfirmation('DESTROY');
    harness.controller.submitApprovalConfirmation();
    await expect(pending).resolves.toMatchObject({ approved: true, source: 'user' });
  });

  it('allows denial without typing the phrase', async () => {
    const harness = setup();
    const pending = harness.controller.requestApproval(request('WRITE'));
    harness.controller.respondApproval(false);
    await expect(pending).resolves.toMatchObject({ approved: false });
  });

  it('reserves a row for the confirmation field', () => {
    const text = Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n');
    const base = approvalDialogLayout(80, 30, text);
    const withField = approvalDialogLayout(80, 30, text, { confirmation: true });
    expect(base.viewport.rows).toBe(24);
    expect(withField.viewport.rows).toBe(23);
  });

  it('stays usable at 80x24 with a subtitle and confirmation', () => {
    const text = Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n');
    const layout = approvalDialogLayout(80, 24, text, {
      confirmation: true,
      subtitle: true,
    });
    expect(layout.viewport.rows).toBeGreaterThan(0);
    expect(layout.maxScroll).toBeGreaterThan(0);
    expect(layout.dialogWidth).toBeLessThanOrEqual(80);
  });
});
