import React from 'react';
import type { SyntaxStyle } from '@opentui/core';
import type { BtwState } from '../state.js';
import { TextDialog } from './TextDialog.js';

/** The `/btw` side answer, rendered in the shared floating text panel. */
export function BtwDialog(props: {
  btw: BtwState;
  width: number;
  height: number;
  syntaxStyle?: SyntaxStyle;
  onScroll?: (offset: number) => void;
  onClose?: () => void;
  onCopy?: () => void;
}): React.ReactNode {
  const loading = props.btw.status === 'loading' || props.btw.status === 'streaming';
  const body =
    props.btw.status === 'error'
      ? `The side question failed:\n\n${props.btw.error ?? 'Unknown error'}`
      : props.btw.answer || (loading ? 'Waiting for the model…' : '(No answer text returned.)');
  const canCopy = props.btw.status === 'done' || props.btw.status === 'error';
  const markdown = props.btw.status !== 'error' && Boolean(props.btw.answer);

  return (
    <TextDialog
      title="/btw"
      subtitle={props.btw.question}
      body={body}
      width={props.width}
      height={props.height}
      syntaxStyle={props.syntaxStyle}
      format={markdown ? 'markdown' : 'text'}
      streaming={props.btw.status === 'streaming'}
      scroll={props.btw.scroll}
      onScroll={props.onScroll}
      onClose={props.onClose}
      actions={{
        primary:
          canCopy && props.onCopy
            ? [{ label: 'copy', key: 'c', onTrigger: props.onCopy }]
            : undefined,
      }}
    />
  );
}
