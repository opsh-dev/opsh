import { describe, expect, it } from 'vitest';
import { migrateVersioned, type VersionedFormat } from '../../../src/util/formatVersion.js';

const v1: VersionedFormat = { name: 'widget file', current: 1 };

describe('migrateVersioned', () => {
  it('reads a missing version as 1 and strips the field', () => {
    expect(migrateVersioned({ a: 1 }, v1, '/w.yaml')).toEqual({ a: 1 });
    expect(migrateVersioned({ version: 1, a: 1 }, v1, '/w.yaml')).toEqual({ a: 1 });
  });

  it('leaves non-object documents for the schema to reject', () => {
    expect(migrateVersioned(null, v1, '/w.yaml')).toBeNull();
    expect(migrateVersioned([1], v1, '/w.yaml')).toEqual([1]);
  });

  it('refuses a newer version with an upgrade hint', () => {
    expect(() => migrateVersioned({ version: 2 }, v1, '/w.yaml')).toThrow(
      /\/w\.yaml is widget file version 2, but this opsh reads up to version 1\. Upgrade opsh/,
    );
  });

  it('refuses a malformed version', () => {
    for (const version of [0, -1, 1.5, '1']) {
      expect(() => migrateVersioned({ version }, v1, '/w.yaml')).toThrow(/version must be a positive integer/);
    }
  });

  it('runs every migration step in order', () => {
    const v3: VersionedFormat = {
      name: 'widget file',
      current: 3,
      migrations: [
        { from: 2, migrate: (doc) => ({ ...doc, steps: [...(doc.steps as string[]), '2→3'] }) },
        { from: 1, migrate: (doc) => ({ ...doc, steps: [...(doc.steps as string[]), '1→2'] }) },
      ],
    };
    expect(migrateVersioned({ steps: [] }, v3, '/w.yaml')).toEqual({ steps: ['1→2', '2→3'] });
    expect(migrateVersioned({ version: 2, steps: [] }, v3, '/w.yaml')).toEqual({ steps: ['2→3'] });
    expect(migrateVersioned({ version: 3, steps: [] }, v3, '/w.yaml')).toEqual({ steps: [] });
  });

  it('fails when a migration step is missing', () => {
    const gap: VersionedFormat = { name: 'widget file', current: 2 };
    expect(() => migrateVersioned({}, gap, '/w.yaml')).toThrow(/no migration for widget file version 1/);
  });
});
