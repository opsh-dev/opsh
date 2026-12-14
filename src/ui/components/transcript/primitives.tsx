import React from 'react';
import type { SyntaxStyle } from '@opentui/core';
import { SPACING } from '../../design.js';
import type { ToolGroup } from '../../transcript/blocks.js';
import { groupTone } from '../../transcript/toolGroup.js';
import type { useTheme } from '../ThemeProvider.js';

export function railColor(theme: ReturnType<typeof useTheme>, group: ToolGroup): string {
  const tone = groupTone(group.outputs, group.tool.ok);
  if (tone === 'error') return theme.text.feedback.error.base;
  if (tone === 'warning') return theme.text.feedback.warning.base;
  if (tone === 'success') return theme.text.feedback.success.base;
  return theme.text.faint;
}

/** Subtle alternating surface so adjacent host outputs are easy to scan. */
export function hostSurface(theme: ReturnType<typeof useTheme>, host: string): string {
  let hash = 0;
  for (const char of host) hash = (hash + char.codePointAt(0)!) % 2;
  return hash === 0 ? theme.background.raised.base : theme.background.raised.high;
}

export function Rail(props: {
  color: string;
  children: React.ReactNode;
  pad?: number;
  background?: string;
  onMouseOver?: () => void;
  onMouseOut?: () => void;
}): React.ReactNode {
  return (
    <box
      border={['left']}
      borderColor={props.color}
      backgroundColor={props.background}
      paddingLeft={props.pad ?? SPACING.xs}
      flexDirection="column"
      onMouseOver={props.onMouseOver}
      onMouseOut={props.onMouseOut}
    >
      {props.children}
    </box>
  );
}

export function Markdown(props: {
  content: string;
  syntaxStyle: SyntaxStyle;
  streaming?: boolean;
}): React.ReactNode {
  return (
    <markdown
      content={props.content}
      syntaxStyle={props.syntaxStyle}
      streaming={props.streaming}
      conceal
    />
  );
}

export function useActiveTicker(active: boolean): void {
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setTick((tick) => tick + 1), 120);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [active]);
}
