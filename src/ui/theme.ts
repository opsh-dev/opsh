/**
 * UI palette. The values follow opencode's dark theme: a warm primary accent,
 * a narrow set of semantic colors, and muted grays for everything secondary.
 * Ink/chalk degrade these hex values on terminals without truecolor support.
 */
export const theme = {
  background: '#0a0a0a',
  panel: '#181818',
  text: '#eeeeee',
  muted: '#808080',
  faint: '#606060',
  border: '#3c3c3c',
  accent: '#fab283',
  info: '#5c9cf5',
  purple: '#9d7cd8',
  success: '#7fd88f',
  warning: '#f5a742',
  error: '#e06c75',
  yellow: '#e5c07b',
} as const;

/** Approval policy colors. The policy is a safety state, so it stays semantic. */
export function policyColor(policy: string): string {
  if (policy === 'read-only') return theme.muted;
  if (policy === 'strict') return theme.success;
  if (policy === 'balanced') return theme.accent;
  if (policy === 'trusted') return theme.warning;
  if (policy === 'yolo') return theme.error;
  return theme.text;
}

/** Risk badge colors used by tool lines and approvals. */
export function riskColor(risk: string | undefined): string {
  if (risk === 'destructive') return theme.error;
  if (risk === 'modifying') return theme.warning;
  return theme.muted;
}
