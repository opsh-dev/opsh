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
  /** Saved session ids whose tabs are closed but whose files remain. */
  hiddenSessions?: string[];
  /** Session ids currently in the tab row, in order. */
  openSessions?: string[];
}

/** Validate persisted state without trusting arbitrary JSON. */
export function parseState(raw: unknown): OpshState {
  if (!raw || typeof raw !== 'object') return {};
  const activeModel = (raw as { activeModel?: unknown }).activeModel;
  const effortRaw = (raw as { effortByModel?: unknown }).effortByModel;
  const theme = (raw as { theme?: unknown }).theme;
  const sidebarWidth = (raw as { sidebarWidth?: unknown }).sidebarWidth;
  const sidebarHidden = (raw as { sidebarHidden?: unknown }).sidebarHidden;
  const hiddenRaw = (raw as { hiddenSessions?: unknown }).hiddenSessions;
  const openRaw = (raw as { openSessions?: unknown }).openSessions;
  const effortByModel: Record<string, EffortSetting> = {};
  const hiddenSessions = Array.isArray(hiddenRaw)
    ? hiddenRaw.filter((value): value is string => typeof value === 'string' && /^ses_[A-Za-z0-9_-]+$/.test(value)).slice(0, 1_000)
    : [];
  const openSessions = Array.isArray(openRaw)
    ? [...new Set(openRaw.filter(
        (value): value is string =>
          typeof value === 'string' && /^ses_[A-Za-z0-9_-]+$/.test(value),
      ))].slice(0, 1_000)
    : undefined;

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
    ...(hiddenSessions.length > 0 ? { hiddenSessions } : {}),
    ...(openSessions !== undefined ? { openSessions } : {}),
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
