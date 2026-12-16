import React from 'react';
import type { HostView } from '../../core/types.js';
import { hostStatusStyle } from '../hosts/hostStatus.js';
import { riskColor } from '../theme.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

/** Compact operational risk label used by tool headers and approvals. */
export function RiskBadge(props: {
  risk: string | undefined;
  /** Render an empty string when no risk is known. */
  empty?: string;
}): React.ReactNode {
  const theme = useTheme();
  if (!props.risk) return props.empty ? <text fg={theme.text.faint}>{props.empty}</text> : null;
  return (
    <text fg={riskColor(theme, props.risk)} attributes={textAttributes({ bold: true })}>
      {props.risk}
    </text>
  );
}

/** Colored host-state glyph used beside host names in pickers. */
export function HostStatusGlyph(props: {
  status?: HostView['status'];
}): React.ReactNode {
  const theme = useTheme();
  if (!props.status) return null;
  const style = hostStatusStyle(theme, props.status);
  return <span fg={style.color}>{style.icon}</span>;
}
