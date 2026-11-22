import React from 'react';
import {
  GLYPHS,
  HINTS,
  OVERLAY,
  fitHints,
  overlayBodyRows,
  overlayWidth,
} from '../design.js';
import { THEMES, type ThemeId } from '../theme.js';
import { OverlayFrame } from './OverlayFrame.js';
import { SearchableList } from './SearchableList.js';

const LABEL_WIDTH = 10;

/**
 * Theme chooser. Each row previews its palette live on hover or with the
 * arrow keys; only Enter or a click commits the selection.
 */
export function ThemeMenu(props: {
  index: number;
  confirmed: ThemeId;
  width: number;
  maxHeight?: number;
  onPreview: (index: number) => void;
  onSelect: (index: number) => void;
}): React.ReactNode {
  const width = overlayWidth(props.width, OVERLAY.menuWidth);
  const items = THEMES.map((entry) => ({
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
      width={width}
      hints={fitHints([HINTS.move, HINTS.apply, HINTS.cancel], width - 4)}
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
          const entry = THEMES.find((themeEntry) => themeEntry.id === item.id);
          if (!entry) return null;
          const swatches = [
            entry.tokens.accent.primary,
            entry.tokens.status.info,
            entry.tokens.status.success,
            entry.tokens.status.warning,
            entry.tokens.status.error,
          ];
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
