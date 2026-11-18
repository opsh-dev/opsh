interface DimensionStream {
  readonly columns?: number;
  readonly rows?: number;
}

interface ResizeTarget {
  resize(width: number, height: number): void;
  requestResize?(width: number, height: number): void;
}

/** Ignore terminal sizes that cannot be a real grid (for example Windows'
 * minimized console reporting -1 as an unsigned 2^64). */
const MAX_DIMENSION = 10_000;

type SignalSource = Pick<NodeJS.Process, 'on' | 'off'>;

/**
 * OpenTUI debounces `SIGWINCH` for 100 ms so a window drag does not repaint on
 * every event. Height changes look like flicker during that interval: shrinking
 * discards bottom rows (hiding the prompt), and growing leaves a blank strip
 * where the new rows will be. Flush height changes right away; width-only
 * changes stay debounced.
 *
 * The listener is installed after the renderer, so OpenTUI's debounced handler
 * runs first and `resize()` can cancel its pending timer and apply this size.
 */
export function installResizeFastPath(
  renderer: ResizeTarget,
  stdout: DimensionStream = process.stdout,
  signals: SignalSource = process,
): () => void {
  let lastRows = stdout.rows ?? 0;
  const onResize = (): void => {
    const columns = stdout.columns ?? 0;
    const rows = stdout.rows ?? 0;
    if (columns <= 0 || rows <= 0 || columns > MAX_DIMENSION || rows > MAX_DIMENSION) {
      return;
    }
    const heightChanged = lastRows > 0 && rows !== lastRows;
    lastRows = rows;
    if (!heightChanged) return;
    try {
      renderer.resize(columns, rows);
    } catch {
      // OpenTUI keeps its own pending resize; a transient failure here must
      // not take down the process from a signal handler.
      renderer.requestResize?.(columns, rows);
    }
  };
  signals.on('SIGWINCH', onResize);
  return () => signals.off('SIGWINCH', onResize);
}
