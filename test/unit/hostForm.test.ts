import { describe, expect, it } from 'vitest';
import { AppController, type HostFormValues, type Interaction } from '../../src/ui/AppController.js';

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
