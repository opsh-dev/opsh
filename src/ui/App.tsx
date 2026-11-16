import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { MouseEvent as OpenTuiMouseEvent } from '@opentui/core';
import { useRenderer, useSelectionHandler, useTerminalDimensions } from '@opentui/react';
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
import { opshTerminalTitle } from './terminalTitle.js';
import { textAttributes } from './components/style.js';
import { toOpshMouse } from './opentuiInput.js';

export function App(props: { controller: AppController; onExit: () => void }): React.ReactNode {
  const { controller, onExit } = props;
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const allHostsTargeted =
    state.targetExpression === 'all' ||
    (state.hosts.length > 0 && state.targetHosts.length === state.hosts.length);
  const renderer = useRenderer();
  const { width: columns, height: rows } = useTerminalDimensions();
  const [slashIndex, setSlashIndex] = useState(0);
  const [selecting, setSelecting] = useState(false);
  const frozenTranscript = useRef<typeof state.transcript | null>(null);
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
  // inside it. Leave the last terminal column unused for terminals that wrap
  // when a frame writes the final cell.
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
  const transcriptSource =
    selecting && frozenTranscript.current ? frozenTranscript.current : state.transcript;
  const visibleItems = React.useMemo(
    () =>
      state.showThinking
        ? transcriptSource
        : transcriptSource.filter((item) => item.kind !== 'thinking' || item.streaming),
    [transcriptSource, state.showThinking],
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
    controller.setClipboardWriter((text) => renderer.copyToClipboardOSC52(text));
    return () => controller.setClipboardWriter(undefined);
  }, [controller, renderer]);

  useEffect(() => {
    if (state.exitRequested) onExit();
  }, [state.exitRequested, onExit]);

  useEffect(() => {
    if (!state.ready || !controller.terminalTitleEnabled()) return;
    renderer.setTerminalTitle(
      opshTerminalTitle(allHostsTargeted ? 'all' : state.targetExpression, state.targetHosts),
    );
  }, [renderer, controller, state.ready, allHostsTargeted, state.targetExpression, state.targetHosts]);

  useSelectionHandler((selection) => {
    try {
      if (selection.isStart && selection.behavior === 'cell') return;
      const text = selection.getSelectedText();
      // copyToClipboard() leaves the event stack before touching the renderer.
      if (text.trim()) controller.copySelection(text);
    } catch (error) {
      // A selection copy failure must never terminate the TUI.
      controller.showToast(`Copy failed: ${(error as Error).message}`, 'error', 5000);
    }
  });

  useKeyBindings(controller, state, {
    transcriptWidth,
    contentHeight,
    rows,
    promptWidth,
    suggestions,
    ...(selectedSuggestion ? { selectedSuggestion } : {}),
    setSlashIndex,
    clearNativeSelection: () => {
      if (!renderer.hasSelection) return false;
      renderer.clearSelection();
      return true;
    },
  });

  if (state.startupError) {
    return (
      <box flexDirection="column" padding={1}>
        <text attributes={textAttributes({ bold: true })} fg="red">
          opsh could not start
        </text>
        <text>{state.startupError}</text>
        <text fg="#808080">Run "opsh --help" for usage. Config: ~/.config/opsh/config.yaml</text>
      </box>
    );
  }

  const handleMouse = (event: OpenTuiMouseEvent): void => {
    const translated = toOpshMouse(event);
    if (translated) controller.handleMouseEvent(translated);
  };
  const handleScroll = (event: OpenTuiMouseEvent): void => {
    if (!event.scroll) return;
    controller.scrollTranscript(event.scroll.direction === 'up' ? 3 : -3);
  };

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
    <box
      flexDirection="column"
      width={appWidth}
      height={rows}
      overflow="hidden"
      onMouseUp={() => {
        if (!selecting) return;
        setSelecting(false);
        frozenTranscript.current = null;
      }}
    >
      <Header width={appWidth} connected={connected} total={state.hosts.length} usage={state.usage} />
      <box flexDirection="row" flexGrow={1} flexShrink={1} minHeight={0}>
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
        {paneGap > 0 ? <box width={paneGap} flexShrink={0} /> : null}
        <box
          flexDirection="column"
          width={transcriptWidth}
          flexGrow={0}
          flexShrink={0}
          minHeight={0}
          position="relative"
        >
          <box
            flexDirection="column"
            height={contentHeight}
            flexShrink={0}
            minHeight={0}
            overflow="hidden"
            onMouseDown={(event) => {
              if (event.button !== 0) return;
              frozenTranscript.current = state.transcript;
              setSelecting(true);
            }}
            onMouseScroll={handleScroll}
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
              <Transcript lines={model.lines} height={visibleBodyHeight} topLine={topLine} />
            )}
          </box>
          {state.interaction || state.palette ? null : (
            <box
              position="absolute"
              bottom={0}
              left={0}
              width={transcriptWidth}
              flexDirection="column"
              onMouseDown={handleMouse}
              onMouseDrag={handleMouse}
              onMouseUp={handleMouse}
            >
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
            </box>
          )}
        </box>
      </box>
      {state.toast ? (
        <Toast toast={state.toast} maxWidth={Math.min(60, Math.max(12, appWidth - 6))} />
      ) : null}
    </box>
  );
}
