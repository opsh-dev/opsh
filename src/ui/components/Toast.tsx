import React from 'react';
import { Box, Text } from 'ink';
import type { ToastState } from '../AppController.js';
import { theme } from '../theme.js';

function toneColor(tone: ToastState['tone']): string {
  if (tone === 'error') return theme.error;
  if (tone === 'warn') return theme.warning;
  if (tone === 'success') return theme.success;
  return theme.info;
}

function toneIcon(tone: ToastState['tone']): string {
  if (tone === 'error') return '✗';
  if (tone === 'warn') return '!';
  if (tone === 'success') return '✓';
  return '•';
}

/** Transient top-right notification. It never touches transcript state. */
export const Toast = React.memo(function Toast(props: {
  toast: ToastState;
  maxWidth: number;
}): React.ReactElement {
  const color = toneColor(props.toast.tone);
  return (
    <Box
      position="absolute"
      top={2}
      right={1}
      maxWidth={Math.max(12, props.maxWidth)}
      borderStyle="single"
      borderColor={color}
      backgroundColor={theme.panel}
      paddingX={1}
      flexShrink={0}
    >
      <Text wrap="truncate-end">
        <Text bold color={color}>
          {toneIcon(props.toast.tone)}{' '}
        </Text>
        <Text color={theme.text}>{props.toast.text}</Text>
      </Text>
    </Box>
  );
});
