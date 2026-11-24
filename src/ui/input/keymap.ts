export interface NormalizedKey {
  return: boolean;
  escape: boolean;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  tab: boolean;
  backspace: boolean;
  delete: boolean;
  upArrow: boolean;
  downArrow: boolean;
  leftArrow: boolean;
  rightArrow: boolean;
  pageUp: boolean;
  pageDown: boolean;
  home: boolean;
  end: boolean;
}

/** The subset of OpenTUI's KeyEvent that the router reads. */
export interface KeyInput {
  name: string;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  sequence: string;
}

const NAMED_KEYS = new Set([
  'return',
  'escape',
  'tab',
  'backspace',
  'delete',
  'up',
  'down',
  'left',
  'right',
  'pageup',
  'pagedown',
  'home',
  'end',
]);

/** Normalize OpenTUI key events to the shape the existing router expects. */
export function normalizeKey(key: KeyInput): { input: string; key: NormalizedKey } {
  let input = '';
  if (key.ctrl && key.name.length === 1) input = key.name;
  else if (key.meta && key.name.length === 1) input = key.name;
  else if (key.name === 'space') input = ' ';
  else if (key.name === 'linefeed') input = '\n';
  else if (!NAMED_KEYS.has(key.name) && key.sequence && !key.sequence.startsWith('\x1b')) {
    input = key.sequence;
  }

  return {
    input,
    key: {
      return: key.name === 'return',
      escape: key.name === 'escape',
      ctrl: key.ctrl,
      meta: key.meta,
      shift: key.shift,
      tab: key.name === 'tab',
      backspace: key.name === 'backspace',
      delete: key.name === 'delete',
      upArrow: key.name === 'up',
      downArrow: key.name === 'down',
      leftArrow: key.name === 'left',
      rightArrow: key.name === 'right',
      pageUp: key.name === 'pageup',
      pageDown: key.name === 'pagedown',
      home: key.name === 'home',
      end: key.name === 'end',
    },
  };
}
