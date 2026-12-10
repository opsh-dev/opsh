import React from 'react';
import type { BtwState } from '../state.js';
import { TextDialog } from './TextDialog.js';

/** The `/btw` side answer, rendered in the shared floating text panel. */
export function BtwDialog(props: {
  btw: BtwState;
  width: number;
  height: number;
  onScroll?: (offset: number) => void;
  onClose?: () => void;
  onCopy?: () => void;
}): React.ReactNode {
  const body =
    props.btw.status === 'error'
      ? `The side question failed:\n\n${props.btw.error ?? 'Unknown error'}`
      : props.btw.answer ||
        (props.btw.status === 'loading' || props.btw.status === 'streaming'
          ? 'Waiting for the model…'
          : '(No answer text returned.)');
  const canCopy = props.btw.status === 'done' || props.btw.status === 'error';

  return (
    <TextDialog
      title="/btw"
      subtitle={props.btw.question}
      body={body}
      width={props.width}
      height={props.height}
      scroll={props.btw.scroll}
      onScroll={props.onScroll}
      onClose={props.onClose}
      actions={{
        secondary:
          canCopy && props.onCopy
            ? [{ label: 'copy', key: 'c', onTrigger: props.onCopy }]
            : undefined,
      }}
    />
  );
}
