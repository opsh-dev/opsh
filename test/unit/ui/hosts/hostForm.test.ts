import { describe, expect, it } from 'vitest';
import { AppController } from '../../../../src/ui/AppController.js';
import { hostFormFields, type HostFormValues } from '../../../../src/ui/hosts/hostForm.js';
import type { Interaction } from '../../../../src/ui/interaction/types.js';

function hostForm(controller: AppController): Extract<Interaction, { type: 'host-form' }> {
  const interaction = controller.getSnapshot().interaction;
  if (!interaction || interaction.type !== 'host-form') {
    throw new Error('expected an active host form');
  }
  return interaction;
}

function values(controller: AppController): HostFormValues {
  return hostForm(controller).values;
}

describe('host form editing', () => {
  it('cycles auth methods without typing', () => {
    const controller = new AppController();
    controller.dialogs.openHostForm('add');
    for (let index = 0; index < 4; index++) controller.dialogs.hostFormNext(1);

    expect(hostForm(controller).fieldIndex).toBe(4);
    expect(values(controller).auth).toBe('agent');
    expect(controller.dialogs.hostFormCycleChoice(1)).toBe(true);
    expect(values(controller).auth).toBe('key');

    controller.dialogs.hostFormCycleChoice(1);
    controller.dialogs.hostFormCycleChoice(1);
    expect(values(controller).auth).toBe('keyboard-interactive');

    controller.dialogs.hostFormSetValue('x');
    expect(values(controller).auth).toBe('keyboard-interactive');

    controller.dialogs.hostFormCycleChoice(1);
    expect(values(controller).auth).toBe('agent');
    controller.dialogs.hostFormCycleChoice(-1);
    expect(values(controller).auth).toBe('keyboard-interactive');
  });

  it('does not cycle auth while another field is focused', () => {
    const controller = new AppController();
    controller.dialogs.openHostForm('add');

    expect(controller.dialogs.hostFormCycleChoice(1)).toBe(false);
    expect(values(controller).auth).toBe('agent');
  });

  it('shows key path only for key auth', () => {
    expect(hostFormFields('agent')).not.toContain('keyPath');
    expect(hostFormFields('password')).not.toContain('keyPath');
    expect(hostFormFields('keyboard-interactive')).not.toContain('keyPath');
    expect(hostFormFields('key')).toContain('keyPath');
  });

  it('shows the vendor command allowlist only for vendor platforms', () => {
    expect(hostFormFields('agent', 'auto')).not.toContain('allowCommands');
    expect(hostFormFields('agent', 'linux')).not.toContain('allowCommands');
    expect(hostFormFields('agent', 'windows')).not.toContain('allowCommands');
    expect(hostFormFields('agent', 'ios')).toContain('allowCommands');
    expect(hostFormFields('agent', 'junos')).toContain('allowCommands');
    expect(hostFormFields('agent', 'generic')).toContain('allowCommands');
  });

  it('hides the shell while auto-detection is selected', () => {
    expect(hostFormFields('agent', 'auto')).not.toContain('shell');
    expect(hostFormFields('agent', 'linux')).toContain('shell');
  });

  it('cycles platforms and follows the platform default shell', () => {
    const controller = new AppController();
    controller.dialogs.openHostForm('add');
    for (let index = 0; index < 5; index++) controller.dialogs.hostFormNext(1);
    expect(hostFormFields(values(controller).auth, values(controller).platform)[hostForm(controller).fieldIndex]).toBe('platform');
    expect(values(controller).platform).toBe('auto');

    controller.dialogs.hostFormCycleChoice(1); // linux
    controller.dialogs.hostFormCycleChoice(1); // darwin
    controller.dialogs.hostFormCycleChoice(1); // freebsd
    controller.dialogs.hostFormCycleChoice(1); // windows
    expect(values(controller).platform).toBe('windows');
    expect(values(controller).shell).toBe('powershell');

    controller.dialogs.hostFormNext(1);
    expect(hostFormFields(values(controller).auth, values(controller).platform)[hostForm(controller).fieldIndex]).toBe('shell');
    controller.dialogs.hostFormCycleChoice(1);
    expect(values(controller).shell).not.toBe('powershell');
  });

  it('skips key path in navigation unless key auth is selected', () => {
    const controller = new AppController();
    controller.dialogs.openHostForm('add');
    for (let index = 0; index < 4; index++) controller.dialogs.hostFormNext(1);

    expect(hostForm(controller).fieldIndex).toBe(4);
    expect(values(controller).auth).toBe('agent');
    controller.dialogs.hostFormCycleChoice(1);
    expect(values(controller).auth).toBe('key');

    controller.dialogs.hostFormNext(1);
    expect(hostForm(controller).fieldIndex).toBe(5);
    controller.dialogs.hostFormSetValue('~/.ssh/id');
    expect(values(controller).keyPath).toBe('~/.ssh/id');

    controller.dialogs.hostFormNext(-1);
    controller.dialogs.hostFormCycleChoice(1);
    expect(values(controller).auth).toBe('password');

    for (let index = 0; index < 2; index++) controller.dialogs.hostFormNext(1);
    expect(hostForm(controller).fieldIndex).toBe(6);
    controller.dialogs.hostFormSetValue('web,prod');
    expect(values(controller).tags).toBe('web,prod');
    expect(values(controller).keyPath).toBe('~/.ssh/id');
  });

  it('sets field values from native inputs', () => {
    const controller = new AppController();
    controller.dialogs.openHostForm('add');

    controller.dialogs.hostFormSetValue('web');
    expect(values(controller).name).toBe('web');

    controller.dialogs.hostFormNext(1);
    controller.dialogs.hostFormSetValue('10.0.0.1');
    expect(values(controller).address).toBe('10.0.0.1');

    controller.dialogs.hostFormNext(-1);
    expect(hostForm(controller).fieldIndex).toBe(0);
    expect(values(controller).name).toBe('web');
  });
});
