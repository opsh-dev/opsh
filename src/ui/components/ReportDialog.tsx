import React from 'react';
import type { ReportState } from '../state.js';
import { TextDialog } from './TextDialog.js';

/** A scrollable, copyable report such as `/context` or `/audit`. */
export function ReportDialog(props: {
  report: ReportState;
  width: number;
  height: number;
  onScroll?: (offset: number) => void;
  onClose?: () => void;
  onCopy?: () => void;
}): React.ReactNode {
  return (
    <TextDialog
      title={props.report.title}
      subtitle={props.report.subtitle}
      body={props.report.body}
      width={props.width}
      height={props.height}
      scroll={props.report.scroll}
      onScroll={props.onScroll}
      onClose={props.onClose}
      actions={{
        secondary: props.onCopy
          ? [{ label: 'copy', key: 'c', onTrigger: props.onCopy }]
          : undefined,
      }}
    />
  );
}
