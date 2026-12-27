import { describe, expect, it, vi } from 'vitest';
import type { HostFormValues } from '../../../../src/ui/hosts/hostForm.js';
import {
  InteractionController,
  type InteractionDeps,
} from '../../../../src/ui/interaction/interactionController.js';
import { initialUIState, type UIState } from '../../../../src/ui/state.js';

function values(overrides: Partial<HostFormValues> = {}): HostFormValues {
  return {
    name: 'web-01',
    address: '10.0.0.10',
    port: '22',
    user: 'ops',
    auth: 'agent',
    keyPath: '',
    platform: 'linux',
    shell: 'sh',
    allowCommands: '',
    tags: '',
    group: '',
    proxyJump: '',
    proxyCommand: '',
    hostKeyAlias: '',
    ...overrides,
  };
}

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
    isProjectHost: () => false,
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

describe('host form mouse choices', () => {
  it('chooses an auth method and pre-fills the first key path', () => {
    const harness = setup();
    harness.controller.enqueueInteraction({
      type: 'host-form',
      mode: 'add',
      values: values(),
      fieldIndex: 4,
      keyOptions: ['/home/ops/.ssh/id_ed25519'],
    });
    harness.controller.hostFormChooseChoice('key');
    expect(harness.interaction).toMatchObject({
      type: 'host-form',
      values: {
        auth: 'key',
        keyPath: '/home/ops/.ssh/id_ed25519',
      },
    });
  });

  it('chooses a platform and a shell directly', () => {
    const harness = setup();
    harness.controller.enqueueInteraction({
      type: 'host-form',
      mode: 'add',
      values: values({ auth: 'key' }),
      fieldIndex: 6,
    });
    harness.controller.hostFormChooseChoice('darwin');
    expect(harness.interaction).toMatchObject({
      type: 'host-form',
      values: { platform: 'darwin' },
    });

    harness.controller.hostFormFocus(7);
    harness.controller.hostFormChooseChoice('bash');
    expect(harness.interaction).toMatchObject({
      type: 'host-form',
      values: { shell: 'bash' },
    });
  });
});
