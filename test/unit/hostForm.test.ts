import { describe, expect, it } from 'vitest';
import { AppController } from '../../src/ui/AppController.js';
import {
  hostFormFields,
  type HostFormValues,
  type Interaction,
} from '../../src/ui/types.js';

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
    controller.openHostForm('add');
    for (let index = 0; index < 4; index++) controller.hostFormNext(1);

    expect(hostForm(controller).fieldIndex).toBe(4);
    expect(values(controller).auth).toBe('agent');
    expect(controller.hostFormCycleAuth(1)).toBe(true);
    expect(values(controller).auth).toBe('key');

    controller.hostFormCycleAuth(1);
    controller.hostFormCycleAuth(1);
    expect(values(controller).auth).toBe('keyboard-interactive');

    controller.hostFormInsert('x');
    controller.hostFormBackspace();
    controller.hostFormDelete();
    expect(values(controller).auth).toBe('keyboard-interactive');

    controller.hostFormCycleAuth(1);
    expect(values(controller).auth).toBe('agent');
    controller.hostFormCycleAuth(-1);
    expect(values(controller).auth).toBe('keyboard-interactive');
  });

  it('does not cycle auth while another field is focused', () => {
    const controller = new AppController();
    controller.openHostForm('add');

    expect(controller.hostFormCycleAuth(1)).toBe(false);
    expect(values(controller).auth).toBe('agent');
  });

  it('shows key path only for key auth', () => {
    expect(hostFormFields('agent')).not.toContain('keyPath');
    expect(hostFormFields('password')).not.toContain('keyPath');
    expect(hostFormFields('keyboard-interactive')).not.toContain('keyPath');
    expect(hostFormFields('key')).toContain('keyPath');
  });

  it('skips key path in navigation unless key auth is selected', () => {
    const controller = new AppController();
    controller.openHostForm('add');
    for (let index = 0; index < 4; index++) controller.hostFormNext(1);

    expect(hostForm(controller).fieldIndex).toBe(4);
    expect(values(controller).auth).toBe('agent');
    controller.hostFormCycleAuth(1);
    expect(values(controller).auth).toBe('key');

    controller.hostFormNext(1);
    expect(hostForm(controller).fieldIndex).toBe(5);
    controller.hostFormInsert('~/.ssh/id');
    expect(values(controller).keyPath).toBe('~/.ssh/id');

    controller.hostFormNext(-1);
    controller.hostFormCycleAuth(1);
    expect(values(controller).auth).toBe('password');

    controller.hostFormNext(1);
    expect(hostForm(controller).fieldIndex).toBe(5);
    controller.hostFormInsert('web,prod');
    expect(values(controller).tags).toBe('web,prod');
    expect(values(controller).keyPath).toBe('~/.ssh/id');
  });

  it('inserts and deletes at the field cursor', () => {
    const controller = new AppController();
    controller.openHostForm('add');

    controller.hostFormInsert('web');
    expect(values(controller).name).toBe('web');
    expect(hostForm(controller).cursor).toBe(3);

    controller.hostFormMoveCursor(-1);
    expect(hostForm(controller).cursor).toBe(2);

    controller.hostFormInsert('X');
    expect(values(controller).name).toBe('weXb');

    controller.hostFormBackspace();
    expect(values(controller).name).toBe('web');

    controller.hostFormDelete();
    expect(values(controller).name).toBe('we');

    controller.hostFormSetCursor(0);
    controller.hostFormInsert('Z');
    expect(values(controller).name).toBe('Zwe');
  });

  it('moves between fields and places the cursor at the end', () => {
    const controller = new AppController();
    controller.openHostForm('add');
    controller.hostFormInsert('web');

    controller.hostFormNext(1);
    expect(hostForm(controller).fieldIndex).toBe(1);
    expect(hostForm(controller).cursor).toBe(0);

    controller.hostFormInsert('10.0.0.1');
    expect(values(controller).address).toBe('10.0.0.1');
    expect(hostForm(controller).cursor).toBe(8);

    controller.hostFormNext(-1);
    expect(hostForm(controller).fieldIndex).toBe(0);
    expect(hostForm(controller).cursor).toBe(3);

    controller.hostFormNext(-1);
    expect(hostForm(controller).fieldIndex).toBe(0);
  });
});
