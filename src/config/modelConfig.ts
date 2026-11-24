import fs from 'node:fs/promises';
import YAML from 'yaml';
import { UserError } from '../util/errors.js';
import { configPath, projectConfigPath } from '../util/paths.js';

export interface RemoveConfiguredModelResult {
  removed: boolean;
  file?: string;
  reason?: 'not-found' | 'project';
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

/**
 * Remove one entry from the user's `llm.models` list, preserving comments and
 * the rest of `config.yaml`. Project-local models are reported instead of
 * edited because `opsh.yaml` owns that array when it defines one.
 */
export async function removeModelFromConfig(
  id: string,
  cwd = process.cwd(),
): Promise<RemoveConfiguredModelResult> {
  const projectFile = projectConfigPath(cwd);
  try {
    const project = YAML.parse(await fs.readFile(projectFile, 'utf8')) as {
      llm?: { models?: unknown };
    } | null;
    const models = project?.llm?.models;
    if (
      Array.isArray(models) &&
      models.some(
        (model) =>
          typeof model === 'object' &&
          model !== null &&
          (model as { id?: unknown }).id === id,
      )
    ) {
      return { removed: false, reason: 'project', file: projectFile };
    }
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') {
      throw new UserError(`opsh: could not read ${projectFile}: ${(error as Error).message}`);
    }
  }

  const file = configPath();
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { removed: false, reason: 'not-found', file };
    throw new UserError(`opsh: could not read ${file}: ${(error as Error).message}`);
  }

  const doc = (() => {
    try {
      return YAML.parseDocument(text);
    } catch (error) {
      throw new UserError(`opsh: could not parse ${file}: ${(error as Error).message}`);
    }
  })();
  const models = doc.getIn(['llm', 'models']);
  if (!YAML.isSeq(models)) return { removed: false, reason: 'not-found', file };
  const index = models.items.findIndex(
    (item) => YAML.isMap(item) && item.get('id') === id,
  );
  if (index < 0) return { removed: false, reason: 'not-found', file };

  models.delete(index);
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, doc.toString(), { mode: 0o600 });
  await fs.rename(tmp, file);
  await fs.chmod(file, 0o600).catch(() => {});
  return { removed: true, file };
}
