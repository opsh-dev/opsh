import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Box, Text, useApp, useStdout, useWindowSize } from 'ink';
import { AppController } from './AppController.js';
import { PALETTE_COMMANDS } from './palette.js';
import { Header, InputBar } from './components/Chrome.js';
import { Sidebar } from './components/Sidebar.js';
import { Transcript } from './components/Transcript.js';
import { Modal } from './components/Modal.js';
import { Toast } from './components/Toast.js';
import { Palette } from './components/Palette.js';
import { visibleMultilineInput } from './input.js';
import { slashSuggestions } from './slash.js';
import { completionChoices } from './completions.js';
import { buildTranscriptModel } from './transcriptLines.js';
import { groupTranscript } from './transcriptLayout.js';
import { computeLayout } from './layout.js';
import { useKeyBindings } from './keys.js';
import { opshTerminalTitle, writeTerminalTitle } from './terminalTitle.js';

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
  const {
    appWidth,
    sidebarWidth,
    paneGap,
    transcriptWidth,
    promptWidth,
    headerHeight,
    contentHeight,
    bodyHeight,
    maxInputLines,
  } = computeLayout(columns, rows, state.sidebarHidden);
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

  useKeyBindings(controller, state, {
    transcriptWidth,
    contentHeight,
    rows,
    promptWidth,
    suggestions,
    ...(selectedSuggestion ? { selectedSuggestion } : {}),
    setSlashIndex,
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
              <Palette
                view={state.paletteView}
                index={state.paletteIndex}
                width={Math.min(92, Math.max(12, transcriptWidth - 4))}
                height={contentHeight}
              />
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
