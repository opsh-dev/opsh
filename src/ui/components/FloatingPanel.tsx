import React from 'react';

/**
 * Centers a content-sized panel over a region without painting a background.
 * The transcript stays visible around it.
 */
export function FloatingPanel(props: {
  width: number;
  height: number;
  children: React.ReactNode;
  zIndex?: number;
  top?: number;
  left?: number;
}): React.ReactNode {
  return (
    <box
      position="absolute"
      top={props.top ?? 0}
      left={props.left ?? 0}
      width={props.width}
      height={props.height}
      zIndex={props.zIndex ?? 10}
      justifyContent="center"
      alignItems="center"
    >
      {props.children}
    </box>
  );
}
