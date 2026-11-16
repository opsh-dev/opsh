import type { Dispatch, SetStateAction } from 'react';
import { decodePasteBytes } from '@opentui/core';
import { useKeyboard, usePaste } from '@opentui/react';
import { normalizeKey } from './keymap.js';
import type { AppController } from './AppController.js';
import {
  approvalDialogLayout,
  approvalDialogWidth,
  approvalDetailText,
  answerChoiceLayout,
  answerChoiceMaxRows,
} from './approvalView.js';
import { textLength, wrappedLineCount } from './input.js';
import type { Suggestion } from './slash.js';
import type { UIState } from './state.js';

export function appendText(text: string, input: string): string {
  return text + input.replace(/\r/g, '\n');
}

export function backspaceText(text: string): string {
  const chars = [...text];
  chars.pop();
  return chars.join('');
}

export function isEnter(key: { return: boolean }, input: string): boolean {
  return key.return || input === '\r' || input === '\n';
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

    if (key.escape && !state.interaction && !state.palette) {
      const hadNativeSelection = context.clearNativeSelection?.() ?? false;
      if (state.selection || state.inputSelection) {
        controller.clearSelection();
        return;
      }
      if (hadNativeSelection) return;
    }

    if (key.ctrl && (input === 'c' || input === 'C')) {
      controller.ctrlC();
      return;
    }
    if (key.ctrl && (input === 'x' || input === 'X')) {
      controller.setInput('');
      return;
    }
    // Palette takes precedence.
    if (state.palette) {
      if (key.escape || (key.ctrl && input === 'p')) controller.closePalette();
      else if (key.tab || key.leftArrow || key.rightArrow) controller.togglePaletteView();
      else if (key.upArrow) controller.paletteMove(-1);
      else if (key.downArrow) controller.paletteMove(1);
      else if (isEnter(key, input)) controller.choosePalette();
      return;
    }

    const interaction = state.interaction;
    if (interaction) {
      if (interaction.type === 'approval') {
        const answerOptions = interaction.request.options?.length ?? 0;
        const answerSelecting =
          interaction.mode === 'answer' && !interaction.answerCustom && answerOptions > 0;
        const multiHost = interaction.request.kind === 'multi-host';
        const dialogWidth = approvalDialogWidth(transcriptWidth);
        const answerRows =
          interaction.mode === 'answer'
            ? answerChoiceLayout(
                interaction.request.options ?? [],
                interaction.answerCustom,
                interaction.answerIndex,
                Math.max(10, dialogWidth - 4),
                answerChoiceMaxRows(contentHeight, { multiHost }),
              ).rows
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
          if (key.escape) controller.setApprovalMode('decide');
          else if (key.ctrl && (input === 's' || input === 'S')) controller.submitApprovalAnswer();
          else if (isEnter(key, input)) controller.approvalDraftInsert('\n');
          else if (key.upArrow) controller.approvalDraftMoveLine(-1);
          else if (key.downArrow) controller.approvalDraftMoveLine(1);
          else if (key.leftArrow) controller.approvalDraftMoveCursor(-1);
          else if (key.rightArrow) controller.approvalDraftMoveCursor(1);
          else if (key.home) controller.approvalDraftLineStart();
          else if (key.end) controller.approvalDraftLineEnd();
          else if (key.backspace) controller.approvalDraftBackspace();
          else if (key.delete) controller.approvalDraftDelete();
          else if (input && input !== '\r' && input !== '\n' && !key.ctrl && !key.meta) controller.approvalDraftInsert(input);
          return;
        }
        if (interaction.mode === 'answer') {
          const options = interaction.request.options ?? [];
          if (!interaction.answerCustom && options.length > 0) {
            if (key.escape) controller.respondApproval(false);
            else if (key.upArrow) controller.answerMove(-1);
            else if (key.downArrow) controller.answerMove(1);
            else if (isEnter(key, input)) controller.chooseAnswer();
            else if (key.pageUp || key.pageDown) {
              controller.scrollApprovalDetail(
                key.pageUp ? -layout.viewport.rows : layout.viewport.rows,
                layout.maxScroll,
              );
            }
            return;
          }
          if (key.escape) {
            if (options.length > 0) controller.backToAnswerChoices();
            else controller.respondApproval(false);
          } else if (isEnter(key, input)) controller.submitApprovalAnswer();
          else if (key.backspace || key.delete) controller.setApprovalAnswer(backspaceText(interaction.answer));
          else if (input && input !== '\r' && input !== '\n' && !key.ctrl && !key.meta) controller.setApprovalAnswer(appendText(interaction.answer, input));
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
        if (key.escape) controller.cancelInteraction();
        else if (isEnter(key, input)) controller.submitSecret();
        else if (key.backspace || key.delete) controller.setSecretValue(backspaceText(interaction.value));
        else if (input && input !== '\r' && input !== '\n' && !key.ctrl && !key.meta) controller.setSecretValue(appendText(interaction.value, input));
        return;
      }
      if (interaction.type === 'host-form') {
        if (key.escape) controller.cancelInteraction();
        else if (key.tab) controller.hostFormNext(key.shift ? -1 : 1);
        else if (key.upArrow) {
          if (!controller.hostFormKeyPathMove(-1)) controller.hostFormNext(-1);
        } else if (key.downArrow) {
          if (!controller.hostFormKeyPathMove(1)) controller.hostFormNext(1);
        }
        else if (isEnter(key, input)) {
          const values = interaction.values;
          controller.cancelInteraction();
          controller.saveHostForm(interaction.mode, interaction.originalName, values);
        } else if (key.leftArrow) {
          if (!controller.hostFormCycleAuth(-1)) controller.hostFormMoveCursor(-1);
        } else if (key.rightArrow) {
          if (!controller.hostFormCycleAuth(1)) controller.hostFormMoveCursor(1);
        } else if (key.home) controller.hostFormSetCursor(0);
        else if (key.end) controller.hostFormSetCursor(Number.MAX_SAFE_INTEGER);
        else if (key.backspace) controller.hostFormBackspace();
        else if (key.delete) controller.hostFormDelete();
        else if (input && input !== '\r' && input !== '\n' && !key.ctrl && !key.meta) {
          controller.hostFormInsert(input);
        }
        return;
      }
    }

    if (key.ctrl && (input === 'p' || input === 'P')) {
      controller.openPalette();
      return;
    }
    if (key.ctrl && (input === 'o' || input === 'O')) {
      controller.toggleLastOutput();
      return;
    }
    if (key.ctrl && (input === 't' || input === 'T')) {
      controller.toggleThinking();
      return;
    }
    if (key.ctrl && (input === 'b' || input === 'B')) {
      controller.toggleSidebar();
      return;
    }
    if (selectedSuggestion) {
      // Enter completes a partial command or argument instead of sending it.
      // Press Enter again once the prompt already holds the completed text.
      const completed =
        selectedSuggestion.kind === 'command'
          ? state.input === selectedSuggestion.label
          : state.input === selectedSuggestion.insert;
      if (key.tab || (key.return && !completed)) {
        controller.setInput(selectedSuggestion.insert);
        return;
      }
      if (key.upArrow) {
        setSlashIndex((index) => (index + suggestions.length - 1) % suggestions.length);
        return;
      }
      if (key.downArrow) {
        setSlashIndex((index) => (index + 1) % suggestions.length);
        return;
      }
    }
    const page = Math.max(1, rows - 9);
    if (key.pageUp) {
      controller.scrollTranscript(page);
      return;
    }
    if (key.pageDown) {
      controller.scrollTranscript(-page);
      return;
    }
    if (key.home && key.ctrl) {
      controller.scrollTranscript(Number.MAX_SAFE_INTEGER);
      return;
    }
    if (key.end && key.ctrl) {
      controller.scrollTranscript(-Number.MAX_SAFE_INTEGER);
      return;
    }
    if (key.tab) {
      controller.toggleFocus();
      return;
    }

    if (state.focus === 'sidebar') {
      if (key.upArrow) controller.sidebarMove(-1);
      else if (key.downArrow) controller.sidebarMove(1);
      else if (input === ' ') controller.toggleSidebarTarget();
      else if (input === 'c') void controller.connectSelected();
      else if (input === 'x') void controller.disconnectSelected();
      else if (input === 'r') void controller.reconnectSelected();
      else if (input === 'a') controller.openHostForm('add');
      else if (input === 'e') controller.openHostForm('edit');
      else if (input === 'd') controller.requestDeleteHost();
      else if (key.home) controller.scrollTranscript(Number.MAX_SAFE_INTEGER);
      else if (key.end) controller.scrollTranscript(-Number.MAX_SAFE_INTEGER);
      else if (key.escape) controller.setFocus('input');
      return;
    }

    if (key.return && (key.shift || key.meta)) {
      controller.insertInput('\n');
      return;
    }
    if (key.return) {
      controller.submitInput();
      return;
    }
    if (input === '\n' || input.includes('\n')) {
      // Ctrl+J and pasted multiline text insert a newline instead of submitting.
      controller.insertInput(input.replace(/\r/g, '\n'));
      return;
    }
    if (key.backspace) {
      controller.backspaceInput();
      return;
    }
    if (key.delete) {
      controller.deleteInput();
      return;
    }
    if (key.ctrl && (input === 'u' || input === 'U')) {
      controller.setInput('');
      return;
    }
    if (key.ctrl && (input === 'a' || input === 'A')) {
      controller.setInputCursor(0);
      return;
    }
    if (key.ctrl && (input === 'e' || input === 'E')) {
      controller.setInputCursor(textLength(state.input));
      return;
    }
    if (key.home) {
      controller.setInputCursor(0);
      return;
    }
    if (key.end) {
      controller.setInputCursor(textLength(state.input));
      return;
    }
    if (key.leftArrow) {
      controller.moveInputCursor(-1);
      return;
    }
    if (key.rightArrow) {
      controller.moveInputCursor(1);
      return;
    }
    if (key.upArrow) {
      if (state.input.includes('\n') || wrappedLineCount(state.input, promptWidth) > 1) {
        controller.moveInputCursorLine(-1, promptWidth);
      } else {
        controller.history(-1);
      }
      return;
    }
    if (key.downArrow) {
      if (state.input.includes('\n') || wrappedLineCount(state.input, promptWidth) > 1) {
        controller.moveInputCursorLine(1, promptWidth);
      } else {
        controller.history(1);
      }
      return;
    }
    if (input && input !== '\r' && input !== '\n' && !key.ctrl && !key.meta) {
      controller.insertInput(input.replace(/\r/g, '\n'));
    }
  });

  usePaste((event) => {
    if (state.exitRequested || state.palette) return;
    const text = decodePasteBytes(event.bytes).replace(/\r/g, '\n');
    if (!text) return;
    const interaction = state.interaction;
    if (interaction) {
      if (interaction.type === 'approval') {
        if (interaction.mode === 'edit-plan') controller.approvalDraftInsert(text);
        else if (interaction.mode === 'answer' && interaction.answerCustom) {
          controller.setApprovalAnswer(appendText(interaction.answer, text));
        }
      } else if (interaction.type === 'secret') {
        controller.setSecretValue(appendText(interaction.value, text));
      } else if (interaction.type === 'host-form') {
        controller.hostFormInsert(text);
      }
      return;
    }
    if (state.focus === 'input') controller.insertInput(text);
  });
}
