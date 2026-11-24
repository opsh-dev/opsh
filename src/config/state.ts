import fs from 'node:fs/promises';
import path from 'node:path';
import { isEffortSetting, type EffortSetting } from '../llm/effort.js';
import { statePath } from '../util/paths.js';

export interface OpshState {
  activeModel?: string;
  /** Last reasoning effort selected for each model id. */
  effortByModel?: Record<string, EffortSetting>;
  /** Last confirmed TUI color theme. */
  theme?: string;
  /** Persisted sidebar width in columns. */
  sidebarWidth?: number;
  /** Persisted sidebar visibility. */
  sidebarHidden?: boolean;
}

/** Validate persisted state without trusting arbitrary JSON. */
export function parseState(raw: unknown): OpshState {
  if (!raw || typeof raw !== 'object') return {};
  const activeModel = (raw as { activeModel?: unknown }).activeModel;
  const effortRaw = (raw as { effortByModel?: unknown }).effortByModel;
  const theme = (raw as { theme?: unknown }).theme;
  const sidebarWidth = (raw as { sidebarWidth?: unknown }).sidebarWidth;
  const sidebarHidden = (raw as { sidebarHidden?: unknown }).sidebarHidden;
  const effortByModel: Record<string, EffortSetting> = {};

  if (effortRaw && typeof effortRaw === 'object' && !Array.isArray(effortRaw)) {
    for (const [id, value] of Object.entries(effortRaw)) {
      if (id && typeof value === 'string' && isEffortSetting(value)) {
        effortByModel[id] = value;
      }
    }
  }

  return {
    ...(typeof activeModel === 'string' && activeModel ? { activeModel } : {}),
    ...(Object.keys(effortByModel).length > 0 ? { effortByModel } : {}),
    ...(typeof theme === 'string' && theme ? { theme } : {}),
    ...(typeof sidebarWidth === 'number' && Number.isFinite(sidebarWidth) && sidebarWidth > 0
      ? { sidebarWidth: Math.round(sidebarWidth) }
      : {}),
    ...(typeof sidebarHidden === 'boolean' ? { sidebarHidden } : {}),
  };
}

export async function loadState(): Promise<OpshState> {
  try {
    return parseState(JSON.parse(await fs.readFile(statePath(), 'utf8')) as unknown);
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
