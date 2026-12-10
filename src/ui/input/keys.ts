import type { Dispatch, SetStateAction } from 'react';
import { decodePasteBytes } from '@opentui/core';
import { useKeyboard, usePaste } from '@opentui/react';
import { normalizeKey } from './keymap.js';
import type { AppController } from '../AppController.js';
import {
  approvalDialogLayout,
  approvalDetailText,
  answerChoiceLines,
  answerChoiceMaxRows,
} from '../interaction/approvalView.js';
import { interactionForSession } from '../interaction/types.js';
import type { Suggestion } from './slash.js';
import type { UIState } from '../state.js';

/** Rows moved by PgUp/PgDn in a menu. */
const MENU_PAGE_ROWS = 5;

function isEnter(key: { return: boolean }, input: string): boolean {
  return key.return || input === '\r' || input === '\n';
}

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
  promptWidth: number;
  suggestions: readonly Suggestion[];
  selectedSuggestion?: Suggestion;
  setSlashIndex: Dispatch<SetStateAction<number>>;
  /** Insert a slash command or mention and optionally submit it. */
  chooseSuggestion?: (suggestion: Suggestion, submit: boolean) => void;
  /** Remove a selected mention token as one unit. */
  deleteMention?: (direction: 'backward' | 'forward') => boolean;
  /** Clear an OpenTUI native selection; returns whether one existed. */
  clearNativeSelection?: () => boolean;
  /** Sidebar keyboard actions for groups. */
  openGroupPicker?: () => void;
  openMoveHostMenu?: () => void;
  createGroupPrompt?: () => void;
  /** Resize the sidebar by a number of columns (sidebar focus). */
  resizeSidebar?: (delta: number) => void;
  /** Scroll the native transcript viewport. Positive values scroll up. */
  scrollTranscript?: (delta: number) => void;
  /** Jump the native transcript viewport to an edge. */
  scrollTranscriptTo?: (edge: 'top' | 'bottom') => void;
  /** Page a wrapped answer chooser; false when it does not overflow. */
  scrollAnswerList?: (delta: number) => boolean;
  /** Toggle a turn's execution block while keeping the current scroll position. */
  toggleTurn?: (id?: string) => void;
  /** True when the prompt caret is on the first visual row. */
  promptAtTop: () => boolean;
  /** True when the prompt caret is on the last visual row. */
  promptAtBottom: () => boolean;
}

/**
 * All keyboard routing for the TUI: menus, modals, global shortcuts,
 * suggestions, sidebar navigation, and prompt editing. Kept out of `App.tsx`
 * so the JSX stays a layout description.
 */

export function useKeyBindings(
  controller: AppController,
  state: UIState,
  context: KeyBindingContext,
): void {
  const { transcriptWidth, contentHeight, rows, suggestions, selectedSuggestion, setSlashIndex } = context;

  useKeyboard((event) => {
    const { input, key } = normalizeKey(event);
    if (state.exitRequested) return;
    const interaction = interactionForSession(state.interaction, state.sessionId);
    // Global handlers run before the focused OpenTUI editor. Claim app
    // shortcuts so they do not also edit or move inside the native textarea.
    const consume = (): void => event.preventDefault();

    const upgradeDialog = state.upgradeDialog;
    if (upgradeDialog && !interaction) {
      if (upgradeDialog.phase !== 'checking' && upgradeDialog.phase !== 'installing') {
        if (key.upArrow) {
          consume();
          controller.scrollUpgrade(-1);
          return;
        }
        if (key.downArrow) {
          consume();
          controller.scrollUpgrade(1);
          return;
        }
        if (key.pageUp) {
          consume();
          controller.scrollUpgrade(-Math.max(1, contentHeight - 8));
          return;
        }
        if (key.pageDown) {
          consume();
          controller.scrollUpgrade(Math.max(1, contentHeight - 8));
          return;
        }
      }
      if (upgradeDialog.phase === 'available') {
        if (input === 'y' || input === 'Y') controller.respondUpgrade(true);
        else if (input === 'n' || input === 'N' || key.escape) controller.respondUpgrade(false);
      } else if (
        upgradeDialog.phase === 'up-to-date' ||
        upgradeDialog.phase === 'installed' ||
        upgradeDialog.phase === 'error'
      ) {
        if (key.escape || isEnter(key, input)) controller.dismissUpgrade();
      }
      consume();
      return;
    }

    if (key.escape && !interaction && !state.menu) {
      if (context.clearNativeSelection?.()) {
        consume();
        return;
      }
    }

    if (key.ctrl && (input === 'c' || input === 'C')) {
      consume();
      controller.ctrlC();
      return;
    }
    const btwDialog = state.btw;
    if (btwDialog && !interaction) {
      if (key.escape || isEnter(key, input)) {
        consume();
        controller.closeBtw();
      } else if (input === 'c' || input === 'C') {
        consume();
        controller.copyBtw();
      } else if (key.upArrow) {
        consume();
        controller.scrollBtw(-1);
      } else if (key.downArrow) {
        consume();
        controller.scrollBtw(1);
      } else if (key.pageUp) {
        consume();
        controller.scrollBtw(-Math.max(1, contentHeight - 8));
      } else if (key.pageDown) {
        consume();
        controller.scrollBtw(Math.max(1, contentHeight - 8));
      }
      return;
    }
    const reportDialog = state.report;
    if (reportDialog && !interaction) {
      if (key.escape || isEnter(key, input)) {
        consume();
        controller.closeReport();
      } else if (input === 'c' || input === 'C') {
        consume();
        controller.copyReport();
      } else if (key.upArrow) {
        consume();
        controller.scrollReport(-1);
      } else if (key.downArrow) {
        consume();
        controller.scrollReport(1);
      } else if (key.pageUp) {
        consume();
        controller.scrollReport(-Math.max(1, contentHeight - 8));
      } else if (key.pageDown) {
        consume();
        controller.scrollReport(Math.max(1, contentHeight - 8));
      }
      return;
    }
    const menu = state.menu;
    if (menu && !interaction) {
      const typing = Boolean(menu.input && menu.inputFocused);
      const listKeys = !typing || menu.search === true;
      if (key.escape || (menu.kind === 'palette' && key.ctrl && input === 'p')) {
        consume();
        controller.backMenu();
      } else if (menu.kind === 'sessions' && key.ctrl && (input === 'd' || input === 'D')) {
        consume();
        controller.sessionDeleteShortcut();
      } else if (menu.kind === 'sessions' && key.ctrl && (input === 'r' || input === 'R')) {
        consume();
        controller.sessionRenameShortcut();
      } else if (isEnter(key, input)) {
        consume();
        controller.chooseMenuItem();
      } else if (listKeys && (key.upArrow || key.downArrow)) {
        consume();
        controller.menuMove(key.upArrow ? -1 : 1);
      } else if (listKeys && (key.pageUp || key.pageDown)) {
        consume();
        controller.menuPage(key.pageUp ? -MENU_PAGE_ROWS : MENU_PAGE_ROWS);
      } else if (menu.tabs && (key.tab || key.leftArrow || key.rightArrow)) {
        consume();
        controller.nextMenuTab(key.leftArrow || key.shift ? -1 : 1);
      } else if (key.tab) {
        consume();
        if (menu.input && !menu.search && !menu.listHidden) controller.focusMenuInput(!typing);
      } else if (!typing && menu.multiple && input === ' ') {
        consume();
        controller.toggleMenuItem();
      } else if (!typing && menu.input && input === 'e') {
        consume();
        controller.focusMenuInput(true);
      }
      // Text editing belongs to the native <input>.
      return;
    }

    if (interaction) {
      if (interaction.type === 'approval') {
        const answerOptions = interaction.request.options?.length ?? 0;
        const answerSelecting =
          interaction.mode === 'answer' && !interaction.answerCustom && answerOptions > 0;
        const multiHost = interaction.request.kind === 'multi-host';
        const subtitle = Boolean(interaction.sessionTitle?.trim()) || multiHost;
        const answerRows =
          interaction.mode === 'answer'
            ? answerChoiceMaxRows(contentHeight, {
                multiHost,
                choices: answerOptions,
                subtitle,
                lines: answerChoiceLines(
                  interaction.request.options ?? [],
                  transcriptWidth,
                ),
              })
            : 0;
        const layout = approvalDialogLayout(
          transcriptWidth,
          contentHeight,
          approvalDetailText(interaction.request),
          { multiHost, answerRows, subtitle },
        );
        if (interaction.mode !== 'edit-plan' && !answerSelecting) {
          const maxScroll = layout.maxScroll;
          const pageRows = layout.viewport.rows;
          if (key.upArrow) {
            controller.scrollApprovalDetail(-1, maxScroll);
            return;
          }
          if (key.downArrow) {
            controller.scrollApprovalDetail(1, maxScroll);
            return;
          }
          if (key.pageUp) {
            controller.scrollApprovalDetail(-pageRows, maxScroll);
            return;
          }
          if (key.pageDown) {
            controller.scrollApprovalDetail(pageRows, maxScroll);
            return;
          }
          if (key.home) {
            controller.scrollApprovalDetail(-Number.MAX_SAFE_INTEGER, maxScroll);
            return;
          }
          if (key.end) {
            controller.scrollApprovalDetail(Number.MAX_SAFE_INTEGER, maxScroll);
            return;
          }
        }
        if (interaction.mode === 'edit-plan') {
          if (key.escape) {
            consume();
            controller.setApprovalMode('decide');
          } else if (key.ctrl && (input === 's' || input === 'S')) {
            consume();
            controller.submitApprovalAnswer();
          }
          // Text editing belongs to the native <textarea>.
          return;
        }
        if (interaction.mode === 'answer') {
          const options = interaction.request.options ?? [];
          if (!interaction.answerCustom && options.length > 0) {
            if (key.escape) {
              consume();
              controller.respondApproval(false);
            } else if (key.upArrow) {
              consume();
              controller.answerMove(-1);
            } else if (key.downArrow) {
              consume();
              controller.answerMove(1);
            } else if (key.pageUp || key.pageDown) {
              consume();
              const delta = key.pageUp ? -1 : 1;
              if (key.ctrl || !context.scrollAnswerList?.(delta)) {
                controller.scrollApprovalDetail(
                  key.pageUp ? -layout.viewport.rows : layout.viewport.rows,
                  layout.maxScroll,
                );
              }
            } else if (isEnter(key, input)) {
              consume();
              controller.chooseAnswer();
            }
            return;
          }
          if (key.escape) {
            consume();
            if (options.length > 0) controller.backToAnswerChoices();
            else controller.respondApproval(false);
          }
          // Custom answer editing belongs to the native <input>.
          return;
        }
        if (input === 'y' || input === 'Y') controller.respondApproval(true);
        else if (input === 'n' || input === 'N' || key.escape) controller.respondApproval(false);
        else if ((input === 'e' || input === 'E') && interaction.request.kind === 'plan') {
          controller.setApprovalMode('edit-plan');
        }
        return;
      }
      if (interaction.type === 'confirm') {
        if (input === 'y' || input === 'Y') controller.respondConfirm(true);
        else if (input === 'n' || input === 'N' || key.escape) controller.respondConfirm(false);
        return;
      }
      if (interaction.type === 'secret') {
        if (key.escape) {
          consume();
          controller.cancelInteraction();
        } else if (isEnter(key, input)) {
          consume();
          controller.submitSecret();
        } else if (key.backspace || key.delete) {
          consume();
          controller.setSecretValue(backspaceText(interaction.value));
        } else if (input && input !== '\r' && input !== '\n' && !key.ctrl && !key.meta) {
          consume();
          controller.setSecretValue(appendText(interaction.value, input));
        }
        return;
      }
      if (interaction.type === 'text-prompt') {
        if (key.escape) {
          consume();
          controller.cancelInteraction();
        } else if (isEnter(key, input)) {
          consume();
          controller.submitTextPrompt();
        }
        // Text editing belongs to the native <input>.
        return;
      }
      if (interaction.type === 'host-form') {
        if (key.escape) {
          consume();
          controller.cancelInteraction();
        } else if (key.tab) {
          consume();
          controller.hostFormNext(key.shift ? -1 : 1);
        } else if (key.upArrow) {
          consume();
          if (!controller.hostFormKeyPathMove(-1)) controller.hostFormNext(-1);
        } else if (key.downArrow) {
          consume();
          if (!controller.hostFormKeyPathMove(1)) controller.hostFormNext(1);
        } else if (isEnter(key, input)) {
          consume();
          const values = interaction.values;
          controller.cancelInteraction();
          controller.saveHostForm(interaction.mode, interaction.originalName, values);
        } else if (key.leftArrow) {
          if (controller.hostFormCycleAuth(-1)) consume();
        } else if (key.rightArrow) {
          if (controller.hostFormCycleAuth(1)) consume();
        }
        // Field editing belongs to the native <input>.
        return;
      }
      if (interaction.type === 'group-form') {
        if (key.escape) {
          consume();
          controller.cancelInteraction();
        } else if (isEnter(key, input)) {
          consume();
          controller.submitGroupPrompt();
        }
        // Name editing belongs to the native <input>.
        return;
      }
    }

    if (key.ctrl && key.tab) {
      consume();
      controller.cycleSessionTab(key.shift ? -1 : 1);
      return;
    }
    if (key.meta && /^[1-9]$/.test(input)) {
      consume();
      controller.selectSessionTabByIndex(Number(input) - 1);
      return;
    }
    if (key.ctrl && (input === 'p' || input === 'P')) {
      consume();
      controller.openMenu('palette');
      return;
    }
    if (key.ctrl && (input === 'o' || input === 'O')) {
      consume();
      if (context.toggleTurn) context.toggleTurn();
      else controller.toggleActiveTurn();
      return;
    }
    if (key.ctrl && (input === 'b' || input === 'B')) {
      consume();
      controller.toggleSidebar();
      return;
    }
    if (
      state.focus === 'input' &&
      (key.backspace || key.delete) &&
      context.deleteMention?.(key.backspace ? 'backward' : 'forward')
    ) {
      consume();
      return;
    }
    if (selectedSuggestion) {
      // Tab completes the highlighted command or mention. Enter runs a command
      // immediately; a mention is inserted into the prompt for editing.
      if (key.tab) {
        consume();
        if (context.chooseSuggestion) context.chooseSuggestion(selectedSuggestion, false);
        else controller.setInput(selectedSuggestion.insert);
        return;
      }
      if (isEnter(key, input)) {
        consume();
        if (context.chooseSuggestion) context.chooseSuggestion(selectedSuggestion, true);
        else {
          controller.setInput(selectedSuggestion.insert);
          controller.submitInput();
        }
        return;
      }
      if (key.upArrow) {
        consume();
        setSlashIndex((index) => (index + suggestions.length - 1) % suggestions.length);
        return;
      }
      if (key.downArrow) {
        consume();
        setSlashIndex((index) => (index + 1) % suggestions.length);
        return;
      }
    }
    if (key.tab && key.shift && !key.ctrl && !key.meta) {
      consume();
      controller.cycleApprovalMode();
      return;
    }
    if (
      key.escape &&
      state.taskRunning &&
      state.focus === 'input' &&
      suggestions.length === 0
    ) {
      consume();
      controller.requestCancelWithEscape();
      return;
    }
    const page = Math.max(1, rows - 9);
    if (key.pageUp) {
      consume();
      context.scrollTranscript?.(page);
      return;
    }
    if (key.pageDown) {
      consume();
      context.scrollTranscript?.(-page);
      return;
    }
    if (key.home && key.ctrl) {
      consume();
      context.scrollTranscriptTo?.('top');
      return;
    }
    if (key.end && key.ctrl) {
      consume();
      context.scrollTranscriptTo?.('bottom');
      return;
    }
    if (key.tab) {
      consume();
      controller.toggleFocus();
      return;
    }

    if (state.focus === 'sidebar') {
      if (key.upArrow) controller.sidebarMove(-1);
      else if (key.downArrow) controller.sidebarMove(1);
      else if (key.ctrl && key.leftArrow) context.resizeSidebar?.(-2);
      else if (key.ctrl && key.rightArrow) context.resizeSidebar?.(2);
      else if (input === ' ') controller.toggleSidebarTarget();
      else if (input === 'c') void controller.connectSelected();
      else if (input === 'x') void controller.disconnectSelected();
      else if (input === 'r') void controller.reconnectSelected();
      else if (input === 'a') controller.openHostForm('add');
      else if (input === 'e') controller.openHostForm('edit');
      else if (input === 'd') controller.requestDeleteHost();
      else if (input === 'g') context.openGroupPicker?.();
      else if (input === 'm') context.openMoveHostMenu?.();
      else if (input === 'n') context.createGroupPrompt?.();
      else if (key.home) context.scrollTranscriptTo?.('top');
      else if (key.end) context.scrollTranscriptTo?.('bottom');
      else if (key.escape) controller.setFocus('input');
      return;
    }

    if (key.ctrl && (input === 'u' || input === 'U')) {
      consume();
      controller.setInput('');
      return;
    }
    // Everything else in the prompt is native <textarea> editing: printable
    // characters, cursor movement, selection, backspace/delete, undo, and
    // paste. Enter submits through the textarea keybinding.
    if (key.upArrow) {
      if (!context.promptAtTop()) return;
      consume();
      controller.history(-1);
      return;
    }
    if (key.downArrow) {
      if (!context.promptAtBottom()) return;
      consume();
      controller.history(1);
      return;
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
    if (text) controller.setSecretValue(appendText(interaction.value, text));
  });
}
