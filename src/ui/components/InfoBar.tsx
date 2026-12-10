import React from 'react';
import { BREAKPOINTS, GLYPHS, KEY_LABELS, SPACING, SPINNER_FRAMES } from '../design.js';
import { formatContextUsage } from '../format.js';
import { runningColor } from '../theme.js';
import { shortenHomePath } from '../../util/paths.js';
import { useTheme } from './ThemeProvider.js';

/**
 * Permanent transparent status bar below the prompt. The left side shows live
 * task activity, or the launch workspace while the session is idle; the right
 * side carries compact usage and the command-palette hint. While a modal prompt
 * owns the pane the bar is blank.
 */
export function InfoBar(props: {
  running: boolean;
  armed: boolean;
  width: number;
  /** Latest prompt-context tokens for this session. */
  contextTokens: number;
  /** Model context window; 0 when unknown. */
  contextWindow: number;
  /** True while an approval or other modal prompt is open. */
  paused: boolean;
  /** Launch workspace shown while the session is idle. */
  workspace?: string;
  /** Dim the bar while a floating menu owns the foreground. */
  opacity?: number;
}): React.ReactNode {
  const theme = useTheme();
  const [tick, setTick] = React.useState(0);

  React.useEffect(() => {
    if (!props.running || props.paused) return;
    const timer = setInterval(() => setTick((value) => value + 1), 100);
    return () => clearInterval(timer);
  }, [props.running, props.paused]);

  if (props.paused) {
    // Keep the row so the layout does not jump while the prompt is hidden.
    return <box width={props.width} height={1} flexShrink={0} opacity={props.opacity} />;
  }

  const usageText =
    props.width >= BREAKPOINTS.usage
      ? formatContextUsage(props.contextTokens, props.contextWindow)
      : '';
  const paletteHint =
    props.width >= BREAKPOINTS.compact
      ? `${KEY_LABELS.ctrlP} commands`
      : props.width >= BREAKPOINTS.paletteHint
        ? KEY_LABELS.ctrlP
        : '';
  const rightWidth =
    usageText.length + paletteHint.length + (usageText && paletteHint ? 3 : 0);
  const leftWidth = Math.max(1, props.width - 2 - rightWidth);

  let left = props.workspace ? shortenHomePath(props.workspace) : `${GLYPHS.ready} Ready`;
  let leftColor = theme.text.faint;
  if (props.running) {
    const frame = SPINNER_FRAMES[tick % SPINNER_FRAMES.length] ?? SPINNER_FRAMES[0];
    const full = props.armed
      ? `${frame} ${KEY_LABELS.escape} again to cancel`
      : `${frame} ${KEY_LABELS.escape} to cancel`;
    const compact = props.armed ? `${frame} ${KEY_LABELS.escape} again` : `${frame} ${KEY_LABELS.escape}`;
    left = full.length <= leftWidth ? full : compact;
    leftColor = props.armed ? theme.text.feedback.warning.base : runningColor(theme);
  }

  return (
    <box
      width={props.width}
      height={1}
      flexShrink={0}
      paddingX={SPACING.xs}
      justifyContent="center"
      opacity={props.opacity}
    >
      <box flexDirection="row" width="100%" alignItems="center" justifyContent="space-between">
        <box flexGrow={1} flexShrink={1} minWidth={0}>
          <text selectable={false} fg={leftColor} wrapMode="none" truncate>
            {left}
          </text>
        </box>
        {usageText || paletteHint ? (
          <box flexShrink={0}>
            <text selectable={false} wrapMode="none">
              {usageText ? <span fg={theme.text.muted}>{usageText}</span> : null}
              {usageText && paletteHint ? <span fg={theme.text.faint}>{GLYPHS.separator}</span> : null}
              {paletteHint ? (
                <>
                  <span fg={theme.text.base}>{KEY_LABELS.ctrlP}</span>
                  {paletteHint.length > KEY_LABELS.ctrlP.length ? (
                    <span fg={theme.text.faint}> commands</span>
                  ) : null}
                </>
              ) : null}
            </text>
          </box>
        ) : null}
      </box>
    </box>
  );
}
