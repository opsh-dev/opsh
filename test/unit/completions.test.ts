import { describe, expect, it } from 'vitest';
import { completionChoices } from '../../src/ui/completions.js';
import { PALETTE_COMMANDS } from '../../src/ui/AppController.js';
import { host } from './fixtures.js';

const views = [
  { host: host('web-01', { tags: ['web', 'prod'], group: 'eu-west' }), status: 'connected' as const, attempt: 0 },
  { host: host('db-01', { tags: ['db', 'prod'], group: 'eu-west' }), status: 'disconnected' as const, attempt: 0 },
];

describe('argument completion choices', () => {
  const choices = completionChoices(views, ['local', 'cloud']);

  it('lists the approval policies', () => {
    expect(choices['/policy']?.values.map((choice) => choice.value)).toEqual([
      'read-only',
      'strict',
      'balanced',
      'trusted',
      'yolo',
    ]);
  });

  it('lists configured model ids', () => {
    expect(choices['/model']?.values.map((choice) => choice.value)).toEqual(['local', 'cloud']);
  });

  it('lists hosts and all for connection commands', () => {
    expect(choices['/connect']?.values.map((choice) => choice.value)).toEqual([
      'all',
      'web-01',
      'db-01',
    ]);
    expect(choices['/disconnect']?.values.map((choice) => choice.value)).toEqual([
      'all',
      'web-01',
      'db-01',
    ]);
    expect(choices['/reconnect']?.values.map((choice) => choice.value)).toEqual(['web-01', 'db-01']);
  });

  it('includes tags and groups for targets', () => {
    expect(choices['/target']?.values.map((choice) => choice.value)).toEqual([
      'all',
      'web-01',
      'db-01',
      'tag:web',
      'tag:prod',
      'tag:db',
      'group:eu-west',
    ]);
  });

  it('lists reasoning effort choices', () => {
    expect(choices['/effort']?.values.map((choice) => choice.value)).toEqual([
      'default',
      'low',
      'medium',
      'high',
    ]);
  });

  it('marks every command with argument choices as taking an argument', () => {
    for (const command of Object.keys(choices)) {
      const entry = PALETTE_COMMANDS.find((candidate) => candidate.command === command);
      expect(entry, command).toBeDefined();
      expect(entry?.needsArg, command).toBe(true);
    }
  });

  it('marks all as exclusive for target and connection commands', () => {
    expect(choices['/target']?.exclusiveValues).toEqual(['all']);
    expect(choices['/connect']?.exclusiveValues).toEqual(['all']);
    expect(choices['/disconnect']?.exclusiveValues).toEqual(['all']);
  });
});
