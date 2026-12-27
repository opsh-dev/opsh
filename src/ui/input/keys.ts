import type { Dispatch, SetStateAction } from 'react';
import { decodePasteBytes } from '@opentui/core';
import { useKeyboard, usePaste } from '@opentui/react';
import { approvalIncludesGrant } from '../../core/approvals.js';
import type { AppController } from '../AppController.js';
import {
  approvalDialogLayout,
  approvalDetailText,
  answerChoiceLines,
  answerChoiceMaxRows,
} from '../interaction/approvalView.js';
import { interactionForSession, type Interaction } from '../interaction/types.js';
import type { MenuState } from '../menu/types.js';
import type { UIState, UpgradeDialogState } from '../state.js';
import { dispatchKey, type KeyHandlers } from './bindings.js';
import { typedText } from './keymap.js';
import type { Suggestion } from './slash.js';

/** Rows moved by PgUp/PgDn in a menu. */
const MENU_PAGE_ROWS = 5;

function appendText(text: string, input: string): string {
  return text + input.replace(/\r/g, '\n');
}

function backspaceText(text: string): string {
  const chars = [...text];
  chars.pop();
  return chars.join('');
}

export interface KeyBindingContext {
  transcriptWidth: number;
  contentHeight: number;
  rows: number;
  suggestions: readonly Suggestion[];
  selectedSuggestion?: Suggestion;
  setSlashIndex: Dispatch<SetStateAction<number>>;
  /** Insert a slash command or mention and optionally submit it. */
  chooseSuggestion: (suggestion: Suggestion, submit: boolean) => void;
  /** Remove a selected mention token as one unit. */
  deleteMention: (direction: 'backward' | 'forward') => boolean;
  /** Clear an OpenTUI native selection; returns whether one existed. */
  clearNativeSelection: () => boolean;
  /** Sidebar keyboard actions for groups. */
  openGroupPicker: () => void;
  openMoveHostMenu: () => void;
  createGroupPrompt: () => void;
  /** Resize the sidebar by a number of columns (sidebar focus). */
  resizeSidebar: (delta: number) => void;
  /** Scroll the native transcript viewport. Positive values scroll up. */
  scrollTranscript: (delta: number) => void;
  /** Jump the native transcript viewport to an edge. */
  scrollTranscriptTo: (edge: 'top' | 'bottom') => void;
  /** Page a wrapped answer chooser; false when it does not overflow. */
  scrollAnswerList: (delta: number) => boolean;
  /** Toggle a turn's execution block while keeping the current scroll position. */
  toggleTurn: (id?: string) => void;
  /** True when the prompt caret is on the first visual row. */
  promptAtTop: () => boolean;
  /** True when the prompt caret is on the last visual row. */
  promptAtBottom: () => boolean;
}

/** Arrow and page keys of a scrolled body. */
function scrollKeys(pageRows: number, scroll: (delta: number) => boolean | void): KeyHandlers {
  return {
    up: () => scroll(-1),
    down: () => scroll(1),
    pageUp: () => scroll(-pageRows),
    pageDown: () => scroll(pageRows),
  };
}

function upgradeKeys(
  controller: AppController,
  phase: UpgradeDialogState['phase'],
  pageRows: number,
): KeyHandlers {
  if (phase === 'checking' || phase === 'installing') return {};
  const scroll = scrollKeys(pageRows, (delta) => controller.views.scrollBy('upgradeDialog', delta));
  if (phase !== 'available') {
    const dismiss = (): void => controller.updates.dismiss();
    return { ...scroll, escape: dismiss, enter: dismiss };
  }
  const decline = (): void => controller.updates.respond(false);
  return {
    ...scroll,
    approve: () => controller.updates.respond(true),
    deny: decline,
    escape: decline,
  };
}

function textDialogKeys(
  controller: AppController,
  dialog: 'btw' | 'report',
  pageRows: number,
): KeyHandlers {
  const close = (): void => controller.views.close(dialog);
  return {
    ...scrollKeys(pageRows, (delta) => controller.views.scrollBy(dialog, delta)),
    escape: close,
    enter: close,
    copy: () => controller.views.copy(dialog),
  };
}

/** Text editing in a menu belongs to the native <input>. */
function menuKeys(controller: AppController, menu: MenuState): KeyHandlers {
  const typing = Boolean(menu.input && menu.inputFocused);
  const back = (): void => controller.backMenu();
  const switchField = (): void => {
    if (menu.input && !menu.search && !menu.listHidden) controller.menu.focusInput(!typing);
  };
  return {
    escape: back,
    enter: () => controller.chooseMenuItem(),
    ...(menu.kind === 'palette' ? { palette: back } : {}),
    ...(menu.kind === 'sessions'
      ? {
          deleteSession: () => controller.sessionShortcuts.sessionDeleteShortcut(),
          renameSession: () => controller.sessionShortcuts.sessionRenameShortcut(),
        }
      : {}),
    ...(menu.kind === 'runbook'
      ? {
          deleteSession: () => controller.runbookShortcuts.runbookDeleteShortcut(),
        }
      : {}),
    ...(!typing || menu.search
      ? {
          up: () => controller.menu.move(-1),
          down: () => controller.menu.move(1),
          pageUp: () => controller.menu.page(-MENU_PAGE_ROWS),
          pageDown: () => controller.menu.page(MENU_PAGE_ROWS),
        }
      : {}),
    ...(menu.tabs
      ? {
          next: () => controller.menu.nextTab(1),
          previous: () => controller.menu.nextTab(-1),
          right: () => controller.menu.nextTab(1),
          left: () => controller.menu.nextTab(-1),
        }
      : { next: switchField }),
    ...(!typing && menu.multiple ? { toggle: () => controller.menu.toggle() } : {}),
    ...(!typing && menu.input ? { editField: () => controller.menu.focusInput(true) } : {}),
  };
}

function approvalKeys(
  controller: AppController,
  interaction: Extract<Interaction, { type: 'approval' }>,
  context: KeyBindingContext,
): KeyHandlers {
  const { mode, request } = interaction;
  const deny = (): void => controller.dialogs.respondApproval(false);
  // Plan text editing belongs to the native <textarea>.
  if (mode === 'edit-plan') {
    return {
      escape: () => controller.dialogs.setApprovalMode('decide'),
      savePlan: () => controller.dialogs.submitApprovalAnswer(),
    };
  }

  const { transcriptWidth, contentHeight } = context;
  const options = request.options ?? [];
  const subtitle = Boolean(interaction.sessionTitle?.trim());
  const answerRows =
    mode === 'answer'
      ? answerChoiceMaxRows(contentHeight, {
          choices: options.length,
          subtitle,
          lines: answerChoiceLines(options, transcriptWidth),
        })
      : 0;
  const { maxScroll, viewport } = approvalDialogLayout(
    transcriptWidth,
    contentHeight,
    approvalDetailText(request),
    { answerRows, subtitle },
  );
  const scroll = (delta: number): void => controller.dialogs.scrollApprovalDetail(delta, maxScroll);

  if (mode === 'answer' && !interaction.answerCustom && options.length > 0) {
    const page = (direction: -1 | 1) => (): void => {
      if (!context.scrollAnswerList(direction)) scroll(direction * viewport.rows);
    };
    return {
      escape: deny,
      enter: () => controller.dialogs.chooseAnswer(),
      up: () => controller.dialogs.answerMove(-1),
      down: () => controller.dialogs.answerMove(1),
      pageUp: page(-1),
      pageDown: page(1),
      questionUp: () => scroll(-viewport.rows),
      questionDown: () => scroll(viewport.rows),
    };
  }

  // A typed answer belongs to the native <input>, which also needs these keys.
  const scrollDetail = (delta: number): boolean => {
    scroll(delta);
    return mode === 'decide';
  };
  const detail: KeyHandlers = {
    ...scrollKeys(viewport.rows, scrollDetail),
    home: () => scrollDetail(-Number.MAX_SAFE_INTEGER),
    end: () => scrollDetail(Number.MAX_SAFE_INTEGER),
  };
  if (mode === 'answer') {
    return { ...detail, escape: options.length > 0 ? () => controller.dialogs.backToAnswerChoices() : deny };
  }
  return {
    ...detail,
    approve: () => controller.dialogs.respondApproval(true),
    deny,
    escape: deny,
    ...(request.taskGrant && !approvalIncludesGrant(request) ? { approveForTask: () => controller.dialogs.approveForTask() } : {}),
    ...(request.kind === 'plan' || request.kind === 'runbook-save'
      ? { editPlan: () => controller.dialogs.setApprovalMode('edit-plan') }
      : {}),
  };
}

/** Keys of an open dialog. Field editing belongs to its native <input>. */
function interactionKeys(
  controller: AppController,
  interaction: Interaction,
  context: KeyBindingContext,
): KeyHandlers {
  const cancel = (): void => controller.dialogs.cancelInteraction();
  switch (interaction.type) {
    case 'approval':
      return approvalKeys(controller, interaction, context);
    case 'confirm': {
      const decline = (): void => controller.dialogs.respondConfirm(false);
      return { approve: () => controller.dialogs.respondConfirm(true), deny: decline, escape: decline };
    }
    case 'secret': {
      const erase = (): void => controller.dialogs.setSecretValue(backspaceText(interaction.value));
      return {
        escape: cancel,
        enter: () => controller.dialogs.submitSecret(),
        backspace: erase,
        delete: erase,
      };
    }
    case 'text-prompt':
      return { escape: cancel, enter: () => controller.dialogs.submitTextPrompt() };
    case 'group-form':
      return { escape: cancel, enter: () => controller.dialogs.submitGroupPrompt() };
    case 'host-form': {
      const move = (delta: number) => (): void => {
        if (!controller.dialogs.hostFormKeyPathMove(delta)) controller.dialogs.hostFormNext(delta);
      };
      return {
        escape: cancel,
        enter: () => controller.dialogs.submitHostForm(),
        next: () => controller.dialogs.hostFormNext(1),
        previous: () => controller.dialogs.hostFormNext(-1),
        up: move(-1),
        down: move(1),
        left: () => controller.dialogs.hostFormCycleChoice(-1),
        right: () => controller.dialogs.hostFormCycleChoice(1),
      };
    }
  }
}

/** Shortcuts that work in the main window whatever has focus. */
function globalKeys(
  controller: AppController,
  state: UIState,
  context: KeyBindingContext,
): KeyHandlers {
  const inPrompt = state.focus === 'input';
  return {
    nextTab: () => controller.cycleSessionTab(1),
    previousTab: () => controller.cycleSessionTab(-1),
    selectTab: (index) => controller.selectSessionTabByIndex(index),
    palette: () => controller.openMenu('palette'),
    toggleTurn: () => context.toggleTurn(),
    toggleSidebar: () => controller.nav.toggleSidebar(),
    backspace: () => inPrompt && context.deleteMention('backward'),
    delete: () => inPrompt && context.deleteMention('forward'),
  };
}

/**
 * Tab completes the highlighted command or mention. Enter runs a command
 * immediately; a mention is inserted into the prompt for editing.
 */
function suggestionKeys(context: KeyBindingContext, selected: Suggestion): KeyHandlers {
  const { length } = context.suggestions;
  const move = (delta: number) => (): void =>
    context.setSlashIndex((index) => (index + delta + length) % length);
  return {
    next: () => context.chooseSuggestion(selected, false),
    enter: () => context.chooseSuggestion(selected, true),
    up: move(-1),
    down: move(1),
  };
}

function sidebarKeys(controller: AppController, context: KeyBindingContext): KeyHandlers {
  return {
    up: () => controller.nav.sidebarMove(-1),
    down: () => controller.nav.sidebarMove(1),
    narrowSidebar: () => context.resizeSidebar(-2),
    widenSidebar: () => context.resizeSidebar(2),
    toggle: () => controller.toggleSidebarTarget(),
    connect: () => void controller.hostsUi.connectSelected(),
    disconnect: () => void controller.hostsUi.disconnectSelected(),
    reconnect: () => void controller.hostsUi.reconnectSelected(),
    addHost: () => controller.dialogs.openHostForm('add'),
    editHost: () => controller.dialogs.openHostForm('edit'),
    deleteHost: () => controller.hostsUi.requestDeleteHost(),
    groups: () => context.openGroupPicker(),
    moveHost: () => context.openMoveHostMenu(),
    createGroup: () => context.createGroupPrompt(),
    home: () => context.scrollTranscriptTo('top'),
    end: () => context.scrollTranscriptTo('bottom'),
    escape: () => controller.nav.setFocus('input'),
  };
}

/**
 * Everything else in the prompt is native <textarea> editing: printable
 * characters, cursor movement, selection, backspace/delete, undo, and paste.
 * Enter submits through the textarea keybinding.
 */
function promptKeys(
  controller: AppController,
  state: UIState,
  context: KeyBindingContext,
): KeyHandlers {
  const recall = (delta: -1 | 1, atEdge: () => boolean) => (): boolean => {
    if (!atEdge()) return false;
    controller.nav.history(delta);
    return true;
  };
  return {
    clearPrompt: () => controller.nav.setInput(''),
    up: recall(-1, context.promptAtTop),
    down: recall(1, context.promptAtBottom),
    ...(state.taskRunning && context.suggestions.length === 0
      ? { escape: () => controller.requestCancelWithEscape() }
      : {}),
  };
}

function mainKeys(
  controller: AppController,
  state: UIState,
  context: KeyBindingContext,
): KeyHandlers {
  const page = Math.max(1, context.rows - 9);
  return {
    previous: () => controller.cycleApprovalMode(),
    next: () => controller.nav.toggleFocus(),
    pageUp: () => context.scrollTranscript(page),
    pageDown: () => context.scrollTranscript(-page),
    transcriptTop: () => context.scrollTranscriptTo('top'),
    transcriptEnd: () => context.scrollTranscriptTo('bottom'),
    ...(state.focus === 'sidebar'
      ? sidebarKeys(controller, context)
      : promptKeys(controller, state, context)),
  };
}

/**
 * All keyboard routing for the TUI. The topmost layer (upgrade dialog, text
 * dialog, menu, approval or form) takes every key; otherwise the main window's
 * shortcuts apply. Kept out of `App.tsx` so the JSX stays a layout description.
 * Keys and their help text are in `bindings.ts`.
 */
export function useKeyBindings(
  controller: AppController,
  state: UIState,
  context: KeyBindingContext,
): void {
  useKeyboard((event) => {
    if (state.exitRequested) return;
    // Global handlers run before the focused OpenTUI editor. Claim app
    // shortcuts so they do not also edit or move inside the native textarea.
    const run = (handlers: KeyHandlers): boolean => {
      const handled = dispatchKey(event, handlers);
      if (handled) event.preventDefault();
      return handled;
    };
    const interaction = interactionForSession(state.interaction, state.sessionId);
    const dialogPage = Math.max(1, context.contentHeight - 8);

    if (state.upgradeDialog && !interaction) {
      run(upgradeKeys(controller, state.upgradeDialog.phase, dialogPage));
      event.preventDefault();
      return;
    }
    const clearSelection = !interaction && !state.menu;
    if (clearSelection && run({ escape: () => context.clearNativeSelection() })) return;
    if (run({ clear: () => controller.ctrlC() })) return;

    const textDialog = state.btw ? 'btw' : state.report ? 'report' : undefined;
    if (interaction) {
      if (run(interactionKeys(controller, interaction, context))) return;
      const text = interaction.type === 'secret' ? typedText(event) : '';
      if (interaction.type !== 'secret' || !text) return;
      event.preventDefault();
      controller.dialogs.setSecretValue(appendText(interaction.value, text));
    } else if (textDialog) {
      run(textDialogKeys(controller, textDialog, dialogPage));
    } else if (state.menu) {
      run(menuKeys(controller, state.menu));
    } else {
      const { selectedSuggestion } = context;
      if (run(globalKeys(controller, state, context))) return;
      if (selectedSuggestion && run(suggestionKeys(context, selectedSuggestion))) return;
      run(mainKeys(controller, state, context));
    }
  });

  usePaste((event) => {
    // Native textarea/input elements own paste for the prompt, plan, answer,
    // and host form. The masked secret prompt is rendered by opsh, so it
    // consumes paste here.
    if (state.exitRequested) return;
    const interaction = interactionForSession(state.interaction, state.sessionId);
    if (!interaction || interaction.type !== 'secret') return;
    const text = decodePasteBytes(event.bytes).replace(/\r/g, '\n');
    if (text) controller.dialogs.setSecretValue(appendText(interaction.value, text));
  });
}
