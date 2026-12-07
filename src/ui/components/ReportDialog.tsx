import React from 'react';
import { HINTS } from '../design.js';
import type { ReportState } from '../state.js';
import { TextDialog } from './TextDialog.js';

/** A scrollable, copyable report such as `/context` or `/audit`. */
export function ReportDialog(props: {
  report: ReportState;
  width: number;
  height: number;
  onScroll?: (offset: number) => void;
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
      hints={[HINTS.copy, HINTS.close, HINTS.page]}
    />
  );
}
