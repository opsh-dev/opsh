import { TextAttributes } from '@opentui/core';

export interface TextStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  dimColor?: boolean;
  inverse?: boolean;
  strikethrough?: boolean;
}

/** Compose the OpenTUI text attribute bitmask used by spans. */
export function textAttributes(style: TextStyle): number {
  return (
    (style.bold ? TextAttributes.BOLD : 0) |
    (style.dimColor ? TextAttributes.DIM : 0) |
    (style.italic ? TextAttributes.ITALIC : 0) |
    (style.underline ? TextAttributes.UNDERLINE : 0) |
    (style.inverse ? TextAttributes.INVERSE : 0) |
    (style.strikethrough ? TextAttributes.STRIKETHROUGH : 0)
  );
}
