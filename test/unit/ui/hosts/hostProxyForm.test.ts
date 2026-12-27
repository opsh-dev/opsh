import { describe, expect, it, vi } from 'vitest';
import type { HostConfig } from '../../../../src/config/types.js';
import { HostController, type HostControllerDeps } from '../../../../src/ui/hosts/hostController.js';
import type { HostFormValues } from '../../../../src/ui/hosts/hostForm.js';
import {
  InteractionController,
  type InteractionDeps,
} from '../../../../src/ui/interaction/interactionController.js';
import { initialUIState, type UIState } from '../../../../src/ui/state.js';

const values: HostFormValues = {
  name: 'web',
  address: '10.0.0.1',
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
  proxyCommand: ' nc %h %p ',
  hostKeyAlias: 'web-key',
};

function setup() {
  const hosts: HostConfig[] = [];
  const error = vi.fn();
  const controller = new HostController({
    hosts: () => hosts,
    manager: () => ({ addHost: vi.fn() }),
    projectHostNames: () => new Set(),
    persistHosts: async () => {},
    syncHosts: vi.fn(),
    recomputeTarget: vi.fn(),
    notice: vi.fn(),
    error,
  } as unknown as HostControllerDeps);
  return { controller, hosts, error };
}

describe('host form proxy fields', () => {
  it('saves the proxy command and host key alias', () => {
    const { controller, hosts } = setup();
    controller.saveHostForm('add', undefined, values);
    expect(hosts[0]).toMatchObject({ proxyCommand: 'nc %h %p', hostKeyAlias: 'web-key' });
  });

  it.each([{ proxyJump: 'gw' }, { hostKeyAlias: 'a b' }])('refuses %j', (patch) => {
    const { controller, hosts, error } = setup();
    controller.saveHostForm('add', undefined, { ...values, ...patch });
    expect(hosts).toEqual([]);
    expect(error).toHaveBeenCalledOnce();
  });

  it('keeps both fields when an existing host is edited', () => {
    const { controller, hosts } = setup();
    controller.saveHostForm('add', undefined, values);
    let state: UIState = {
      ...initialUIState(),
      hosts: [{ host: hosts[0]!, status: 'disconnected', attempt: 0 }],
    };
    const dialogs = new InteractionController({
      getState: () => state,
      update: (patch: Partial<UIState>) => {
        state = { ...state, ...patch };
      },
      isProjectHost: () => false,
      getPrivateKeys: () => [],
      isInitialized: () => false,
      setSessionAttention: vi.fn(),
      error: vi.fn(),
    } as unknown as InteractionDeps);
    dialogs.openHostForm('edit', { host: 'web' });
    expect(state.interaction).toMatchObject({
      type: 'host-form',
      originalName: 'web',
      values: { proxyCommand: 'nc %h %p', hostKeyAlias: 'web-key' },
    });
  });
});
