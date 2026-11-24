import React from 'react';
import type { HostView } from '../../core/types.js';
import { GLYPHS } from '../design.js';
import { hostStatusStyle } from '../hosts/hostStatus.js';
import { riskColor, toneColor } from '../theme.js';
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

/** Tone badge for notices, status rows, and command results. */
export function ToneBadge(props: {
  tone: string | undefined;
  label: string;
}): React.ReactNode {
  const theme = useTheme();
  return (
    <text fg={toneColor(theme, props.tone)} attributes={textAttributes({ bold: true })}>
      {props.label}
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

/** Colored status glyph with a stable single-cell shape. */
export function StatusGlyph(props: {
  status: 'connected' | 'connecting' | 'reconnecting' | 'idle' | 'error' | 'blocked' | 'timeout';
  color: string;
}): React.ReactNode {
  const glyph =
    props.status === 'connected'
      ? GLYPHS.connected
      : props.status === 'connecting'
        ? GLYPHS.connecting
        : props.status === 'reconnecting'
          ? GLYPHS.reconnecting
          : props.status === 'error'
            ? GLYPHS.failed
            : props.status === 'blocked'
              ? GLYPHS.blocked
              : props.status === 'timeout'
                ? GLYPHS.timeout
                : GLYPHS.idle;
  return <span fg={props.color}>{glyph}</span>;
}
