import React from 'react';
import { useTheme } from './ThemeProvider.js';

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

/** One-row live activity strip between the transcript and the prompt. */
export function ActivityBar(props: {
  hosts: number;
  armed: boolean;
  startedAt: number;
  width: number;
}): React.ReactNode {
  const theme = useTheme();
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, []);
  const frame = SPINNER_FRAMES[Math.floor(now / 100) % SPINNER_FRAMES.length] ?? '⠋';
  const seconds = Math.max(0, Math.floor((now - props.startedAt) / 1000));
  const hostLabel = `${props.hosts} host${props.hosts === 1 ? '' : 's'}`;
  const full = props.armed
    ? `${frame} running ${seconds}s · ${hostLabel} · Esc again to cancel`
    : `${frame} running ${seconds}s · ${hostLabel} · Esc to cancel`;
  const medium = props.armed
    ? `${frame} ${seconds}s · Esc again to cancel`
    : `${frame} ${seconds}s · Esc to cancel`;
  const compact = props.armed ? `${frame} Esc again` : `${frame} ${seconds}s`;
  const shown = full.length <= props.width ? full : medium.length <= props.width ? medium : compact;

  return (
    <box
      width={props.width}
      height={1}
      flexShrink={0}
      paddingX={1}
      backgroundColor={theme.panel}
    >
      <text
        selectable={false}
        fg={props.armed ? theme.warning : theme.faint}
        wrapMode="none"
        truncate
      >
        {shown}
      </text>
    </box>
  );
}
