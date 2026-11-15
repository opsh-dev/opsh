import React from 'react';
import { Text } from 'ink';
import { theme } from '../theme.js';

const BLINK_MS = 500;

/**
 * A block caret that sits on the character at the insertion point rather than
 * between characters. It blinks while mounted; remount it with a key when the
 * cursor moves so typing keeps the caret solid.
 */
export const Caret = React.memo(function Caret(props: {
  char?: string;
}): React.ReactElement {
  const [visible, setVisible] = React.useState(true);
  React.useEffect(() => {
    const id = setInterval(() => setVisible((value) => !value), BLINK_MS);
    return () => clearInterval(id);
  }, []);
  const char = props.char ?? ' ';
  return visible ? (
    <Text backgroundColor={theme.accent} color={theme.background}>
      {char}
    </Text>
  ) : (
    <Text>{char}</Text>
  );
});
