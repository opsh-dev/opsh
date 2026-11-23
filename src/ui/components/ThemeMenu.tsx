import React from 'react';
import {
  GLYPHS,
  HINTS,
  OVERLAY,
  fitHints,
  overlayBodyRows,
  overlayContentWidth,
  overlayWidth,
} from '../design.js';
import { themeModelFor, themes } from '../theme.js';
import { OverlayFrame } from './OverlayFrame.js';
import { SearchableList } from './SearchableList.js';
import { useTheme } from './ThemeProvider.js';

const LABEL_WIDTH = 10;

/**
 * Theme chooser. Each row previews its palette live on hover or with the
 * arrow keys; only Enter or a click commits the selection.
 */
export function ThemeMenu(props: {
  index: number;
  confirmed: string;
  width: number;
  maxHeight?: number;
  onPreview: (index: number) => void;
  onSelect: (index: number) => void;
}): React.ReactNode {
  const active = useTheme();
  const width = overlayWidth(props.width, OVERLAY.menuWidth);
  const list = themes();
  const items = list.map((entry) => ({
    id: entry.id,
    label: entry.label.padEnd(LABEL_WIDTH),
    description: entry.description,
    selected: entry.id === props.confirmed,
  }));
  const subtitle = 'Preview applies live';
  const maxRows = overlayBodyRows(props.maxHeight ?? 20, {
    subtitle: true,
    hints: true,
  });

  return (
    <OverlayFrame
      title="Themes"
      subtitle={subtitle}
      counter={{ index: props.index, total: items.length }}
      width={width}
      hints={fitHints([HINTS.move, HINTS.apply, HINTS.cancel], overlayContentWidth(width))}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <SearchableList
        items={items}
        index={props.index}
        maxRows={maxRows}
        emptyMessage="No themes available"
        onHover={props.onPreview}
        onChoose={props.onSelect}
        renderMeta={(item) => {
          const entry = list.find((themeEntry) => themeEntry.id === item.id);
          if (!entry) return null;
          const swatches = themeModelFor(entry.id, active.mode)
            .categorical.slice(0, 5)
            .map((scale) => scale[200]);
          return (
            <>
              {swatches.map((color, index) => (
                <span key={`${item.id}-${index}`} fg={color}>
                  {GLYPHS.swatch}
                </span>
              ))}
            </>
          );
        }}
      />
    </OverlayFrame>
  );
}
