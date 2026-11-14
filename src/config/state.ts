import fs from 'node:fs/promises';
import path from 'node:path';
import { statePath } from './paths.js';

export interface OpshState {
  activeModel?: string;
}

export async function loadState(): Promise<OpshState> {
  try {
    const raw = JSON.parse(await fs.readFile(statePath(), 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object') return {};
    const activeModel = (raw as { activeModel?: unknown }).activeModel;
    return typeof activeModel === 'string' && activeModel ? { activeModel } : {};
  } catch {
    return {};
  }
}

export async function saveState(state: OpshState): Promise<void> {
  const file = statePath();
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(tmp, file);
}
