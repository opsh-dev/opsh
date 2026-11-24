import React from 'react';
import { RowHeights } from '../../transcript/virtualRows.js';

/** Layout and expansion state that outlives the rows it describes. */
export class TranscriptViewState {
  readonly heights = new RowHeights();
  readonly expanded = new Map<string, boolean>();
}

export const ViewStateContext = React.createContext(new TranscriptViewState());

/** Like `useState`, but rows keep their state while they are scrolled away. */
export function useExpanded(id: string, initial: boolean): [boolean, () => void] {
  const { expanded } = React.useContext(ViewStateContext);
  const [value, setValue] = React.useState(expanded.get(id) ?? initial);
  const toggle = (): void => {
    expanded.set(id, !value);
    setValue(!value);
  };
  return [value, toggle];
}
