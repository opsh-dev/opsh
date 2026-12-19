import { UserError } from './errors.js';

/** Upgrade a document from `from` to `from + 1`. Migrations run in memory only. */
export interface FormatMigration {
  from: number;
  migrate(doc: Record<string, unknown>): Record<string, unknown>;
}

/** A user-editable file format with a `version` field. */
export interface VersionedFormat {
  /** Human name used in errors, for example "config" or "hosts file". */
  name: string;
  /** The version this opsh writes and validates. */
  current: number;
  /** One step per older version, from 1 up to `current - 1`. */
  migrations?: readonly FormatMigration[];
}

/**
 * Check a parsed document's `version` and migrate it to `format.current`.
 *
 * A missing version means 1, the format every file had before versions were
 * required. A newer version than this opsh knows is refused instead of being
 * read as the current one. The returned document has `version` removed so
 * callers validate the body against the current schema.
 */
export function migrateVersioned(raw: unknown, format: VersionedFormat, file: string): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const { version: declared, ...body } = raw as Record<string, unknown>;
  const version = declared ?? 1;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new UserError(`opsh: invalid ${format.name} ${file}: version must be a positive integer`);
  }
  if (version > format.current) {
    throw new UserError(
      `opsh: ${file} is ${format.name} version ${version}, but this opsh reads up to version ${format.current}. Upgrade opsh with "opsh upgrade".`,
    );
  }
  let doc: Record<string, unknown> = body;
  for (let step = version; step < format.current; step += 1) {
    const migration = format.migrations?.find((candidate) => candidate.from === step);
    if (!migration) {
      throw new UserError(`opsh: no migration for ${format.name} version ${step} in ${file}`);
    }
    doc = migration.migrate(doc);
  }
  return doc;
}
