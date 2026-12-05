import type { UIState } from '../state.js';

/** Snapshot the launch welcome needs; kept free of controllers and renderers. */
export interface WelcomeInfo {
  /** Display name of the selected model, when one is configured. */
  modelLabel?: string;
  hostCount: number;
  targetCount: number;
}

/**
 * `modelDisplay()` formats a model as `label · provider/model`. The welcome
 * only needs the label; the provider and raw model id add noise and make the
 * line overflow narrow terminals.
 */
function shortModelLabel(label: string): string {
  const separator = label.indexOf(' · ');
  return separator > 0 ? label.slice(0, separator) : label;
}

export function welcomeInfo(
  state: Pick<UIState, 'modelId' | 'modelLabel' | 'hosts' | 'targetHosts'>,
): WelcomeInfo {
  return {
    ...(state.modelId ? { modelLabel: shortModelLabel(state.modelLabel) } : {}),
    hostCount: state.hosts.length,
    targetCount: state.targetHosts.length,
  };
}
