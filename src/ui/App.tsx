import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Box, Text, useApp, useInput, useStdout, useWindowSize } from 'ink';
import { AppController, PALETTE_COMMANDS } from './AppController.js';
import { Header, InputBar } from './components/Chrome.js';
import { Sidebar } from './components/Sidebar.js';
import { Transcript } from './components/Transcript.js';
import { Modal } from './components/Modal.js';
import { Toast } from './components/Toast.js';
import { promptTextWidth, textLength, visibleMultilineInput, wrappedLineCount } from './input.js';
import {
  approvalDialogLayout,
  approvalDialogWidth,
  approvalDetailText,
  answerChoiceLayout,
  answerChoiceMaxRows,
} from './approvalView.js';
import { slashSuggestions, suggestionWindow } from './slash.js';
import { completionChoices } from './completions.js';
import { buildTranscriptModel } from './transcriptLines.js';
import { groupTranscript } from './transcriptLayout.js';
import { KEY_BINDINGS } from './help.js';
import { MOUSE_TRACKING_OFF, MOUSE_TRACKING_ON } from './mouse.js';
import { opshTerminalTitle, writeTerminalTitle } from './terminalTitle.js';
import { theme } from './theme.js';

const PALETTE_COMMAND_WIDTH = Math.max(...PALETTE_COMMANDS.map((entry) => entry.command.length));
const PALETTE_KEY_WIDTH = Math.max(...KEY_BINDINGS.map((entry) => entry.keys.length));

function appendText(text: string, input: string): string {
  return text + input.replace(/\r/g, '\n');
}

function backspaceText(text: string): string {
  const chars = [...text];
  chars.pop();
  return chars.join('');
}

function isEnter(key: { return: boolean }, input: string): boolean {
  return key.return || input === '\r' || input === '\n';
}

export function App(props: { controller: AppController }): React.ReactElement {
  const { controller } = props;
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const allHostsTargeted =
    state.targetExpression === 'all' ||
    (state.hosts.length > 0 && state.targetHosts.length === state.hosts.length);
  const app = useApp();
  const { columns, rows } = useWindowSize();
  const { stdout } = useStdout();
  const [slashIndex, setSlashIndex] = useState(0);
  const [mouseCapture, setMouseCapture] = useState(true);
  const argumentChoices = React.useMemo(
    () => completionChoices(state.hosts, controller.availableModelIds()),
    [state.hosts, controller],
  );
  const suggestions =
    state.focus === 'input' && !state.palette && !state.interaction
      ? slashSuggestions(PALETTE_COMMANDS, state.input, argumentChoices)
      : [];
  const selectedSuggestion = suggestions[Math.min(slashIndex, suggestions.length - 1)];
  // Header is a one-line bar with a rule underneath. InputBar has top and
  // bottom rules plus one status row; input lines and slash suggestions grow
  // inside it. Leave the last terminal column unused. A few terminals wrap or
  // scroll when a frame writes the final cell, which clips the top border on
  // the first paint.
  const appWidth = Math.max(1, columns - 1);
  const requestedSidebar = Math.min(32, Math.max(21, Math.floor(appWidth * 0.25)));
  const maxSidebar = Math.max(0, appWidth - 41);
  const sidebarWidth =
    state.sidebarHidden || maxSidebar < 18 ? 0 : Math.min(requestedSidebar, maxSidebar);
  const paneGap = sidebarWidth > 0 ? 1 : 0;
  const transcriptWidth = Math.max(12, appWidth - sidebarWidth - paneGap);
  const promptWidth = promptTextWidth(transcriptWidth);
  const headerHeight = 2;
  const contentHeight = Math.max(1, rows - headerHeight);
  // Reserve one prompt line plus borders/status. A multiline prompt and the
  // slash menu grow upward over the transcript instead of shrinking it.
  const bodyHeight = Math.max(1, rows - headerHeight - 4);
  const maxInputLines = Math.max(1, Math.min(8, bodyHeight + 1));
  const inputView = visibleMultilineInput(state.input, state.inputCursor, promptWidth, maxInputLines);
  const maxSuggestionRows = Math.max(
    1,
    Math.min(8, bodyHeight + 1 - inputView.lines.length),
  );
  const suggestionRows =
    suggestions.length > 0 ? Math.min(suggestions.length, maxSuggestionRows) : 0;
  const transcriptInset = Math.max(0, suggestionRows + inputView.lines.length - 1);
  const visibleItems = React.useMemo(
    () =>
      state.showThinking
        ? state.transcript
        : state.transcript.filter((item) => item.kind !== 'thinking' || item.streaming),
    [state.transcript, state.showThinking],
  );
  const blocks = React.useMemo(() => groupTranscript(visibleItems), [visibleItems]);
  const model = React.useMemo(
    () => buildTranscriptModel(blocks, transcriptWidth, state.showThinking),
    [blocks, transcriptWidth, state.showThinking],
  );
  const maxScrollBack = Math.max(0, model.lines.length - bodyHeight);
  const clampedScrollBack = Math.max(0, Math.min(maxScrollBack, state.scrollBack));
  const topLine = maxScrollBack - clampedScrollBack;
  const visibleBodyHeight = Math.max(1, bodyHeight - transcriptInset);
  const overlayOpen = Boolean(state.interaction || state.palette);
  // The prompt is absolutely positioned at the bottom of the content area.
  // Its rows are: top border, suggestions, input lines, status, bottom border.
  const inputBarHeight = suggestionRows + inputView.lines.length + 3;
  const inputLinesTop = rows - inputBarHeight + 1 + suggestionRows;

  useEffect(() => {
    controller.setMaxScrollBack(maxScrollBack);
  }, [controller, maxScrollBack]);

  useEffect(() => {
    // Publish the committed transcript geometry for mouse hit testing.
    controller.setTranscriptView({
      lines: model.lines,
      left: sidebarWidth + paneGap,
      top: headerHeight,
      width: transcriptWidth,
      height: overlayOpen ? 0 : visibleBodyHeight,
      topLine,
    });
  }, [
    controller,
    model.lines,
    sidebarWidth,
    paneGap,
    headerHeight,
    transcriptWidth,
    overlayOpen,
    visibleBodyHeight,
    topLine,
  ]);

  useEffect(() => {
    controller.setInputView({
      left: sidebarWidth + paneGap,
      top: inputLinesTop,
      width: promptWidth,
      lines: overlayOpen ? 0 : inputView.lines.length,
      startLine: inputView.startLine,
    });
  }, [
    controller,
    sidebarWidth,
    paneGap,
    inputLinesTop,
    promptWidth,
    overlayOpen,
    inputView.lines.length,
    inputView.startLine,
  ]);

  useEffect(() => {
    setSlashIndex(0);
  }, [state.input]);

  useEffect(() => {
    // Some terminals report their dimensions just after the process starts.
    // Re-read once the event loop settles so the first frame is not laid out
    // for the fallback size until the user happens to resize the window.
    const id = setTimeout(() => stdout.emit('resize'), 150);
    return () => clearTimeout(id);
  }, [stdout]);

  useEffect(() => {
    if (state.exitRequested) app.exit();
  }, [state.exitRequested, app]);

  useEffect(() => {
    if (!state.ready || !controller.terminalTitleEnabled()) return;
    writeTerminalTitle(
      opshTerminalTitle(allHostsTargeted ? 'all' : state.targetExpression, state.targetHosts),
    );
  }, [controller, state.ready, allHostsTargeted, state.targetExpression, state.targetHosts]);

  useInput((input, key) => {
    if (state.exitRequested) return;

    if (
      key.escape &&
      (state.selection || state.inputSelection) &&
      !state.interaction &&
      !state.palette
    ) {
      controller.clearSelection();
      return;
    }

    if (key.ctrl && (input === 'c' || input === 'C')) {
      controller.ctrlC();
      return;
    }
    if (key.ctrl && (input === 'x' || input === 'X')) {
      controller.setInput('');
      return;
    }
    if (key.ctrl && (input === 'g' || input === 'G')) {
      controller.clearSelection();
      const next = !mouseCapture;
      process.stdout.write(next ? MOUSE_TRACKING_ON : MOUSE_TRACKING_OFF);
      setMouseCapture(next);
      if (next) {
        controller.exitSelectionMode();
        controller.showNotice('Mouse capture enabled. Drag to select and copy text; the wheel scrolls.');
      } else {
        controller.enterSelectionMode();
        controller.showNotice(
          'Mouse capture disabled and sidebar hidden for native selection. Drag with the terminal, then press Ctrl+G to restore.',
        );
      }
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

  if (state.startupError) {
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold color="red">
          opsh could not start
        </Text>
        <Text>{state.startupError}</Text>
        <Text dimColor>Run "opsh --help" for usage. Config: ~/.config/opsh/config.yaml</Text>
      </Box>
    );
  }

  const connected = state.hosts.filter((host) => host.status === 'connected').length;
  const paletteRows = Math.max(1, contentHeight - 5);
  const paletteWidth = Math.min(92, Math.max(12, transcriptWidth - 4));
  const paletteCommands = suggestionWindow(PALETTE_COMMANDS, state.paletteIndex, paletteRows);
  const paletteKeys = suggestionWindow(KEY_BINDINGS, state.paletteIndex, paletteRows);
  const paletteTotal = state.paletteView === 'commands' ? PALETTE_COMMANDS.length : KEY_BINDINGS.length;
  const paletteVisible =
    state.paletteView === 'commands' ? paletteCommands.items.length : paletteKeys.items.length;
  const paletteCounter =
    paletteTotal > paletteVisible ? ` · ${state.paletteIndex + 1}/${paletteTotal}` : '';
  const targetExpression =
    state.targetExpression.length > 24
      ? `${state.targetExpression.slice(0, 23)}…`
      : state.targetExpression;
  const showTargetExpression = transcriptWidth >= 64;
  const targetStatus = allHostsTargeted
    ? `all hosts ${state.targetHosts.length}/${state.hosts.length}`
    : `target ${state.targetHosts.length}/${state.hosts.length}${
        state.targetExpression === 'manual' || !showTargetExpression
          ? ''
          : ` · ${targetExpression}`
      }`;

  return (
    <Box flexDirection="column" width={appWidth} height={rows} overflow="hidden">
      <Header width={appWidth} connected={connected} total={state.hosts.length} usage={state.usage} />
      <Box flexDirection="row" flexGrow={1} flexShrink={1} minHeight={0}>
        {sidebarWidth > 0 ? (
          <Sidebar
            hosts={state.hosts}
            targetHosts={state.targetHosts}
            index={state.sidebarIndex}
            focused={state.focus === 'sidebar'}
            width={sidebarWidth}
            height={contentHeight}
          />
        ) : null}
        {paneGap > 0 ? <Box width={paneGap} flexShrink={0} /> : null}
        <Box
          flexDirection="column"
          width={transcriptWidth}
          flexGrow={0}
          flexShrink={0}
          minHeight={0}
          position="relative"
        >
          <Box
            flexDirection="column"
            height={contentHeight}
            flexShrink={0}
            minHeight={0}
            overflow="hidden"
          >
            {state.palette ? (
              <Box flexDirection="column" height={contentHeight} justifyContent="center" alignItems="center">
                <Box width={paletteWidth} flexDirection="column" borderStyle="single" borderColor={theme.border} paddingX={1}>
                  <Box justifyContent="space-between">
                    <Text bold color={theme.text}>
                      Command palette
                    </Text>
                    <Text color={theme.faint}>esc close</Text>
                  </Box>
                  <Box>
                    <Text
                      bold
                      underline={state.paletteView === 'commands'}
                      color={state.paletteView === 'commands' ? theme.accent : theme.muted}
                    >
                      Commands
                    </Text>
                    <Text color={theme.faint}> · </Text>
                    <Text
                      bold
                      underline={state.paletteView === 'keys'}
                      color={state.paletteView === 'keys' ? theme.accent : theme.muted}
                    >
                      Keys
                    </Text>
                  </Box>
                  {state.paletteView === 'commands'
                    ? paletteCommands.items.map((entry, offset) => {
                        const index = paletteCommands.start + offset;
                        const selected = index === state.paletteIndex;
                        return (
                          <Text key={entry.command} wrap="truncate-end">
                            <Text color={selected ? theme.accent : theme.faint}>{selected ? '› ' : '  '}</Text>
                            <Text bold={selected} color={theme.text}>
                              {entry.command.padEnd(PALETTE_COMMAND_WIDTH)}
                            </Text>
                            <Text color={theme.muted}> {entry.description}</Text>
                          </Text>
                        );
                      })
                    : paletteKeys.items.map((entry) => (
                        <Text key={entry.keys} wrap="truncate-end">
                          <Text color={theme.info}>{entry.keys.padEnd(PALETTE_KEY_WIDTH)}</Text>
                          <Text color={theme.muted}> {entry.description}</Text>
                        </Text>
                      ))}
                  <Text color={theme.faint}>
                    {state.paletteView === 'commands'
                      ? `↑/↓ select · Enter insert · Tab keys${paletteCounter}`
                      : `↑/↓ scroll · Tab commands${paletteCounter}`}
                  </Text>
                </Box>
              </Box>
            ) : state.interaction ? (
              <Modal interaction={state.interaction} width={transcriptWidth} height={contentHeight} />
            ) : (
              <Transcript
                lines={model.lines}
                height={visibleBodyHeight}
                topLine={topLine}
                selection={state.selection}
              />
            )}
          </Box>
          {state.interaction || state.palette ? null : (
            <Box position="absolute" bottom={0} left={0} width={transcriptWidth} flexDirection="column">
              <InputBar
                width={transcriptWidth}
                input={state.input}
                cursor={state.inputCursor}
                maxInputLines={maxInputLines}
                focused={state.focus === 'input'}
                targetLabel={targetStatus}
                modelLabel={state.modelId || state.modelLabel}
                effort={state.effort}
                approvalMode={state.approvalMode}
                approvalLocked={state.approvalLocked}
                running={state.taskRunning}
                scrollBack={state.scrollBack}
                suggestions={suggestions}
                suggestionIndex={Math.min(slashIndex, Math.max(0, suggestions.length - 1))}
                maxSuggestionRows={maxSuggestionRows}
                inputSelection={state.inputSelection}
              />
            </Box>
          )}
        </Box>
      </Box>
      {state.toast ? (
        <Toast toast={state.toast} maxWidth={Math.min(60, Math.max(12, appWidth - 6))} />
      ) : null}
    </Box>
  );
}
