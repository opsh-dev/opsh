import React from 'react';
import { useTheme } from './ThemeProvider.js';

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

/**
 * Permanent transparent status bar below the prompt. The left side shows live
 * task activity or `∴ Ready`; the right side carries the command-palette hint.
 * While a modal prompt owns the pane the bar is blank.
 */
export function InfoBar(props: {
  running: boolean;
  armed: boolean;
  width: number;
  /** True while an approval or other modal prompt is open. */
  paused: boolean;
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

  const paletteHint =
    props.width >= 48 ? 'Ctrl+P commands' : props.width >= 32 ? 'Ctrl+P' : '';
  const hintWidth = paletteHint.length > 0 ? paletteHint.length + 1 : 0;
  const leftWidth = Math.max(1, props.width - 2 - hintWidth);

  let left = '∴ Ready';
  let leftColor = theme.faint;
  if (props.running) {
    const frame = SPINNER_FRAMES[tick % SPINNER_FRAMES.length] ?? '⠋';
    const full = props.armed
      ? `${frame} Esc again to cancel`
      : `${frame} Esc to cancel`;
    const compact = props.armed ? `${frame} Esc again` : `${frame} Esc`;
    left = full.length <= leftWidth ? full : compact;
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
