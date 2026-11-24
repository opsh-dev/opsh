import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  MacOSScrollAccel,
  SyntaxStyle,
  type KeyBinding,
  type MouseEvent as OpenTuiMouseEvent,
  type ScrollAcceleration,
  type ScrollBoxRenderable,
  type TextareaRenderable,
} from '@opentui/core';
import { useRenderer, useSelectionHandler, useTerminalDimensions } from '@opentui/react';
import { AppController } from './AppController.js';
import { createOpshClipboard } from './clipboard.js';
import { PALETTE_COMMANDS } from './palette.js';
import { Header, InputBar } from './components/Chrome.js';
import { Sidebar } from './components/Sidebar.js';
import { Transcript, TranscriptViewState } from './components/Transcript.js';
import { Modal } from './components/Modal.js';
import { Toast } from './components/Toast.js';
import { Palette } from './components/Palette.js';
import { InfoBar } from './components/InfoBar.js';
import { CommandMenu } from './components/CommandMenu.js';
import { FloatingPanel } from './components/FloatingPanel.js';
import { HostsActionList, HostsWorkspace } from './components/HostsMenu.js';
import { ThemeMenu } from './components/ThemeMenu.js';
import { ThemeProvider } from './components/ThemeProvider.js';
import { caretProps } from './components/Caret.js';
import {
  SidebarMenu,
  collectionMenuItems,
  groupMenuItems,
  hostMenuItems,
  type SidebarMenuState,
} from './components/SidebarMenu.js';
import { groupOrder, hostGroup, UNGROUPED } from '../core/group.js';
import { isHostsWorkspaceKind } from './commandMenu.js';
import { isHostsInteraction } from './types.js';

type OpenSidebarMenu =
  | { kind: 'host'; host: string; index: number; x: number; y: number }
  | { kind: 'group'; group: string; x: number; y: number }
  | { kind: 'groups'; x: number; y: number }
  | { kind: 'move-host'; host: string; x: number; y: number }
  | { kind: 'collection'; x: number; y: number };
import { wrappedLineCount } from './input.js';
import { slashSuggestions } from './slash.js';
import { buildTranscriptTurns, TranscriptTurnCache } from './transcriptModel.js';
import { buildTranscriptRows, type TranscriptRow } from './transcriptRows.js';
import { computeLayout } from './layout.js';
import { useKeyBindings } from './keys.js';
import { opshTerminalTitle } from './terminalTitle.js';
import { textAttributes } from './components/style.js';
import { BREAKPOINTS, DIM_OPACITY, GLYPHS, OVERLAY, overlayWidth } from './design.js';
import {
  generateSyntax,
  modeForBackground,
  setSystemThemeFromPalette,
  subscribeThemes,
  themeModelFor,
  themeRevision,
  TRANSPARENT,
  type Mode,
} from './theme.js';

const PROMPT_KEY_BINDINGS: KeyBinding[] = [
  { name: 'return', action: 'submit' },
  { name: 'return', shift: true, action: 'newline' },
  { name: 'return', meta: true, action: 'newline' },
  { name: 'j', ctrl: true, action: 'newline' },
];

/**
 * OpenTUI's default wheel acceleration is linear (one row per event), which
 * feels sluggish because most terminals emit a single wheel event per notch.
 * Keep a two-row floor and accelerate sustained wheel bursts up to 12 rows.
 */
class TranscriptScrollAcceleration implements ScrollAcceleration {
  private readonly inner = new MacOSScrollAccel({ A: 1, tau: 3, maxMultiplier: 6 });

  tick(now?: number): number {
    return Math.min(12, Math.max(2, this.inner.tick(now) * 2));
  }

  reset(): void {
    this.inner.reset();
  }
}

/** A callback with a stable identity that always runs the latest closure. */
function useStableCallback<Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
): (...args: Args) => Result {
  const latest = useRef(callback);
  latest.current = callback;
  return React.useCallback((...args: Args) => latest.current(...args), []);
}

export function App(props: { controller: AppController; onExit: () => void }): React.ReactNode {
  const { controller, onExit } = props;
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const allHostsTargeted =
    state.targetExpression === 'all' ||
    (state.hosts.length > 0 && state.targetHosts.length === state.hosts.length);
  const renderer = useRenderer();
  const activeThemeId = state.themePreview ?? state.themeId;
  const [revision, setRevision] = useState(() => themeRevision());
  const [mode, setMode] = useState<Mode>(() => renderer.themeMode ?? 'dark');
  const theme = themeModelFor(activeThemeId, mode);
  const caret = caretProps(theme);
  React.useEffect(() => subscribeThemes(() => setRevision(themeRevision())), []);
  React.useEffect(() => {
    let disposed = false;
    renderer
      .getPalette({ size: 16, timeout: 500 })
      .then((colors) => {
        if (disposed) return;
        setSystemThemeFromPalette(colors);
        const background = colors.defaultBackground ?? colors.palette[0];
        if (background) setMode(modeForBackground(background));
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [renderer]);
  const syntaxStyle = React.useMemo(
    () => SyntaxStyle.fromStyles(generateSyntax(theme, 'transcript'), renderer.nativeScene),
    [renderer, theme],
  );
  // Final answers get a wider semantic palette so headings, inline code,
  // emphasis, and links are distinguishable instead of all reading as
  // white-plus-orange.
  const finalSyntaxStyle = React.useMemo(
    () => SyntaxStyle.fromStyles(generateSyntax(theme, 'final'), renderer.nativeScene),
    [renderer, theme],
  );
  React.useEffect(
    () => () => {
      syntaxStyle.destroy();
      finalSyntaxStyle.destroy();
    },
    [syntaxStyle, finalSyntaxStyle],
  );
  const { width: columns, height: rows } = useTerminalDimensions();
  const [slashIndex, setSlashIndex] = useState(0);
  const [sidebarMenu, setSidebarMenu] = useState<OpenSidebarMenu | null>(null);
  const [sidebarMenuIndex, setSidebarMenuIndex] = useState(0);
  const [transcriptScrollAcceleration] = React.useState(
    () => new TranscriptScrollAcceleration(),
  );
  const previousInput = useRef(state.input);
  const inputEditor = useRef<TextareaRenderable>(null);
  const transcriptScroll = useRef<ScrollBoxRenderable>(null);
  const hostsInteraction = isHostsInteraction(state.interaction);
  const hostMenu =
    state.commandMenu && isHostsWorkspaceKind(state.commandMenu.kind)
      ? state.commandMenu
      : undefined;
  const hostsWorkspace = Boolean(hostsInteraction || (hostMenu && !state.interaction));
  const normalInteraction = Boolean(state.interaction) && !hostsInteraction;
  const dimBackground =
    Boolean(state.commandMenu) ||
    Boolean(state.themeMenu) ||
    Boolean(state.palette) ||
    hostsInteraction;
  const dimOpacity = dimBackground ? DIM_OPACITY : 1;
  const overlayOpen =
    Boolean(state.palette) ||
    Boolean(state.interaction) ||
    Boolean(state.themeMenu) ||
    Boolean(state.commandMenu);
  // Menus and the command palette float over the transcript; they do not
  // replace it or hide the prompt. Non-host approval dialogs still take over
  // the pane. Host forms and confirmations render inside the /hosts workspace.
  const promptHidden = normalInteraction;
  const suggestions = React.useMemo(
    () =>
      state.focus === 'input' && !overlayOpen
        ? slashSuggestions(PALETTE_COMMANDS, state.input)
        : [],
    [state.focus, overlayOpen, state.input],
  );
  const selectedSuggestion = suggestions[Math.min(slashIndex, suggestions.length - 1)];

  // Header is a one-line bar with a rule underneath. InputBar has top and
  // bottom rules, a prompt row, a spacer, and one status row; input lines and
  // slash suggestions grow inside it. One terminal column is left unused on
  // each side: the right column avoids terminals that wrap when a frame writes
  // the final cell, and the left inset keeps the frame centered.
  const {
    appWidth,
    sidebarWidth,
    maxSidebar,
    paneGap,
    transcriptWidth,
    promptWidth,
    headerHeight,
    contentHeight,
    bodyHeight,
    maxInputLines,
  } = computeLayout(columns, rows, state.sidebarHidden, state.sidebarWidth);
  const overlayLeft = sidebarWidth + paneGap;
  const totalInputLines = Math.max(1, wrappedLineCount(state.input, promptWidth));
  const inputRows = Math.max(1, Math.min(maxInputLines, totalInputLines));
  // The open menu adds a row of separation below itself, so it needs one more
  // row of clearance than the prompt alone.
  const maxSuggestionRows = Math.max(
    1,
    Math.min(8, bodyHeight - inputRows - 1),
  );
  const suggestionRows =
    suggestions.length > 0 ? Math.min(suggestions.length, maxSuggestionRows) : 0;
  const transcriptInset = Math.max(
    0,
    suggestionRows + inputRows - 1 + (suggestionRows > 0 ? 1 : 0),
  );
  // Thinking stays in the model so the collapsed summary can count it, and the
  // expanded execution block shows the reasoning in place.
  const [turnCache] = useState(() => new TranscriptTurnCache());
  const [transcriptView] = useState(() => new TranscriptViewState());
  const previousRows = useRef<readonly TranscriptRow[]>([]);
  const transcriptRows = React.useMemo(() => {
    const rows = buildTranscriptRows(
      buildTranscriptTurns(state.transcript, state.turns, turnCache),
      { welcome: state.showWelcome, previous: previousRows.current },
    );
    previousRows.current = rows;
    return rows;
  }, [state.transcript, state.turns, state.showWelcome, turnCache]);
  const visibleBodyHeight = Math.max(1, bodyHeight - transcriptInset);

  useEffect(() => {
    setSlashIndex(0);
  }, [state.input]);

  useEffect(() => {
    const clipboard = createOpshClipboard(renderer);
    controller.setClipboard((text) => clipboard.writeText(text));
    return () => {
      controller.setClipboard(undefined);
      void clipboard.dispose();
    };
  }, [controller, renderer]);

  useEffect(() => {
    if (previousInput.current === state.input) return;
    previousInput.current = state.input;
    // Editing the prompt invalidates a native highlight over the old text.
    if (renderer.hasSelection) renderer.clearSelection();
  }, [renderer, state.input]);

  useEffect(() => {
    const editor = inputEditor.current;
    if (!editor || editor.plainText === state.input) return;
    // Controller-driven updates (history, slash completion, /clear, submit)
    // replace the native buffer and leave the cursor at the end.
    editor.setText(state.input);
    editor.gotoBufferEnd();
  }, [state.input]);

  useEffect(() => {
    if (state.exitRequested) onExit();
  }, [state.exitRequested, onExit]);

  useEffect(() => {
    if (!state.ready || !controller.terminalTitleEnabled()) return;
    renderer.setTerminalTitle(
      opshTerminalTitle(allHostsTargeted ? 'all' : state.targetExpression, state.targetHosts),
    );
  }, [renderer, controller, state.ready, allHostsTargeted, state.targetExpression, state.targetHosts]);

  const syncScrollBack = React.useCallback((): void => {
    const box = transcriptScroll.current;
    if (!box) return;
    const max = Math.max(0, Math.round(box.scrollHeight) - visibleBodyHeight);
    const scrollBack = Math.max(0, Math.min(max, max - Math.round(box.scrollTop)));
    if (scrollBack !== state.scrollBack) controller.update({ scrollBack });
  }, [controller, state.scrollBack, visibleBodyHeight]);

  useEffect(() => {
    const box = transcriptScroll.current;
    if (!box) return;
    const bar = box.verticalScrollBar;
    bar.on('change', syncScrollBack);
    return () => {
      bar.off('change', syncScrollBack);
    };
  }, [syncScrollBack]);

  const scrollTranscript = (delta: number): void => {
    transcriptScroll.current?.scrollBy(-delta);
    syncScrollBack();
  };
  const scrollTranscriptTo = (edge: 'top' | 'bottom'): void => {
    transcriptScroll.current?.scrollTo(edge === 'top' ? 0 : Number.POSITIVE_INFINITY);
    syncScrollBack();
  };
  const toggleTurn = useStableCallback((id?: string): void => {
    const box = transcriptScroll.current;
    const top = box?.scrollTop;
    const following = state.scrollBack === 0;
    controller.toggleTurn(id);
    // Expanding above the viewport must not move what the operator is reading.
    if (box && !following && top !== undefined) {
      box.afterLayout(() => {
        box.scrollTo(top);
        syncScrollBack();
      });
    }
  });

  useSelectionHandler((selection) => {
    try {
      // OpenTUI emits the selection when the drag finishes. A plain click
      // leaves a zero-length selection and must stay a click.
      const { anchor, focus } = selection;
      if (selection.isDragging || (anchor.x === focus.x && anchor.y === focus.y)) return;
      const text = selection.getSelectedText();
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
    sidebarMenuOpen: sidebarMenu !== null,
    sidebarMenuIndex,
    moveSidebarMenu: (delta) => {
      const length = menuItems.length;
      if (length === 0) return;
      setSidebarMenuIndex((index) => (index + delta + length) % length);
    },
    chooseSidebarMenu: () => {
      if (sidebarMenu) handleMenuSelect(sidebarMenuIndex);
    },
    closeSidebarMenu: () => setSidebarMenu(null),
    openGroupPicker: () => {
      if (overlayOpen) return;
      const groups = groupOrder(
        state.hosts.map((view) => view.host),
        state.groups,
      ).filter((group) => group !== UNGROUPED);
      if (groups.length === 0) return;
      controller.setFocus('sidebar');
      setSidebarMenuIndex(0);
      setSidebarMenu({ kind: 'groups', x: 2, y: 5 });
    },
    openMoveHostMenu: () => {
      if (overlayOpen) return;
      const host = state.hosts[state.sidebarIndex]?.host;
      if (!host) return;
      controller.setFocus('sidebar');
      setSidebarMenuIndex(0);
      setSidebarMenu({ kind: 'move-host', host: host.name, x: 2, y: 5 });
    },
    createGroupPrompt: () => {
      if (overlayOpen) return;
      controller.openGroupPrompt('create');
    },
    resizeSidebar: (delta) => {
      if (state.sidebarHidden) return;
      const base = controller.getSnapshot().sidebarWidth ?? sidebarWidth;
      controller.setSidebarWidth(
        Math.max(18, Math.min(base + delta, maxSidebar)),
      );
    },
    scrollTranscript,
    scrollTranscriptTo,
    toggleTurn,
  });

  const handlePromptMouseDown = (event: OpenTuiMouseEvent): void => {
    if (event.button === 0) controller.setFocus('input');
  };
  const handleSidebarMouseDown = useStableCallback((event: OpenTuiMouseEvent): void => {
    if (event.button !== 0 || overlayOpen) return;
    controller.setFocus('sidebar');
  });
  const handleAppMouseDown = (event: OpenTuiMouseEvent): void => {
    if (sidebarMenu) setSidebarMenu(null);
    if (event.button !== 0 || state.interaction) return;
    if (state.commandMenu) controller.closeCommandMenu();
    if (state.themeMenu) controller.closeThemes();
    if (state.palette) controller.closePalette();
  };
  const handleSidebarResize = useStableCallback((width: number): void => {
    if (overlayOpen) return;
    controller.setSidebarWidth(
      Math.max(18, Math.min(width, maxSidebar)),
    );
  });
  const handleSelectHost = useStableCallback((index: number): void => {
    if (overlayOpen) return;
    setSidebarMenu(null);
    controller.selectSidebarHost(index);
  });
  const handleHostMenu = useStableCallback((index: number, x: number, y: number): void => {
    if (overlayOpen) return;
    const host = state.hosts[index];
    if (!host) return;
    controller.selectSidebarHost(index);
    setSidebarMenuIndex(0);
    setSidebarMenu({ kind: 'host', host: host.host.name, index, x, y });
  });
  const handleGroupMenu = useStableCallback((group: string, x: number, y: number): void => {
    if (overlayOpen) return;
    controller.setFocus('sidebar');
    setSidebarMenuIndex(0);
    setSidebarMenu({ kind: 'group', group, x, y });
  });
  const handleCollectionMenu = useStableCallback((x: number, y: number): void => {
    if (overlayOpen) return;
    controller.setFocus('sidebar');
    setSidebarMenuIndex(0);
    setSidebarMenu({ kind: 'collection', x, y });
  });
  const handleMoveHost = useStableCallback((host: string, group: string | null): void => {
    if (overlayOpen) return;
    controller.moveHostToGroup(host, group);
  });
  const handleMoveGroup = useStableCallback((group: string, target: string | null): void => {
    if (overlayOpen) return;
    controller.moveGroup(group, target);
  });
  const handleMenuSelect = (index: number): void => {
    const menu = sidebarMenu;
    if (!menu) return;
    setSidebarMenu(null);
    if (menu.kind === 'host') {
      const action = hostMenuItems(
        state.targetHosts.includes(menu.host),
      )[index]?.id;
      switch (action) {
        case 'connect':
          void controller.connectSelected();
          break;
        case 'disconnect':
          void controller.disconnectSelected();
          break;
        case 'reconnect':
          void controller.reconnectSelected();
          break;
        case 'edit':
          controller.openHostForm('edit');
          break;
        case 'delete':
          controller.requestDeleteHost();
          break;
        case 'target':
          controller.toggleSidebarTarget();
          break;
      }
      return;
    }
    if (menu.kind === 'group') {
      const action = groupMenuItems()[index]?.id;
      switch (action) {
        case 'add':
          controller.openHostForm('add', { group: menu.group });
          break;
        case 'rename-group':
          controller.openGroupPrompt('rename', menu.group);
          break;
        case 'move-group-up':
          controller.shiftGroup(menu.group, -1);
          break;
        case 'move-group-down':
          controller.shiftGroup(menu.group, 1);
          break;
        case 'delete-group':
          controller.requestDeleteGroup(menu.group);
          break;
      }
      return;
    }
    if (menu.kind === 'groups') {
      const groups = groupOrder(
        state.hosts.map((view) => view.host),
        state.groups,
      ).filter((group) => group !== UNGROUPED);
      const group = groups[index];
      if (group) {
        setSidebarMenuIndex(0);
        setSidebarMenu({ kind: 'group', group, x: menu.x, y: menu.y });
      }
      return;
    }
    if (menu.kind === 'move-host') {
      const groups = groupOrder(
        state.hosts.map((view) => view.host),
        state.groups,
      );
      const group = groups[index];
      if (group) {
        controller.moveHostToGroup(
          menu.host,
          group === UNGROUPED ? null : group,
        );
      }
      return;
    }
    const action = collectionMenuItems()[index]?.id;
    switch (action) {
      case 'new-group':
        controller.openGroupPrompt('create');
        break;
      case 'add':
        controller.openHostForm('add');
        break;
    }
  };
  const menuGroups =
    sidebarMenu?.kind === 'groups' || sidebarMenu?.kind === 'move-host'
      ? groupOrder(
          state.hosts.map((view) => view.host),
          state.groups,
        )
      : [];
  const currentMenuHost =
    sidebarMenu?.kind === 'move-host'
      ? state.hosts.find((view) => view.host.name === sidebarMenu.host)?.host
      : undefined;
  const menuItems = sidebarMenu
    ? sidebarMenu.kind === 'host'
      ? hostMenuItems(state.targetHosts.includes(sidebarMenu.host))
      : sidebarMenu.kind === 'group'
        ? groupMenuItems()
        : sidebarMenu.kind === 'groups'
          ? menuGroups
              .filter((group) => group !== UNGROUPED)
              .map((group) => ({ id: 'pick-group' as const, label: group }))
          : sidebarMenu.kind === 'move-host'
            ? menuGroups.map((group) => ({
                id: 'move-host' as const,
                label: group,
                ...(currentMenuHost && hostGroup(currentMenuHost) === group
                  ? { description: 'current' }
                  : {}),
              }))
            : collectionMenuItems()
    : [];
  const menuView: SidebarMenuState | null = sidebarMenu
    ? {
        title:
          sidebarMenu.kind === 'host'
            ? sidebarMenu.host
            : sidebarMenu.kind === 'group'
              ? sidebarMenu.group
              : sidebarMenu.kind === 'groups'
                ? 'Groups'
                : sidebarMenu.kind === 'move-host'
                  ? `Move ${sidebarMenu.host}`
                  : 'Hosts',
        x: sidebarMenu.x,
        y: sidebarMenu.y,
      }
    : null;
  const handleInputChange = (): void => {
    const editor = inputEditor.current;
    if (editor && editor.plainText !== state.input) controller.setInput(editor.plainText);
  };

  const connected = state.hosts.filter((host) => host.status === 'connected').length;
  const targetExpression =
    state.targetExpression.length > 24
      ? `${state.targetExpression.slice(0, 23)}${GLYPHS.ellipsis}`
      : state.targetExpression;
  const showTargetExpression = transcriptWidth >= BREAKPOINTS.transcriptTarget;
  const targetStatus = allHostsTargeted
    ? `all hosts ${state.targetHosts.length}/${state.hosts.length}`
    : `target ${state.targetHosts.length}/${state.hosts.length}${
        state.targetExpression === 'manual' || !showTargetExpression
          ? ''
          : ` · ${targetExpression}`
      }`;

  if (state.startupError) {
    return (
      <ThemeProvider theme={activeThemeId} mode={mode} revision={revision}>
        <box flexDirection="column" padding={1} backgroundColor={theme.background.base}>
          <text attributes={textAttributes({ bold: true })} fg={theme.text.feedback.error.base}>
            opsh could not start
          </text>
          <text fg={theme.text.base}>{state.startupError}</text>
          <text fg={theme.text.faint}>Run "opsh --help" for usage. Config: ~/.config/opsh/config.yaml</text>
        </box>
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider theme={activeThemeId} mode={mode} revision={revision}>
      <box
        flexDirection="column"
        width={appWidth}
        height={rows}
        marginLeft={1}
        overflow="hidden"
        backgroundColor={theme.background.base}
        onMouseDown={handleAppMouseDown}
      >
      <Header
        width={appWidth}
        connected={connected}
        total={state.hosts.length}
        opacity={dimOpacity}
      />
      <box flexDirection="row" flexGrow={1} flexShrink={1} minHeight={0}>
        {sidebarWidth > 0 ? (
          <Sidebar
            hosts={state.hosts}
            groups={state.groups}
            targetHosts={state.targetHosts}
            index={state.sidebarIndex}
            focused={state.focus === 'sidebar'}
            width={sidebarWidth}
            height={contentHeight}
            opacity={dimOpacity}
            onMouseDown={handleSidebarMouseDown}
            onSelectHost={handleSelectHost}
            onHostMenu={handleHostMenu}
            onGroupMenu={handleGroupMenu}
            onCollectionMenu={handleCollectionMenu}
            onMoveHost={handleMoveHost}
            onMoveGroup={handleMoveGroup}
            onResize={handleSidebarResize}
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
          >
            {normalInteraction && state.interaction ? (
              <Modal
                interaction={state.interaction}
                width={transcriptWidth}
                height={contentHeight}
                onDetailScroll={(offset) => controller.setApprovalDetailScroll(offset)}
                onDraftChange={(text) => controller.setApprovalDraft(text)}
                onAnswerIndexChange={(index) => controller.setAnswerIndex(index)}
                onChooseAnswer={(index) => {
                  controller.setAnswerIndex(index);
                  controller.chooseAnswer();
                }}
                onAnswerChange={(value) => controller.setApprovalAnswer(value)}
                onSubmitAnswer={() => controller.submitApprovalAnswer()}
                onHostValueChange={(value) => controller.hostFormSetValue(value)}
                onGroupValueChange={(value) => controller.setGroupValue(value)}
                onSubmitGroup={() => controller.submitGroupPrompt()}
              />
            ) : (
              <scrollbox
                ref={transcriptScroll}
                height={visibleBodyHeight}
                flexShrink={0}
                opacity={dimOpacity}
                stickyScroll
                stickyStart="bottom"
                scrollY
                scrollAcceleration={transcriptScrollAcceleration}
                verticalScrollbarOptions={{ visible: false }}
                horizontalScrollbarOptions={{ visible: false }}
              >
                <Transcript
                  rows={transcriptRows}
                  scroll={transcriptScroll}
                  viewportHeight={visibleBodyHeight}
                  view={transcriptView}
                  syntaxStyle={syntaxStyle}
                  finalSyntaxStyle={finalSyntaxStyle}
                  onToggleTurn={toggleTurn}
                />
              </scrollbox>
            )}
          </box>
          {promptHidden ? null : (
            <box
              position="absolute"
              bottom={0}
              left={0}
              width={transcriptWidth}
              flexDirection="column"
              opacity={dimOpacity}
              onMouseDown={handlePromptMouseDown}
            >
              <InputBar
                width={transcriptWidth}
                inputRows={inputRows}
                totalInputLines={totalInputLines}
                editor={
                  <textarea
                    ref={inputEditor}
                    width={promptWidth}
                    height={inputRows}
                    focused={state.focus === 'input' && !overlayOpen}
                    wrapMode="word"
                    keyBindings={PROMPT_KEY_BINDINGS}
                    placeholder={
                      state.input.length === 0 && state.focus === 'input' && !overlayOpen
                        ? `Ask anything${GLYPHS.ellipsis}`
                        : undefined
                    }
                    backgroundColor={TRANSPARENT}
                    placeholderColor={theme.text.faint}
                    textColor={theme.text.base}
                    focusedTextColor={theme.text.base}
                    {...caret}
                    onContentChange={handleInputChange}
                    onSubmit={() => controller.submitInput()}
                  />
                }
                focused={state.focus === 'input' && !overlayOpen}
                targetLabel={targetStatus}
                modelLabel={state.modelId || state.modelLabel}
                effort={state.effort}
                approvalMode={state.approvalMode}
                approvalLocked={state.approvalLocked}
                scrollBack={state.scrollBack}
                suggestions={suggestions}
                suggestionIndex={Math.min(slashIndex, Math.max(0, suggestions.length - 1))}
                maxSuggestionRows={maxSuggestionRows}
                onSuggestionHover={(index) => setSlashIndex(index)}
                onSuggestionChoose={(index) => {
                  const entry = suggestions[index];
                  if (!entry) return;
                  setSlashIndex(index);
                  controller.setInput(entry.insert);
                  controller.submitInput();
                }}
              />
            </box>
          )}
        </box>
      </box>
      <box flexDirection="row" width={appWidth} height={1} flexShrink={0}>
        {sidebarWidth > 0 ? (
          <>
            <box
              width={sidebarWidth}
              flexShrink={0}
              border={['right']}
              borderColor={
                state.focus === 'sidebar'
                  ? theme.background.action.primary.focused
                  : theme.border.base
              }
              opacity={dimOpacity}
            />
            {paneGap > 0 ? <box width={paneGap} flexShrink={0} /> : null}
          </>
        ) : null}
        <InfoBar
          running={state.taskRunning}
          armed={state.cancelArmed}
          width={transcriptWidth}
          usage={state.usage}
          paused={promptHidden}
          opacity={dimOpacity}
        />
      </box>
      {overlayOpen && !state.interaction ? (
        <box
          position="absolute"
          top={0}
          left={0}
          width={appWidth}
          height={rows}
          zIndex={5}
          onMouseDown={(event) => {
            event.stopPropagation();
            handleAppMouseDown(event);
          }}
        />
      ) : null}
      {hostsWorkspace ? (
        <FloatingPanel width={transcriptWidth} height={contentHeight} top={headerHeight} left={overlayLeft}>
          <HostsWorkspace
            hosts={state.hosts}
            groups={state.groups}
            targetHosts={state.targetHosts}
            width={overlayWidth(transcriptWidth, OVERLAY.workspaceWidth)}
            maxHeight={Math.max(10, contentHeight)}
            menu={hostsInteraction ? undefined : hostMenu}
            showHints={!hostsInteraction}
            title={
              !hostsInteraction && hostMenu && hostMenu.kind !== 'hosts'
                ? hostMenu.title
                : 'Hosts'
            }
            hint={
              hostsInteraction
                ? 'Manage hosts and groups'
                : hostMenu?.hint ?? 'Manage hosts, connections, and groups'
            }
            right={({ width, height }) =>
              hostsInteraction && state.interaction ? (
                <Modal
                  frameless
                  interaction={state.interaction}
                  width={width}
                  height={height}
                  onDetailScroll={(offset) => controller.setApprovalDetailScroll(offset)}
                  onDraftChange={(text) => controller.setApprovalDraft(text)}
                  onAnswerIndexChange={(index) => controller.setAnswerIndex(index)}
                  onChooseAnswer={(index) => {
                    controller.setAnswerIndex(index);
                    controller.chooseAnswer();
                  }}
                  onAnswerChange={(value) => controller.setApprovalAnswer(value)}
                  onSubmitAnswer={() => controller.submitApprovalAnswer()}
                  onHostValueChange={(value) => controller.hostFormSetValue(value)}
                  onGroupValueChange={(value) => controller.setGroupValue(value)}
                  onSubmitGroup={() => controller.submitGroupPrompt()}
                />
              ) : hostMenu ? (
                <HostsActionList
                  menu={hostMenu}
                  maxRows={height}
                  onHover={(index) => controller.setCommandMenuIndex(index)}
                  onToggle={() => controller.toggleCommandMenuItem()}
                  onChoose={() => controller.chooseCommandMenuItem()}
                />
              ) : null
            }
          />
        </FloatingPanel>
      ) : !state.interaction && state.commandMenu ? (
        <FloatingPanel width={transcriptWidth} height={visibleBodyHeight} top={headerHeight} left={overlayLeft}>
          <CommandMenu
            menu={state.commandMenu}
            width={overlayWidth(transcriptWidth, OVERLAY.menuWidth)}
            maxHeight={Math.max(6, visibleBodyHeight - 2)}
            onHover={(index) => controller.setCommandMenuIndex(index)}
            onToggle={() => controller.toggleCommandMenuItem()}
            onChoose={() => controller.chooseCommandMenuItem()}
            onInputChange={(value) => controller.setCommandMenuInput(value)}
            onFocusInput={(focused) => controller.focusCommandMenuInput(focused)}
            onSubmitInput={() => controller.submitCommandMenuInput()}
          />
        </FloatingPanel>
      ) : null}
      {!state.interaction && !state.commandMenu && state.themeMenu ? (
        <FloatingPanel width={transcriptWidth} height={visibleBodyHeight} top={headerHeight} left={overlayLeft}>
          <ThemeMenu
            index={state.themeMenu.index}
            confirmed={state.themeId}
            width={overlayWidth(transcriptWidth, OVERLAY.menuWidth)}
            maxHeight={Math.max(8, visibleBodyHeight - 2)}
            onPreview={(index) => controller.previewTheme(index)}
            onSelect={(index) => {
              controller.previewTheme(index);
              controller.chooseTheme();
            }}
          />
        </FloatingPanel>
      ) : null}
      {!state.interaction && !state.commandMenu && !state.themeMenu && state.palette ? (
        <FloatingPanel width={transcriptWidth} height={visibleBodyHeight} top={headerHeight} left={overlayLeft}>
          <Palette
            view={state.paletteView}
            index={state.paletteIndex}
            width={overlayWidth(transcriptWidth, OVERLAY.listWidth)}
            maxHeight={Math.max(8, visibleBodyHeight - 2)}
            onChange={(index) => controller.setPaletteIndex(index)}
            onSelect={(index) => {
              controller.setPaletteIndex(index);
              controller.choosePalette();
            }}
            onViewChange={(view) => {
              if (state.paletteView !== view) controller.togglePaletteView();
            }}
          />
        </FloatingPanel>
      ) : null}
      {state.toast ? (
        <Toast
          toast={state.toast}
          maxWidth={Math.min(60, Math.max(12, appWidth - 6))}
        />
      ) : null}
      {menuView && sidebarMenu ? (
        <SidebarMenu
          key={`${sidebarMenu.kind}:${menuView.title}`}
          menu={menuView}
          items={menuItems}
          index={sidebarMenuIndex}
          appWidth={appWidth}
          rows={rows}
          onHover={setSidebarMenuIndex}
          onSelect={handleMenuSelect}
        />
      ) : null}
      </box>
    </ThemeProvider>
  );
}
