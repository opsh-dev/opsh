import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  CliRenderEvents,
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
import { createOpshClipboard } from './input/clipboard.js';
import { Header, InputBar, JumpToBottom } from './components/Chrome.js';
import { SessionTabs } from './components/SessionTabs.js';
import { Sidebar } from './components/Sidebar.js';
import { Transcript } from './components/Transcript.js';
import { TranscriptViewState } from './components/transcript/viewState.js';
import { BtwDialog } from './components/BtwDialog.js';
import { Modal } from './components/Modal.js';
import { ReportDialog } from './components/ReportDialog.js';
import { UpgradeDialog } from './components/UpgradeDialog.js';
import { Toast } from './components/Toast.js';
import { InfoBar } from './components/InfoBar.js';
import { Menu, MenuBody, menuActionGroups, type MenuHandlers } from './components/Menu.js';
import { FloatingPanel } from './components/FloatingPanel.js';
import { HostsWorkspace } from './components/HostsWorkspace.js';
import { FormBody, formActions, formTitle } from './components/FormBody.js';
import { ThemeProvider } from './components/ThemeProvider.js';
import { caretProps } from './components/Caret.js';
import { dismissesAnchoredMenu, menuRoot, menuTitle } from './menu/menu.js';
import { interactionForSession, isHostsInteraction } from './interaction/types.js';
import { wrappedLineCount } from './input/promptText.js';
import { slashSuggestions, type Suggestion } from './input/slash.js';
import {
  activeMention,
  insertMention,
  mentionDeletion,
  mentionRanges,
  mentionSuggestions,
  mentionTokensInText,
} from './input/mentions.js';
import { Workspace } from '../core/workspace.js';
import { buildTranscriptTurns, TranscriptTurnCache } from './transcript/transcriptModel.js';
import { buildTranscriptRows, type TranscriptRow } from './transcript/transcriptRows.js';
import { welcomeInfo } from './transcript/welcome.js';
import { computeLayout } from './layout.js';
import { useKeyBindings } from './input/keys.js';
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

/** Where menus opened from the sidebar keyboard shortcuts appear. */
const SIDEBAR_MENU_ANCHOR = { x: 2, y: 5 };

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
  // Mention tokens in the prompt use the accent hue so they read as references
  // rather than plain text. The style id is attached to native highlights.
  const mentionStyle = React.useMemo(
    () =>
      SyntaxStyle.fromStyles(
        { mention: { fg: theme.hue.accent[200], bold: true } },
        renderer.nativeScene,
      ),
    [renderer, theme],
  );
  React.useEffect(
    () => () => {
      syntaxStyle.destroy();
      finalSyntaxStyle.destroy();
      mentionStyle.destroy();
    },
    [syntaxStyle, finalSyntaxStyle, mentionStyle],
  );
  const { width: columns, height: rows } = useTerminalDimensions();
  const [slashIndex, setSlashIndex] = useState(0);
  const [mentionTokens, setMentionTokens] = useState<string[]>([]);
  const [inputCursor, setInputCursor] = useState(0);
  const [promptScrollY, setPromptScrollY] = useState(0);
  const pendingCursor = useRef<number | null>(null);
  const [transcriptScrollAcceleration] = React.useState(
    () => new TranscriptScrollAcceleration(),
  );
  const previousInput = useRef(state.input);
  const inputEditor = useRef<TextareaRenderable>(null);
  const transcriptScroll = useRef<ScrollBoxRenderable>(null);
  const answerScroll = useRef<ScrollBoxRenderable>(null);
  const interaction = interactionForSession(state.interaction, state.sessionId);
  const hostsInteraction = isHostsInteraction(interaction);
  const menu = state.menu;
  const hostMenu = menu && menuRoot(menu).kind === 'hosts' ? menu : undefined;
  // Context menus float at the pointer without dimming or blocking the app.
  const modalMenu = Boolean(menu && !menu.anchor);
  const hostsWorkspace = Boolean(hostsInteraction || (hostMenu && !interaction));
  const normalInteraction = Boolean(interaction) && !hostsInteraction;
  const btwDialog = state.btw;
  const reportDialog = state.report;
  const upgradeDialog = state.upgradeDialog;
  const textDialog = upgradeDialog ? undefined : (btwDialog ?? reportDialog);
  const btwRunning =
    state.btw?.status === 'loading' || state.btw?.status === 'streaming';
  const dimOpacity =
    modalMenu || hostsInteraction || Boolean(textDialog) || Boolean(upgradeDialog)
      ? DIM_OPACITY
      : 1;
  const overlayOpen =
    Boolean(interaction) || modalMenu || Boolean(textDialog) || Boolean(upgradeDialog);
  // Menus, the command palette, and `/btw` float over the transcript and keep
  // the prompt visible. Non-host approval dialogs still take over the pane.
  // Host forms and confirmations render inside the /hosts workspace.
  const promptHidden = normalInteraction;
  const mention = React.useMemo(
    () =>
      state.focus === 'input' && !overlayOpen
        ? activeMention(state.input, inputCursor)
        : undefined,
    [state.focus, overlayOpen, state.input, inputCursor],
  );
  const workspace = React.useMemo(() => {
    if (!state.workspaceRoot) return undefined;
    try {
      return new Workspace(state.workspaceRoot);
    } catch {
      return undefined;
    }
  }, [state.workspaceRoot]);
  const mentionItems = React.useMemo(() => {
    if (!mention || !workspace) return [];
    try {
      return mentionSuggestions(workspace, mention.query);
    } catch {
      return [];
    }
  }, [mention?.query, workspace]);
  const slashCommands = React.useMemo(
    () => controller.slashCommands(),
    [state.commandsRevision],
  );
  const suggestions = React.useMemo(() => {
    if (state.focus !== 'input' || overlayOpen) return [];
    return mention ? mentionItems : slashSuggestions(slashCommands, state.input);
  }, [state.focus, overlayOpen, mention, mentionItems, state.input, slashCommands]);
  const selectedSuggestion = suggestions[Math.min(slashIndex, suggestions.length - 1)];

  const chooseSuggestion = (entry: Suggestion, submit: boolean): void => {
    if (entry.kind === 'command') {
      controller.nav.setInput(entry.insert);
      if (submit) controller.nav.submitInput();
      return;
    }
    const editor = inputEditor.current;
    const input = editor?.plainText ?? controller.getSnapshot().input;
    const cursor = editor
      ? editor.editBuffer.cellOffsetToStringIndex(editor.cursorOffset)
      : inputCursor;
    const active = activeMention(input, cursor);
    if (!active) return;
    const inserted = insertMention(input, active, entry.insert);
    setMentionTokens((tokens) => {
      // Drop tokens that no longer occur before adding the new selection.
      const live = tokens.filter((token) => mentionRanges(input, [token]).length > 0);
      return live.includes(entry.insert) ? live : [...live, entry.insert];
    });
    if (inserted.input === input) {
      if (editor) {
        editor.cursorOffset = editor.editBuffer.stringIndexToCellOffset(inserted.cursor);
        setInputCursor(inserted.cursor);
      }
      return;
    }
    pendingCursor.current = inserted.cursor;
    controller.nav.setInput(inserted.input);
  };

  const deleteMention = (direction: 'backward' | 'forward'): boolean => {
    const editor = inputEditor.current;
    if (!editor || state.focus !== 'input' || overlayOpen) return false;
    if (editor.hasSelection()) return false;
    const cursor = editor.editBuffer.cellOffsetToStringIndex(editor.cursorOffset);
    const range = mentionDeletion(editor.plainText, cursor, direction, mentionTokens);
    if (!range) return false;
    const start = editor.editBuffer.offsetToPosition(
      editor.editBuffer.stringIndexToCellOffset(range.removeStart),
    );
    const end = editor.editBuffer.offsetToPosition(
      editor.editBuffer.stringIndexToCellOffset(range.removeEnd),
    );
    if (!start || !end) return false;
    editor.deleteRange(start.row, start.col, end.row, end.col);
    editor.setCursor(start.row, start.col);
    setInputCursor(range.removeStart);
    setMentionTokens((tokens) => tokens.filter((token) => token !== range.token));
    const next = editor.plainText;
    if (next !== controller.getSnapshot().input) controller.nav.setInput(next);
    return true;
  };

  // Header is a one-line bar with a rule underneath. The full-width session
  // strip adds a tab row and its own rule below it. InputBar has top and bottom
  // rules, a prompt row, a spacer, and one status row; input lines and
  // slash suggestions grow inside it. The root uses the whole terminal width;
  // each component keeps its own one-column inner padding so the content does
  // not touch the terminal border.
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
  } = computeLayout(
    columns,
    rows,
    state.sidebarHidden,
    state.sidebarWidth,
    state.sessionTabs.length > 0 ? 2 : 0,
  );
  const overlayLeft = sidebarWidth + paneGap;
  const overlayTop = headerHeight;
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
  const onboarding = React.useMemo(
    () => welcomeInfo(state),
    [state.modelId, state.modelLabel, state.hosts.length, state.targetHosts.length],
  );
  const transcriptRows = React.useMemo(() => {
    const rows = buildTranscriptRows(
      buildTranscriptTurns(state.transcript, state.turns, turnCache),
      { welcome: state.showWelcome, welcomeInfo: onboarding, previous: previousRows.current },
    );
    previousRows.current = rows;
    return rows;
  }, [state.transcript, state.turns, state.showWelcome, onboarding, turnCache]);
  const visibleBodyHeight = Math.max(1, bodyHeight - transcriptInset);

  const syncInputCursor = (): void => {
    const editor = inputEditor.current;
    if (editor) {
      setInputCursor(editor.editBuffer.cellOffsetToStringIndex(editor.cursorOffset));
      setPromptScrollY(editor.scrollY);
    }
  };

  useEffect(() => {
    if (totalInputLines <= inputRows) {
      setPromptScrollY(0);
      return;
    }
    const editor = inputEditor.current;
    if (!editor) return;
    const sync = (): void => {
      setPromptScrollY((current) => {
        const next = editor.scrollY;
        return next === current ? current : next;
      });
    };
    sync();
    renderer.on(CliRenderEvents.FRAME, sync);
    return () => {
      renderer.off(CliRenderEvents.FRAME, sync);
    };
  }, [renderer, totalInputLines, inputRows]);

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
    const historyCursor = controller.takePromptCursor();
    if (historyCursor !== undefined) {
      setMentionTokens(mentionTokensInText(state.input));
    }
    const editor = inputEditor.current;
    if (!editor || editor.plainText === state.input) return;
    // Controller-driven updates (history, slash completion, /clear, submit)
    // replace the native buffer. History recalls place the caret at the start
    // going back and at the end going forward; other insertions place it
    // explicitly, and everything else leaves it at the end.
    editor.setText(state.input);
    const target = pendingCursor.current;
    pendingCursor.current = null;
    if (historyCursor === 'start') {
      editor.cursorOffset = 0;
    } else if (historyCursor === 'end') {
      editor.cursorOffset = editor.editBuffer.stringIndexToCellOffset(state.input.length);
    } else if (target !== null) {
      const clamped = Math.max(0, Math.min(target, state.input.length));
      editor.cursorOffset = editor.editBuffer.stringIndexToCellOffset(clamped);
    } else {
      editor.gotoBufferEnd();
    }
    syncInputCursor();
  }, [state.input]);

  useEffect(() => {
    if (state.input !== '') return;
    setMentionTokens((tokens) => (tokens.length === 0 ? tokens : []));
  }, [state.input]);

  useEffect(() => {
    const editor = inputEditor.current;
    if (!editor) return;
    // `setText` drops native highlights, so repaint tracked mentions whenever
    // the prompt text, tokens, theme, or mounted editor changes.
    editor.clearAllHighlights();
    const styleId = mentionStyle.getStyleId('mention');
    if (styleId === null) return;
    for (const range of mentionRanges(state.input, mentionTokens)) {
      const start = editor.editBuffer.stringIndexToCellOffset(range.start);
      const end = editor.editBuffer.stringIndexToCellOffset(range.end);
      if (end > start) editor.addHighlightByCharRange({ start, end, styleId });
    }
  }, [state.input, mentionTokens, mentionStyle, promptHidden, state.sessionId]);

  useEffect(() => {
    if (menu || interaction) return;
    // Anchored menus can mount a native input without hiding the prompt. When
    // the menu closes, that input unmounts and the prompt must take focus back.
    if (state.focus === 'input') inputEditor.current?.focus();
  }, [menu, interaction, state.focus]);

  useEffect(() => {
    if (state.exitRequested) onExit();
  }, [state.exitRequested, onExit]);

  useEffect(() => {
    if (!state.ready || !controller.terminalTitleEnabled()) return;
    renderer.setTerminalTitle(
      opshTerminalTitle(allHostsTargeted ? 'all' : state.targetExpression, state.targetHosts),
    );
  }, [renderer, controller, state.ready, allHostsTargeted, state.targetExpression, state.targetHosts]);

  const syncScrollBack = useStableCallback((): void => {
    const box = transcriptScroll.current;
    if (!box) return;
    const max = Math.max(0, Math.round(box.scrollHeight) - visibleBodyHeight);
    const scrollBack = Math.max(0, Math.min(max, max - Math.round(box.scrollTop)));
    if (scrollBack !== controller.getSnapshot().scrollBack) controller.update({ scrollBack });
  });

  // Approval and credential dialogs replace the transcript pane, so closing one
  // mounts a new scrollbox that needs its own listener.
  useEffect(() => {
    const box = transcriptScroll.current;
    if (!box) return;
    const bar = box.verticalScrollBar;
    bar.on('change', syncScrollBack);
    box.afterLayout(syncScrollBack);
    return () => {
      bar.off('change', syncScrollBack);
    };
  }, [syncScrollBack, normalInteraction]);

  // The controller asks to follow new output by resetting `scrollBack`.
  useEffect(() => {
    if (controller.getSnapshot().scrollBack > 0) return;
    transcriptScroll.current?.scrollTo(Number.POSITIVE_INFINITY);
  }, [controller, state.scrollBack]);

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
    controller.nav.toggleTurn(id);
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
    suggestions,
    ...(selectedSuggestion ? { selectedSuggestion } : {}),
    setSlashIndex,
    chooseSuggestion,
    deleteMention,
    clearNativeSelection: () => {
      if (!renderer.hasSelection) return false;
      renderer.clearSelection();
      return true;
    },
    openGroupPicker: () => {
      controller.nav.setFocus('sidebar');
      controller.openMenu('groups', {}, SIDEBAR_MENU_ANCHOR);
    },
    openMoveHostMenu: () => {
      const host = controller.nav.selectedHostName();
      if (!host) return;
      controller.nav.setFocus('sidebar');
      controller.openMenu('group-target', { host }, SIDEBAR_MENU_ANCHOR);
    },
    createGroupPrompt: () => {
      if (overlayOpen) return;
      controller.dialogs.openGroupPrompt('create');
    },
    resizeSidebar: (delta) => {
      if (state.sidebarHidden) return;
      const base = controller.getSnapshot().sidebarWidth ?? sidebarWidth;
      controller.nav.setSidebarWidth(
        Math.max(18, Math.min(base + delta, maxSidebar)),
      );
    },
    scrollTranscript,
    scrollTranscriptTo,
    scrollAnswerList: (delta) => {
      const box = answerScroll.current;
      if (!box || box.viewport.height <= 0 || box.scrollHeight <= box.viewport.height) return false;
      box.scrollBy(delta, 'viewport');
      return true;
    },
    toggleTurn,
    promptAtTop: () => {
      const editor = inputEditor.current;
      if (!editor) return true;
      return editor.scrollY + editor.visualCursor.visualRow === 0;
    },
    promptAtBottom: () => {
      const editor = inputEditor.current;
      if (!editor) return true;
      return (
        editor.scrollY + editor.visualCursor.visualRow >=
        Math.max(0, editor.virtualLineCount - 1)
      );
    },
  });

  // Covers the whole right pane: a click in the transcript or the prompt
  // returns the keyboard to the prompt.
  const handlePaneMouseDown = (event: OpenTuiMouseEvent): void => {
    if (event.button !== 0 || overlayOpen) return;
    controller.nav.setFocus('input');
  };
  const handleSidebarMouseDown = useStableCallback((event: OpenTuiMouseEvent): void => {
    if (event.button !== 0 || overlayOpen) return;
    controller.closeMenu();
    controller.nav.setFocus('sidebar');
  });
  const handleAppMouseDown = (event: OpenTuiMouseEvent): void => {
    // A floating menu has no backdrop, so either press dismisses it. Do this
    // before the selection guard: OpenTUI starts a text selection on the press
    // that lands in the transcript, before the event reaches the root.
    if (dismissesAnchoredMenu(menu, event.button)) controller.closeMenu();
    if (event.button !== 0) return;
    if (renderer.hasSelection) return;
    if (interaction) {
      controller.dialogs.cancelInteraction();
      return;
    }
    if (state.upgradeDialog) {
      controller.updates.respond(false);
      return;
    }
    if (state.btw) {
      controller.views.close('btw');
      return;
    }
    if (state.report) {
      controller.views.close('report');
      return;
    }
    if (menu && !menu.anchor) controller.closeMenu();
  };
  const handleSidebarResize = useStableCallback((width: number): void => {
    if (overlayOpen) return;
    controller.nav.setSidebarWidth(
      Math.max(18, Math.min(width, maxSidebar)),
    );
  });
  const handleSelectHost = useStableCallback((index: number): void => {
    if (overlayOpen) return;
    controller.closeMenu();
    controller.nav.selectSidebarHost(index);
  });
  const handleHostMenu = useStableCallback((index: number, x: number, y: number): void => {
    if (overlayOpen) return;
    const host = state.hosts[index];
    if (!host) return;
    controller.nav.selectSidebarHost(index);
    controller.openMenu('host-actions', { host: host.host.name }, { x, y });
  });
  const handleGroupMenu = useStableCallback((group: string, x: number, y: number): void => {
    if (overlayOpen) return;
    controller.nav.setFocus('sidebar');
    controller.openMenu('group-actions', { group }, { x, y });
  });
  const handleCollectionMenu = useStableCallback((x: number, y: number): void => {
    if (overlayOpen) return;
    controller.nav.setFocus('sidebar');
    controller.openMenu('sidebar-actions', {}, { x, y });
  });
  const handleSessionTabMenu = useStableCallback((id: string, x: number, y: number): void => {
    if (overlayOpen) return;
    const tab = state.sessionTabs.find((entry) => entry.id === id);
    if (!tab) return;
    controller.openMenu('tab-actions', { sessionId: id, sessionTitle: tab.title }, { x, y });
  });
  const handleTurnMenu = useStableCallback((turnId: string, x: number, y: number): void => {
    if (overlayOpen) return;
    controller.openMenu('turn-actions', { turnId }, { x, y });
  });
  const handleMoveHost = useStableCallback((host: string, group: string | null): void => {
    if (overlayOpen) return;
    controller.hostsUi.moveHostToGroup(host, group);
  });
  const handleMoveGroup = useStableCallback((group: string, target: string | null): void => {
    if (overlayOpen) return;
    controller.hostsUi.moveGroup(group, target);
  });
  const menuHandlers: MenuHandlers = {
    onHover: (index) => controller.menu.setIndex(index),
    onToggle: () => controller.menu.toggle(),
    onChoose: () => controller.chooseMenuItem(),
    onInputChange: (value) => controller.menu.setInput(value),
    onFocusInput: (focused) => controller.menu.focusInput(focused),
    onTab: (tab) => controller.menu.switchTab(tab),
    onBack: () => controller.backMenu(),
    onRename: () => controller.sessionShortcuts.sessionRenameShortcut(),
    onDelete: () =>
      state.menu?.kind === 'runbook'
        ? controller.runbookShortcuts.runbookDeleteShortcut()
        : controller.sessionShortcuts.sessionDeleteShortcut(),
  };
  const hostsForm =
    hostsInteraction && interaction && interaction.type !== 'approval'
      ? interaction
      : undefined;
  const hostsActions = hostsForm
    ? formActions(hostsForm, {
        onCancel: () => controller.dialogs.cancelInteraction(),
        onSubmit:
          hostsForm.type === 'host-form'
            ? () => controller.dialogs.submitHostForm()
            : hostsForm.type === 'group-form'
              ? () => controller.dialogs.submitGroupPrompt()
              : hostsForm.type === 'text-prompt'
                ? () => controller.dialogs.submitTextPrompt()
                : hostsForm.type === 'secret'
                  ? () => controller.dialogs.submitSecret()
                  : undefined,
        onConfirm: (approved) => controller.dialogs.respondConfirm(approved),
      })
    : hostMenu
      ? menuActionGroups(hostMenu, menuHandlers)
      : undefined;
  const hostsClose = hostsForm
    ? () => controller.dialogs.cancelInteraction()
    : () => controller.backMenu();
  const handleInputChange = (): void => {
    const editor = inputEditor.current;
    if (!editor) return;
    syncInputCursor();
    if (editor.plainText !== state.input) controller.nav.setInput(editor.plainText);
  };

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
        overflow="hidden"
        backgroundColor={theme.background.base}
        onMouseDown={handleAppMouseDown}
      >
      <Header
        width={appWidth}
        server={state.serverStatus}
        update={state.update}
        opacity={dimOpacity}
      />
      {state.sessionTabs.length > 0 ? (
        <SessionTabs
          tabs={state.sessionTabs}
          activeId={state.sessionId}
          width={appWidth}
          opacity={dimOpacity}
          transition={state.sessionTabTransition}
          onSelect={(id) => controller.selectSessionTab(id)}
          onNew={() => void controller.sessions.newSession()}
          onHide={(id) => void controller.sessions.hide(id)}
          onMenu={handleSessionTabMenu}
          onPress={() => controller.closeMenu()}
        />
      ) : null}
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
          onMouseDown={handlePaneMouseDown}
        >
          <box
            flexDirection="column"
            height={contentHeight}
            flexShrink={0}
            minHeight={0}
            overflow="hidden"
          >
            {normalInteraction && interaction ? (
              <Modal
                interaction={interaction}
                width={transcriptWidth}
                height={contentHeight}
                onDetailScroll={(offset) => controller.dialogs.setApprovalDetailScroll(offset)}
                onDraftChange={(text) => controller.dialogs.setApprovalDraft(text)}
                onAnswerIndexChange={(index) => controller.dialogs.setAnswerIndex(index)}
                onChooseAnswer={(index) => {
                  controller.dialogs.setAnswerIndex(index);
                  controller.dialogs.chooseAnswer();
                }}
                onAnswerChange={(value) => controller.dialogs.setApprovalAnswer(value)}
                onSubmitAnswer={() => controller.dialogs.submitApprovalAnswer()}
                answerScrollRef={answerScroll}
                onHostValueChange={(value) => controller.dialogs.hostFormSetValue(value)}
                onHostChooseChoice={(value) => controller.dialogs.hostFormChooseChoice(value)}
                onHostFocusField={(index) => controller.dialogs.hostFormFocus(index)}
                onGroupValueChange={(value) => controller.dialogs.setGroupValue(value)}
                onSubmitGroup={() => controller.dialogs.submitGroupPrompt()}
                onTextValueChange={(value) => controller.dialogs.setTextPromptValue(value)}
                onSubmitText={() => controller.dialogs.submitTextPrompt()}
                onSubmitSecret={() => controller.dialogs.submitSecret()}
                onApprove={() => controller.dialogs.respondApproval(true)}
                onApproveForTask={() => controller.dialogs.approveForTask()}
                onDeny={() => controller.dialogs.respondApproval(false)}
                onEditPlan={() => controller.dialogs.setApprovalMode('edit-plan')}
                onBack={() => {
                  if (interaction.type !== 'approval') return;
                  if (interaction.mode === 'answer') controller.dialogs.backToAnswerChoices();
                  else controller.dialogs.setApprovalMode('decide');
                }}
                onSavePlan={() => controller.dialogs.submitApprovalAnswer()}
                onConfirm={(approved) => controller.dialogs.respondConfirm(approved)}
                onCancelInteraction={() => controller.dialogs.cancelInteraction()}
                onSaveHostForm={() => controller.dialogs.submitHostForm()}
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
                  onTurnMenu={handleTurnMenu}
                />
              </scrollbox>
            )}
          </box>
          {!promptHidden && state.scrollBack > 0 ? (
            <JumpToBottom
              top={visibleBodyHeight - 1}
              width={transcriptWidth}
              opacity={dimOpacity}
              onJump={() => scrollTranscriptTo('bottom')}
            />
          ) : null}
          {promptHidden ? null : (
            <box
              position="absolute"
              bottom={0}
              left={0}
              width={transcriptWidth}
              flexDirection="column"
              opacity={dimOpacity}
            >
              <InputBar
                width={transcriptWidth}
                inputRows={inputRows}
                totalInputLines={totalInputLines}
                showPromptMarker={totalInputLines <= inputRows || promptScrollY === 0}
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
                    syntaxStyle={mentionStyle}
                    {...caret}
                    onContentChange={handleInputChange}
                    onCursorChange={syncInputCursor}
                    onSubmit={() => controller.nav.submitInput()}
                  />
                }
                focused={state.focus === 'input' && !overlayOpen}
                targetLabel={targetStatus}
                branchLabel={state.branchLabel}
                modelLabel={state.modelId || state.modelLabel}
                effort={state.effort}
                approvalMode={state.approvalMode}
                approvalLocked={state.approvalLocked}
                btwRunning={btwRunning}
                suggestions={suggestions}
                suggestionIndex={Math.min(slashIndex, Math.max(0, suggestions.length - 1))}
                maxSuggestionRows={maxSuggestionRows}
                onSuggestionHover={(index) => setSlashIndex(index)}
                onSuggestionChoose={(index) => {
                  const entry = suggestions[index];
                  if (!entry) return;
                  setSlashIndex(index);
                  chooseSuggestion(entry, true);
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
          contextTokens={state.contextTokens}
          contextWindow={state.contextWindow}
          paused={promptHidden}
          workspace={state.workspaceRoot}
          opacity={dimOpacity}
        />
      </box>
      {(modalMenu || Boolean(textDialog) || Boolean(upgradeDialog)) && !interaction ? (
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
      {upgradeDialog && !interaction && !hostsWorkspace ? (
        <FloatingPanel
          width={transcriptWidth}
          height={visibleBodyHeight}
          top={overlayTop}
          left={overlayLeft}
        >
          <UpgradeDialog
            dialog={upgradeDialog}
            width={transcriptWidth}
            height={visibleBodyHeight}
            onInstall={() => controller.updates.respond(true)}
            onCancel={() => controller.updates.respond(false)}
            onClose={() => controller.updates.dismiss()}
            onScroll={(offset) => controller.views.setScroll('upgradeDialog', offset)}
          />
        </FloatingPanel>
      ) : null}
      {textDialog && !interaction && !hostsWorkspace ? (
        <FloatingPanel
          width={transcriptWidth}
          height={visibleBodyHeight}
          top={overlayTop}
          left={overlayLeft}
        >
          {btwDialog ? (
            <BtwDialog
              btw={btwDialog}
              width={transcriptWidth}
              height={visibleBodyHeight}
              syntaxStyle={syntaxStyle}
              onScroll={(offset) => controller.views.setScroll('btw', offset)}
              onClose={() => controller.views.close('btw')}
              onCopy={() => controller.views.copy('btw')}
            />
          ) : reportDialog ? (
            <ReportDialog
              report={reportDialog}
              width={transcriptWidth}
              height={visibleBodyHeight}
              onScroll={(offset) => controller.views.setScroll('report', offset)}
              onClose={() => controller.views.close('report')}
              onCopy={() => controller.views.copy('report')}
            />
          ) : null}
        </FloatingPanel>
      ) : null}
      {hostsWorkspace ? (
        <FloatingPanel width={transcriptWidth} height={contentHeight} top={overlayTop} left={overlayLeft}>
          <HostsWorkspace
            hosts={state.hosts}
            groups={state.groups}
            targetHosts={state.targetHosts}
            width={overlayWidth(transcriptWidth, OVERLAY.workspaceWidth)}
            maxHeight={Math.max(10, contentHeight)}
            title={
              hostsForm
                ? `Hosts${GLYPHS.breadcrumb}${formTitle(hostsForm)}`
                : hostMenu
                  ? menuTitle(hostMenu)
                  : 'Hosts'
            }
            actions={hostsActions}
            onClose={hostsClose}
            right={({ width, height }) =>
              hostsForm ? (
                <FormBody
                  interaction={hostsForm}
                  width={width}
                  onHostValueChange={(value) => controller.dialogs.hostFormSetValue(value)}
                  onHostChooseChoice={(value) => controller.dialogs.hostFormChooseChoice(value)}
                  onHostFocusField={(index) => controller.dialogs.hostFormFocus(index)}
                  onGroupValueChange={(value) => controller.dialogs.setGroupValue(value)}
                  onSubmitGroup={() => controller.dialogs.submitGroupPrompt()}
                />
              ) : hostMenu ? (
                <MenuBody
                  key={menuTitle(hostMenu)}
                  menu={hostMenu}
                  width={width}
                  maxRows={height}
                  handlers={menuHandlers}
                />
              ) : null
            }
          />
        </FloatingPanel>
      ) : menu && !menu.anchor && !interaction && !upgradeDialog ? (
        <FloatingPanel width={transcriptWidth} height={visibleBodyHeight} top={overlayTop} left={overlayLeft}>
          <Menu
            menu={menu}
            width={transcriptWidth}
            height={Math.max(6, visibleBodyHeight - 2)}
            handlers={menuHandlers}
          />
        </FloatingPanel>
      ) : null}
      {state.toast ? (
        <Toast
          toast={state.toast}
          maxWidth={Math.min(60, Math.max(12, appWidth - 6))}
        />
      ) : null}
      {menu?.anchor && !interaction && !upgradeDialog ? (
        <Menu menu={menu} width={appWidth} height={rows} handlers={menuHandlers} />
      ) : null}
      </box>
    </ThemeProvider>
  );
}
