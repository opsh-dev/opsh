import { describe, expect, it } from 'vitest';
import { formActions } from '../../../src/ui/components/FormBody.js';
import type { Interaction } from '../../../src/ui/interaction/types.js';

describe('form dialog actions', () => {
  it('offers a destructive confirm with explicit cancel and delete keys', () => {
    const interaction: Interaction = {
      type: 'confirm',
      title: 'Delete host?',
      detail: '',
      action: 'delete-host',
      host: 'web-01',
    };
    expect(formActions(interaction)).toEqual({
      secondary: [expect.objectContaining({ label: 'cancel', key: 'n' })],
      primary: [expect.objectContaining({ label: 'delete', key: 'y', tone: 'danger' })],
    });
  });

  it('offers submit for secret and text prompts', () => {
    const secret: Interaction = {
      type: 'secret',
      title: 'Secret',
      label: 'Password',
      host: 'web-01',
      value: '',
    };
    expect(formActions(secret).primary?.[0]).toMatchObject({
      label: 'submit',
      key: 'Enter',
    });
    expect(formActions(secret).secondary?.[0]).toMatchObject({
      label: 'cancel',
      key: 'Esc',
    });
  });

  it('offers save for host and group forms', () => {
    const group: Interaction = {
      type: 'group-form',
      mode: 'create',
      title: 'New group',
      label: 'Name',
      value: '',
    };
    expect(formActions(group).primary?.[0]).toMatchObject({ label: 'save', key: 'Enter' });
    expect(formActions(group).secondary?.[0]).toMatchObject({ label: 'cancel', key: 'Esc' });
  });
});
