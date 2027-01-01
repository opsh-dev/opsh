/**
 * Terminal-safe text for anything that came from a host or a model.
 *
 * Remote output and model text can carry terminal control sequences: clear
 * the screen, move the cursor over an approval, set the window title, write
 * the clipboard (OSC 52), or hide text. Nothing from a host or a model may
 * reach the operator's terminal with those bytes intact.
 */

// C0 controls except TAB and LF, DEL, and C1 controls.
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
// Select Graphic Rendition: colors and text attributes only.
const SGR = /\x1b\[[0-9;:]*m/g;
// Characters that Unicode says to draw as nothing (bidi and zero-width controls,
// tag characters, blank fillers, variation selectors), plus line separators and
// interlinear annotation controls.
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\u2028\u2029\ufff9-\ufffb]/u;
const INVISIBLE_G = new RegExp(INVISIBLE, 'gu');
// Output views keep the two selectors that only pick emoji or text style, as in a warning sign.
const INVISIBLE_OUTPUT_G = /(?![\ufe0e\ufe0f])[\p{Default_Ignorable_Code_Point}\u2028\u2029\ufff9-\ufffb]/gu;

/** A visible stand-in: a control picture for C0/DEL, `\xNN` up to U+00FF, `\uNNNN` or `\u{NNNNN}` above. */
function visible(char: string): string {
  const code = char.codePointAt(0)!;
  if (code < 0x20) return String.fromCharCode(0x2400 + code);
  if (code === 0x7f) return '\u2421';
  if (code <= 0xff) return `\\x${code.toString(16)}`;
  if (code > 0xffff) return `\\u{${code.toString(16)}}`;
  return `\\u${code.toString(16).padStart(4, '0')}`;
}

/** Whether text holds characters that can make it look different from what it is. */
export function hasHiddenCharacters(text: string): boolean {
  return CONTROL.test(text) || INVISIBLE.test(text);
}

/**
 * Text for output views: host output, model text, notices, and errors.
 *
 * Color sequences are dropped, CRLF and lone CR become line breaks (a trailing
 * CR is dropped so a CRLF split across stream chunks does not double), and
 * every other control or invisible character is shown as a visible symbol
 * instead of being sent to the terminal, except emoji style selectors.
 */
export function terminalSafe(text: string): string {
  if (!hasHiddenCharacters(text)) return text;
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r$/, '')
    .replace(/\r/g, '\n')
    .replace(SGR, '')
    .replace(CONTROLS, visible)
    .replace(INVISIBLE_OUTPUT_G, visible);
}

/**
 * Text for approval and secret prompts. Nothing is removed: CRLF becomes a
 * line break and every other control or invisible character, including color
 * sequences and lone CR, is shown, so the operator sees exactly what will run.
 */
export function terminalVisible(text: string): string {
  if (!hasHiddenCharacters(text)) return text;
  return text
    .replace(/\r\n/g, '\n')
    .replace(CONTROLS, visible)
    .replace(INVISIBLE_G, visible);
}

export interface TerminalSafeOptions {
  /** Keys whose values are passed through unchanged. */
  keep?: ReadonlySet<string>;
  /** Keys whose values use `terminalVisible` instead of `terminalSafe`. */
  visibleKeys?: ReadonlySet<string>;
  /** Use `terminalVisible` for the whole value. */
  visible?: boolean;
}

/** Apply `terminalSafe` (or `terminalVisible`) to every string in a JSON-like value. */
export function terminalSafeDeep<T>(value: T, options: TerminalSafeOptions = {}): T {
  const walk = (inner: unknown, asVisible: boolean): unknown => {
    if (typeof inner === 'string') return asVisible ? terminalVisible(inner) : terminalSafe(inner);
    if (Array.isArray(inner)) return inner.map((item) => walk(item, asVisible));
    if (inner && typeof inner === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(inner as Record<string, unknown>)) {
        const value = options.keep?.has(key)
          ? item
          : walk(item, asVisible || options.visibleKeys?.has(key) === true);
        // Define keys so a JSON "__proto__" entry stays an own property.
        Object.defineProperty(out, key, {
          value,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      return out;
    }
    return inner;
  };
  return walk(value, options.visible === true) as T;
}
