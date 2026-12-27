import { describe, expect, it, vi } from 'vitest';
import type { ApprovalRequest } from '../../../../src/core/types.js';
import { InteractionController, type InteractionDeps } from '../../../../src/ui/interaction/interactionController.js';
import { interactionForSession } from '../../../../src/ui/interaction/types.js';
import { initialUIState, type UIState } from '../../../../src/ui/state.js';

function approval(id: string): ApprovalRequest {
  return {
    id,
    kind: 'command',
    title: 'Approve command?',
    detail: `run ${id}`,
    hosts: ['web-01'],
  };
}

function setup(titles: Record<string, string> = {}, sessionId = 'ses_a') {
  let state: UIState = { ...initialUIState(), sessionId };
  const setSessionAttention = vi.fn();
  const deps = {
    getState: () => state,
    update: (patch: Partial<UIState>) => {
      state = { ...state, ...patch };
    },
    setSessionAttention,
    sessionTitle: (id: string) => titles[id],
    notice: vi.fn(),
    error: vi.fn(),
    deleteHost: async () => {},
    deleteSession: async () => false,
    createGroup: vi.fn(),
    renameGroup: vi.fn(),
    deleteGroup: vi.fn(),
    saveHostForm: vi.fn(),
    isProjectHost: () => false,
    getPrivateKeys: () => [],
    setPrivateKeys: vi.fn(),
    isInitialized: () => false,
  } as unknown as InteractionDeps;
  return {
    controller: new InteractionController(deps),
    setSessionAttention,
    titles,
    setSession(id: string) {
      state = { ...state, sessionId: id };
    },
    get interaction() {
      return state.interaction;
    },
  };
}

describe('session-bound interactions', () => {
  it('keeps a background dialog pending and shows it only in its session', async () => {
    const harness = setup();
    harness.titles.ses_a = 'Fix nginx';

    const first = harness.controller.requestApproval(approval('a'), undefined, 'ses_a');
    expect(harness.setSessionAttention).toHaveBeenCalledWith('ses_a', true);
    expect(harness.interaction).toMatchObject({
      type: 'approval',
      sessionId: 'ses_a',
      sessionTitle: 'Fix nginx',
    });
    expect(interactionForSession(harness.interaction, 'ses_a')).toBe(harness.interaction);
    expect(interactionForSession(harness.interaction, 'ses_b')).toBeUndefined();

    harness.titles.ses_b = 'Rotate SSH keys';
    const second = harness.controller.requestApproval(approval('b'), undefined, 'ses_b');
    // The background approval marks its tab but never replaces the visible one.
    expect(harness.setSessionAttention).toHaveBeenCalledWith('ses_b', true);
    expect(harness.interaction).toMatchObject({
      type: 'approval',
      request: { id: 'a' },
    });

    harness.controller.respondApproval(true);
    await first;

    // A is resolved; B is still pending but hidden while A's session is active.
    expect(harness.setSessionAttention).toHaveBeenNthCalledWith(3, 'ses_a', false);
    expect(harness.interaction).toBeUndefined();

    harness.setSession('ses_b');
    harness.controller.syncActiveSession();
    expect(harness.interaction).toMatchObject({
      type: 'approval',
      sessionId: 'ses_b',
      sessionTitle: 'Rotate SSH keys',
    });

    harness.controller.respondApproval(false);
    await second;
    expect(harness.setSessionAttention).toHaveBeenLastCalledWith('ses_b', false);
  });

  it('answers for the task only when the request offers a grant', async () => {
    const harness = setup();
    const plain = harness.controller.requestApproval(approval('a'), undefined, 'ses_a');
    harness.controller.approveForTask();
    expect(harness.interaction).toBeDefined();
    harness.controller.respondApproval(true);
    expect(await plain).toEqual({ approved: true, source: 'user' });

    const offered = harness.controller.requestApproval({ ...approval('b'), taskGrant: ['x'] }, undefined, 'ses_a');
    harness.controller.approveForTask();
    expect(await offered).toEqual({ approved: true, source: 'user', forTask: true });
  });

  it('hides and restores a session dialog when switching tabs', async () => {
    const harness = setup();
    harness.titles.ses_a = 'Fix nginx';
    const pending = harness.controller.requestApproval(approval('a'), undefined, 'ses_a');

    harness.setSession('ses_b');
    harness.controller.syncActiveSession();
    expect(harness.interaction).toBeUndefined();

    harness.setSession('ses_a');
    harness.controller.syncActiveSession();
    expect(harness.interaction).toMatchObject({
      type: 'approval',
      sessionId: 'ses_a',
      sessionTitle: 'Fix nginx',
    });

    harness.controller.respondApproval(true);
    await pending;
  });

  it('shows a new interaction from the active session even when a background one waits', async () => {
    const harness = setup({ ses_a: 'Fix nginx', ses_b: 'Rotate keys' }, 'ses_b');
    const background = harness.controller.requestApproval(approval('a'), undefined, 'ses_a');
    expect(harness.interaction).toBeUndefined();

    const active = harness.controller.requestApproval(approval('b'), undefined, 'ses_b');
    expect(harness.interaction).toMatchObject({
      type: 'approval',
      request: { id: 'b' },
      sessionId: 'ses_b',
      sessionTitle: 'Rotate keys',
    });

    harness.controller.respondApproval(true);
    await active;
    expect(harness.interaction).toBeUndefined();

    harness.setSession('ses_a');
    harness.controller.syncActiveSession();
    expect(harness.interaction).toMatchObject({
      type: 'approval',
      request: { id: 'a' },
      sessionId: 'ses_a',
    });
    harness.controller.respondApproval(true);
    await background;
  });

  it('does not set attention for interactions without a session', () => {
    const harness = setup();
    void harness.controller.requestApproval(approval('global'));

    expect(harness.setSessionAttention).not.toHaveBeenCalled();
    expect(harness.interaction).toMatchObject({ type: 'approval', request: { id: 'global' } });
    expect(interactionForSession(harness.interaction, 'ses_other')).toBe(harness.interaction);
    if (harness.interaction?.type === 'approval') {
      expect(harness.interaction.sessionId).toBeUndefined();
      expect(harness.interaction.sessionTitle).toBeUndefined();
    }
  });
});
