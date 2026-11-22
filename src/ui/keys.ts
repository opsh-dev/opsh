import type { Dispatch, SetStateAction } from 'react';
import { decodePasteBytes } from '@opentui/core';
import { useKeyboard, usePaste } from '@opentui/react';
import { normalizeKey } from './keymap.js';
import type { AppController } from './AppController.js';
import {
  approvalDialogLayout,
  approvalDetailText,
  answerChoiceMaxRows,
} from './approvalView.js';
import { wrappedLineCount } from './input.js';
import type { Suggestion } from './slash.js';
import type { UIState } from './state.js';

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
  /** Clear an OpenTUI native selection; returns whether one existed. */
  clearNativeSelection?: () => boolean;
  /** A sidebar context menu is open. The shared list owns navigation keys. */
  sidebarMenuOpen?: boolean;
  sidebarMenuIndex?: number;
  moveSidebarMenu?: (delta: number) => void;
  chooseSidebarMenu?: () => void;
  closeSidebarMenu?: () => void;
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
  /** Toggle a turn's execution block while keeping the current scroll position. */
  toggleTurn?: (id?: string) => void;
}

/**
 * All keyboard routing for the TUI: palette, modals, global shortcuts,
 * suggestions, sidebar navigation, and prompt editing. Kept out of `App.tsx`
 * so the JSX stays a layout description.
 */

export function useKeyBindings(
  controller: AppController,
  state: UIState,
  context: KeyBindingContext,
): void {
  const { transcriptWidth, contentHeight, rows, promptWidth, suggestions, selectedSuggestion, setSlashIndex } = context;

  useKeyboard((event) => {
    const { input, key } = normalizeKey(event);
    if (state.exitRequested) return;
    // Global handlers run before the focused OpenTUI editor. Claim app
    // shortcuts so they do not also edit or move inside the native textarea.
    const consume = (): void => event.preventDefault();

    if (key.escape && !state.interaction && !state.palette && !state.themeMenu) {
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
    if (context.sidebarMenuOpen) {
      if (key.escape) {
        consume();
        context.closeSidebarMenu?.();
      } else if (key.upArrow) {
        consume();
        context.moveSidebarMenu?.(-1);
      } else if (key.downArrow) {
        consume();
        context.moveSidebarMenu?.(1);
      } else if (key.pageUp) {
        consume();
        context.moveSidebarMenu?.(-5);
      } else if (key.pageDown) {
        consume();
        context.moveSidebarMenu?.(5);
      } else if (isEnter(key, input)) {
        consume();
        context.chooseSidebarMenu?.();
      }
      return;
    }
    if (state.themeMenu) {
      if (key.escape) {
        consume();
        controller.closeThemes();
      } else if (key.upArrow) {
        consume();
        controller.themeMove(-1);
      } else if (key.downArrow) {
        consume();
        controller.themeMove(1);
      } else if (isEnter(key, input)) {
        consume();
        controller.chooseTheme();
      }
      // Mouse hover/click is handled by the theme rows themselves.
      return;
    }
    // Palette takes precedence.
    if (state.palette) {
      if (key.escape || (key.ctrl && input === 'p')) {
        consume();
        controller.closePalette();
      } else if (key.tab || key.leftArrow || key.rightArrow) {
        consume();
        controller.togglePaletteView();
      } else if (key.upArrow) {
        consume();
        controller.paletteMove(-1);
      } else if (key.downArrow) {
        consume();
        controller.paletteMove(1);
      } else if (key.pageUp) {
        consume();
        controller.paletteMove(-5);
      } else if (key.pageDown) {
        consume();
        controller.paletteMove(5);
      } else if (isEnter(key, input)) {
        consume();
        controller.choosePalette();
      }
      return;
    }

    if (state.commandMenu && !state.interaction) {
      const menu = state.commandMenu;
      if (key.escape) {
        consume();
        controller.backCommandMenu();
        return;
      }
      if (menu.inputFocused && menu.input) {
        if (menu.search) {
          if (key.upArrow) {
            consume();
            controller.commandMenuMove(-1);
            return;
          }
          if (key.downArrow) {
            consume();
            controller.commandMenuMove(1);
            return;
          }
          if (key.pageUp) {
            consume();
            controller.commandMenuMove(-5);
            return;
          }
          if (key.pageDown) {
            consume();
            controller.commandMenuMove(5);
            return;
          }
          if (isEnter(key, input)) {
            consume();
            controller.chooseCommandMenuItem();
            return;
          }
          if (key.tab) {
            consume();
            return;
          }
          // The search field owns printable input and cursor movement.
          return;
        }
        if (key.tab && menu.items.length > 0) {
          consume();
          controller.focusCommandMenuInput(false);
          return;
        }
        if (isEnter(key, input)) {
          consume();
          controller.submitCommandMenuInput();
          return;
        }
        // Expression and command editing belongs to the native <input>.
        return;
      }
      if (key.upArrow) {
        consume();
        controller.commandMenuMove(-1);
        return;
      }
      if (key.downArrow) {
        consume();
        controller.commandMenuMove(1);
        return;
      }
      if (key.pageUp) {
        consume();
        controller.commandMenuMove(-5);
        return;
      }
      if (key.pageDown) {
        consume();
        controller.commandMenuMove(5);
        return;
      }
      if (menu.multiple && input === ' ') {
        consume();
        controller.toggleCommandMenuItem();
        return;
      }
      if (isEnter(key, input)) {
        consume();
        controller.chooseCommandMenuItem();
        return;
      }
      if (menu.input && (key.tab || input === 'e')) {
        consume();
        controller.focusCommandMenuInput(true);
        return;
      }
      return;
    }

    const interaction = state.interaction;
    if (interaction) {
      if (interaction.type === 'approval') {
        const answerOptions = interaction.request.options?.length ?? 0;
        const answerSelecting =
          interaction.mode === 'answer' && !interaction.answerCustom && answerOptions > 0;
        const multiHost = interaction.request.kind === 'multi-host';
        const answerRows =
          interaction.mode === 'answer'
            ? answerChoiceMaxRows(contentHeight, {
                multiHost,
                choices: answerOptions,
              })
            : 0;
        const layout = approvalDialogLayout(
          transcriptWidth,
          contentHeight,
          approvalDetailText(interaction.request),
          { multiHost, answerRows },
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
              controller.scrollApprovalDetail(
                key.pageUp ? -layout.viewport.rows : layout.viewport.rows,
                layout.maxScroll,
              );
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

    if (key.ctrl && (input === 'p' || input === 'P')) {
      consume();
      controller.openPalette();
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
    if (selectedSuggestion) {
      // Tab completes the highlighted command. Enter runs it immediately,
      // including when the prompt still holds a partial command name.
      if (key.tab) {
        consume();
        controller.setInput(selectedSuggestion.insert);
        return;
      }
      if (isEnter(key, input)) {
        consume();
        controller.setInput(selectedSuggestion.insert);
        controller.submitInput();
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
      if (state.input.includes('\n') || wrappedLineCount(state.input, promptWidth) > 1) return;
      consume();
      controller.history(-1);
      return;
    }
    if (key.downArrow) {
      if (state.input.includes('\n') || wrappedLineCount(state.input, promptWidth) > 1) return;
      consume();
      controller.history(1);
      return;
    }
  });

  usePaste((event) => {
    // Native textarea/input elements own paste for the prompt, plan, answer,
    // and host form. The masked secret prompt is rendered by opsh, so it
    // consumes paste here.
    if (state.exitRequested || state.palette) return;
    const interaction = state.interaction;
    if (!interaction || interaction.type !== 'secret') return;
    const text = decodePasteBytes(event.bytes).replace(/\r/g, '\n');
    if (text) controller.setSecretValue(appendText(interaction.value, text));
  });
}
