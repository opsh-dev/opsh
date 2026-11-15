import type { EventEmitter } from 'node:events';

type ResizeListener = () => void;

interface ResizeEntry {
  listener: ResizeListener;
  once: boolean;
}

export interface TerminalStdout extends NodeJS.WriteStream {
  /** Drop the first registered resize listener (Ink's built-in resize renderer). */
  removeFirstResizeListener(): boolean;
}

/**
 * Wrap a terminal output stream so `resize` events are coalesced until the
 * terminal has been quiet for `delayMs`. Ink repaints on every resize event by
 * default, which makes a window drag redraw continuously. Debouncing at the
 * stream level delays both Ink's layout pass and the React size update.
 *
 * A height reduction is an exception: terminals can discard rows immediately,
 * so that case repaints at once instead of waiting for the debounce interval.
 */
export function debounceResize(stream: NodeJS.WriteStream, delayMs = 100): TerminalStdout {
  const entries = new Map<ResizeListener, ResizeEntry>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let proxy: TerminalStdout;
  const emitter = stream as unknown as EventEmitter;
  const rawWrite = stream.write.bind(stream) as (...args: unknown[]) => boolean;
  let alternateScreenPrepared = false;
  let builtinResizeRemoved = false;
  let rawAttached = false;
  let lastRows = stream.rows ?? 0;

  const detachRaw = (): void => {
    if (!rawAttached) return;
    rawAttached = false;
    emitter.off('resize', onResize);
  };

  const flush = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    const pending = [...entries.values()];
    for (const entry of pending) {
      if (entry.once) entries.delete(entry.listener);
      entry.listener();
    }
    if (entries.size === 0) detachRaw();
  };

  const schedule = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, delayMs);
    // Do not keep the process alive solely for a pending resize refresh.
    timer.unref?.();
  };

  function onResize(): void {
    const rows = (stream as { rows?: number }).rows ?? lastRows;
    const shrank = rows < lastRows;
    lastRows = rows;
    if (shrank) {
      // Shrinking can discard rows before the debounce fires. Repaint now so
      // the cleared area is not visible for the whole timeout.
      flush();
    } else {
      schedule();
    }
  }

  const attachRaw = (): void => {
    if (rawAttached) return;
    rawAttached = true;
    emitter.on('resize', onResize);
  };

  const add = (event: string, listener: ResizeListener, once: boolean): TerminalStdout => {
    if (event !== 'resize') {
      if (once) emitter.once(event, listener);
      else emitter.on(event, listener);
      return proxy;
    }
    if (!entries.has(listener)) {
      entries.set(listener, { listener, once });
      attachRaw();
    }
    return proxy;
  };

  const remove = (event: string, listener: ResizeListener): TerminalStdout => {
    if (event !== 'resize') {
      emitter.off(event, listener);
      return proxy;
    }
    entries.delete(listener);
    if (entries.size === 0) detachRaw();
    return proxy;
  };

  proxy = new Proxy(stream, {
    get(target, property) {
      if (property === 'on' || property === 'addListener') {
        return (event: string, listener: ResizeListener) => add(event, listener, false);
      }
      if (property === 'once') {
        return (event: string, listener: ResizeListener) => add(event, listener, true);
      }
      if (property === 'off' || property === 'removeListener') {
        return (event: string, listener: ResizeListener) => remove(event, listener);
      }
      if (property === 'write') {
        return (chunk: unknown, ...args: unknown[]) => {
          if (typeof chunk === 'string') {
            let text = chunk;
            // Some terminals do not home the cursor or clear the alternate
            // screen when switching to it. Ink enters the alternate screen
            // before its first frame, so inject an explicit clear + home
            // immediately after the enter sequence.
            if (!alternateScreenPrepared && text.includes('\x1b[?1049h')) {
              alternateScreenPrepared = true;
              text = text.replace('\x1b[?1049h', '\x1b[?1049h\x1b[2J\x1b[H');
            }
            chunk = text;
          }
          return rawWrite(chunk, ...args);
        };
      }
      if (property === 'removeFirstResizeListener') {
        return (): boolean => {
          if (builtinResizeRemoved) return false;
          const first = entries.keys().next();
          if (first.done) return false;
          builtinResizeRemoved = true;
          entries.delete(first.value);
          if (entries.size === 0) detachRaw();
          return true;
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as TerminalStdout;

  return proxy;
}
