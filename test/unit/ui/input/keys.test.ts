import { describe, expect, it, vi } from 'vitest';
import type { AppController } from '../../../../src/ui/AppController.js';
import { useKeyBindings, type KeyBindingContext } from '../../../../src/ui/input/keys.js';
import type { Interaction } from '../../../../src/ui/interaction/types.js';
import { buildPaletteMenu } from '../../../../src/ui/menu/menu.js';
import { initialUIState, type UIState } from '../../../../src/ui/state.js';

type KeyHandler = (event: unknown) => void;
const registered = vi.hoisted(() => ({ key: (() => {}) as (event: unknown) => void }));

// The router needs no renderer, so the OpenTUI hooks only capture its handler.
vi.mock('@opentui/core', () => ({ decodePasteBytes: () => '' }));
vi.mock('@opentui/react', () => ({
  useKeyboard: (handler: KeyHandler) => {
    registered.key = handler;
  },
  usePaste: () => {},
}));

/** A controller that records each call as `path(args)`. */
function recorder(calls: string[], path = ''): never {
  return new Proxy(() => undefined, {
    get: (_target, name) => recorder(calls, path ? `${path}.${String(name)}` : String(name)),
    apply: (_target, _self, args: unknown[]) => {
      calls.push(`${path}(${args.map((arg) => JSON.stringify(arg)).join(', ')})`);
      return undefined;
    },
  }) as never;
}

interface Press {
  calls: string[];
  claimed: boolean;
}

/** Press a chord such as `ctrl+y` with the given state and context. */
function press(
  chord: string,
  state: Partial<UIState> = {},
  context: Partial<KeyBindingContext> = {},
): Press {
  const calls: string[] = [];
  const note =
    (name: string, result?: unknown) =>
    (...args: unknown[]) => {
      calls.push(`${name}(${args.map((arg) => JSON.stringify(arg)).join(', ')})`);
      return result as never;
    };
  const modifiers = chord.split('+');
  const name = modifiers.pop()!;
  const ctrl = modifiers.includes('ctrl');
  const shift = modifiers.includes('shift');
  const meta = modifiers.includes('alt');
  useKeyBindings(recorder(calls) as AppController, { ...initialUIState(), ...state }, {
    transcriptWidth: 80,
    contentHeight: 20,
    rows: 24,
    suggestions: [],
    setSlashIndex: note('setSlashIndex'),
    chooseSuggestion: note('chooseSuggestion'),
    deleteMention: () => false,
    clearNativeSelection: () => false,
    openGroupPicker: note('openGroupPicker'),
    openMoveHostMenu: note('openMoveHostMenu'),
    createGroupPrompt: note('createGroupPrompt'),
    resizeSidebar: note('resizeSidebar'),
    scrollTranscript: note('scrollTranscript'),
    scrollTranscriptTo: note('scrollTranscriptTo'),
    scrollAnswerList: () => false,
    toggleTurn: note('toggleTurn'),
    promptAtTop: () => true,
    promptAtBottom: () => true,
    ...context,
  });
  let claimed = false;
  registered.key({
    name,
    ctrl,
    shift,
    meta,
    sequence: name.length === 1 && !ctrl && !meta ? name : '',
    preventDefault: () => {
      claimed = true;
    },
  });
  return { calls, claimed };
}

function approval(overrides: Partial<Extract<Interaction, { type: 'approval' }>> = {}): {
  interaction: Interaction;
} {
  return {
    interaction: {
      type: 'approval',
      mode: 'decide',
      detailScroll: 0,
      request: {
        kind: 'command',
        title: 'Run',
        detail: Array(60).fill('line').join('\n'),
        hosts: ['web-01'],
        risk: 'modifying',
      },
      ...overrides,
    } as Interaction,
  };
}

describe('approval keys', () => {
  it('approves and denies with plain y and n', () => {
    expect(press('y', approval()).calls).toEqual(['dialogs.respondApproval(true)']);
    expect(press('Y', approval()).calls).toEqual(['dialogs.respondApproval(true)']);
    expect(press('n', approval()).calls).toEqual(['dialogs.respondApproval(false)']);
    expect(press('escape', approval()).calls).toEqual(['dialogs.respondApproval(false)']);
  });

  it('allows for the task only when the request offers it', () => {
    expect(press('a', approval()).calls).toEqual([]);
    const { interaction } = approval();
    const offered = { interaction: { ...interaction, request: { ...(interaction as never as { request: object }).request, taskGrant: ['x'] } } as never as Interaction };
    expect(press('a', offered).calls).toEqual(['dialogs.approveForTask()']);
    expect(press('ctrl+a', offered).calls).toEqual([]);
  });

  it('never approves with a modifier held', () => {
    for (const chord of ['ctrl+y', 'alt+y', 'ctrl+alt+y']) {
      expect(press(chord, approval()).calls, chord).toEqual([]);
      expect(press(chord, { interaction: { type: 'confirm' } as Interaction }).calls, chord).toEqual([]);
    }
  });

  it('keeps approval ahead of an open menu and dialog', () => {
    const state = { ...approval(), menu: buildPaletteMenu(), report: { title: 't', body: 'b' } };
    expect(press('y', state).calls).toEqual(['dialogs.respondApproval(true)']);
  });

  it('leaves typed answers and their cursor keys to the native input', () => {
    const typed = approval({ mode: 'answer', answerCustom: true });
    expect(press('y', typed)).toEqual({ calls: [], claimed: false });
    expect(press('home', typed).claimed).toBe(false);
    expect(press('home', approval()).claimed).toBe(true);
  });

  it('ignores an approval that belongs to another session', () => {
    const state = { ...approval({ sessionId: 'other' }), sessionId: 'mine' };
    expect(press('y', state).calls).toEqual([]);
  });
});

describe('dialog and menu keys', () => {
  it('scrolls, copies, and closes a text dialog', () => {
    const state = { report: { title: 't', body: 'b' } };
    expect(press('down', state).calls).toEqual(['views.scrollBy("report", 1)']);
    expect(press('pageup', state).calls).toEqual(['views.scrollBy("report", -12)']);
    expect(press('c', state).calls).toEqual(['views.copy("report")']);
    expect(press('return', state).calls).toEqual(['views.close("report")']);
  });

  it('claims every key while the upgrade dialog works', () => {
    const state = { upgradeDialog: { phase: 'installing' } } as Partial<UIState>;
    expect(press('escape', state)).toEqual({ calls: [], claimed: true });
  });

  it('leaves letters to a focused menu input', () => {
    const menu = { ...buildPaletteMenu(), input: { value: '' }, inputFocused: true } as never;
    expect(press('e', { menu })).toEqual({ calls: [], claimed: false });
    expect(press('escape', { menu }).calls).toEqual(['backMenu()']);
    expect(press('ctrl+p', { menu }).calls).toEqual(['backMenu()']);
  });
});

describe('main window keys', () => {
  it('routes session tabs before focus and mode switching', () => {
    expect(press('ctrl+tab').calls).toEqual(['cycleSessionTab(1)']);
    expect(press('ctrl+shift+tab').calls).toEqual(['cycleSessionTab(-1)']);
    expect(press('alt+3').calls).toEqual(['selectSessionTabByIndex(2)']);
    expect(press('tab').calls).toEqual(['nav.toggleFocus()']);
    expect(press('shift+tab').calls).toEqual(['cycleApprovalMode()']);
  });

  it('completes a suggestion with Tab and runs it with Enter', () => {
    const entry = { kind: 'command', insert: '/status', label: '/status' } as never;
    const context = { suggestions: [entry], selectedSuggestion: entry };
    expect(press('tab', {}, context).calls[0]).toMatch(/^chooseSuggestion\(.*, false\)$/);
    expect(press('return', {}, context).calls[0]).toMatch(/^chooseSuggestion\(.*, true\)$/);
  });

  it('recalls history only at the edge of the prompt', () => {
    expect(press('up').calls).toEqual(['nav.history(-1)']);
    expect(press('up', {}, { promptAtTop: () => false })).toEqual({ calls: [], claimed: false });
  });

  it('cancels a task with Esc from the prompt and leaves the sidebar with it', () => {
    expect(press('escape', { taskRunning: true }).calls).toEqual(['requestCancelWithEscape()']);
    expect(press('escape', { taskRunning: true, focus: 'sidebar' }).calls).toEqual(['nav.setFocus("input")']);
    expect(press('escape')).toEqual({ calls: [], claimed: false });
  });

  it('uses plain letters for host actions and leaves them to the prompt', () => {
    expect(press('d', { focus: 'sidebar' }).calls).toEqual(['hostsUi.requestDeleteHost()']);
    expect(press('ctrl+d', { focus: 'sidebar' }).calls).toEqual([]);
    expect(press('d')).toEqual({ calls: [], claimed: false });
    expect(press('ctrl+left', { focus: 'sidebar' }).calls).toEqual(['resizeSidebar(-2)']);
  });
});
