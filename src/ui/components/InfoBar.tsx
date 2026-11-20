import React from 'react';
import { useTheme } from './ThemeProvider.js';

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

/**
 * Permanent transparent status bar below the prompt. The left side shows live
 * task activity or `ready`; the right side carries the command-palette hint.
 * While a modal prompt owns the pane the bar is blank and its timer pauses.
 */
export function InfoBar(props: {
  running: boolean;
  hosts: number;
  armed: boolean;
  startedAt: number;
  width: number;
  /** True while an approval or other modal prompt is open. */
  paused: boolean;
  /** Dim the bar while a floating menu owns the foreground. */
  opacity?: number;
}): React.ReactNode {
  const theme = useTheme();
  const [now, setNow] = React.useState(() => Date.now());
  const pausedMs = React.useRef(0);
  const pauseStartedAt = React.useRef<number | null>(null);

  React.useEffect(() => {
    if (!props.running) {
      pausedMs.current = 0;
      pauseStartedAt.current = null;
      return;
    }
    if (props.paused) {
      if (pauseStartedAt.current === null) pauseStartedAt.current = Date.now();
      return;
    }
    if (pauseStartedAt.current !== null) {
      pausedMs.current += Date.now() - pauseStartedAt.current;
      pauseStartedAt.current = null;
    }
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, [props.running, props.paused]);

  if (props.paused) {
    // Keep the row so the layout does not jump while the prompt is hidden.
    return <box width={props.width} height={1} flexShrink={0} opacity={props.opacity} />;
  }

  const paletteHint =
    props.width >= 48 ? 'Ctrl+P commands' : props.width >= 32 ? 'Ctrl+P' : '';
  const hintWidth = paletteHint.length > 0 ? paletteHint.length + 1 : 0;
  const leftWidth = Math.max(1, props.width - 2 - hintWidth);

  let left = 'ready';
  let leftColor = theme.faint;
  if (props.running) {
    const frame = SPINNER_FRAMES[Math.floor(now / 100) % SPINNER_FRAMES.length] ?? '⠋';
    const elapsed = Math.max(0, now - props.startedAt - pausedMs.current);
    const seconds = Math.floor(elapsed / 1000);
    const hostLabel = `${props.hosts} host${props.hosts === 1 ? '' : 's'}`;
    const full = props.armed
      ? `${frame} running ${seconds}s · ${hostLabel} · Esc again to cancel`
      : `${frame} running ${seconds}s · ${hostLabel} · Esc to cancel`;
    const medium = props.armed
      ? `${frame} ${seconds}s · Esc again to cancel`
      : `${frame} ${seconds}s · Esc to cancel`;
    const compact = props.armed ? `${frame} Esc again` : `${frame} ${seconds}s`;
    left = full.length <= leftWidth ? full : medium.length <= leftWidth ? medium : compact;
    leftColor = props.armed ? theme.warning : theme.faint;
  }

  return (
    <box
      width={props.width}
      height={1}
      flexShrink={0}
      paddingX={1}
      opacity={props.opacity}
    >
      <box flexDirection="row" width="100%" justifyContent="space-between">
        <box flexGrow={1} flexShrink={1} minWidth={0}>
          <text selectable={false} fg={leftColor} wrapMode="none" truncate>
            {left}
          </text>
        </box>
        {paletteHint ? (
          <box flexShrink={0}>
            <text selectable={false} wrapMode="none">
              <span fg={theme.text}>Ctrl+P</span>
              {paletteHint.length > 'Ctrl+P'.length ? (
                <span fg={theme.faint}> commands</span>
              ) : null}
            </text>
          </box>
        ) : null}
      </box>
    </box>
  );
}
