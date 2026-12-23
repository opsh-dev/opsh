import React from 'react';
import { GLYPHS, SPACING, SPINNER_FRAMES } from '../design.js';
import type { SessionTabState, SessionTabTransition } from '../state.js';
import {
  SESSION_TAB_ARROWS_WIDTH,
  SESSION_TAB_HOVER_LABEL_WIDTH,
  SESSION_TAB_NEW_WIDTH,
  SESSION_TAB_WIDTH,
  sessionTabHoverLabel,
  sessionTabHoverScrolls,
  sessionTabLabel,
  sessionTabWindow,
  sessionTitleText,
} from '../session/sessionTabs.js';
import { textAttributes } from './style.js';
import { useTheme } from './ThemeProvider.js';

/** Right-to-left close widths, then the reverse for the incoming tab. */
const TAB_WIDTH_STEPS = [SESSION_TAB_WIDTH, 15, 12, 9, 6, 3, 0] as const;
const TAB_FRAME_MS = 35;
const TAB_TRANSITION_FIRST_END = TAB_WIDTH_STEPS.length - 1;
const TAB_TRANSITION_TICKS = TAB_WIDTH_STEPS.length * 2 - 2;

/**
 * One row of every saved session plus the current one. The window follows the
 * active tab; the arrows page through the rest.
 */
export function SessionTabs(props: {
  tabs: readonly SessionTabState[];
  activeId?: string;
  width: number;
  disabled?: boolean;
  opacity?: number;
  /** Slide a replaced blank tab out and the new one in. */
  transition?: SessionTabTransition;
  onSelect: (id: string) => void;
  onNew: () => void;
  onHide: (id: string) => void;
  onMenu?: (id: string, x: number, y: number) => void;
  /** Called before a tab-bar action so the app can dismiss transient UI. */
  onPress?: () => void;
}): React.ReactNode {
  const theme = useTheme();
  const [start, setStart] = React.useState(0);
  const [hoveredId, setHoveredId] = React.useState<string | undefined>();
  const [plusHovered, setPlusHovered] = React.useState(false);
  const [transition, setTransition] = React.useState<SessionTabTransition | undefined>();
  const [transitionStep, setTransitionStep] = React.useState(0);
  const [spinnerTick, setSpinnerTick] = React.useState(0);
  const lastTransitionSeq = React.useRef<number | undefined>(undefined);
  const hoverTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const anyRunning = props.tabs.some((tab) => tab.running === true);
  const anyAttention = props.tabs.some(
    (tab) => tab.attention === true && tab.id !== props.activeId,
  );
  React.useEffect(() => {
    if (!anyRunning && !anyAttention) return;
    const timer = setInterval(() => setSpinnerTick((value) => value + 1), 120);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [anyRunning, anyAttention]);
  const spinner = SPINNER_FRAMES[spinnerTick % SPINNER_FRAMES.length] ?? SPINNER_FRAMES[0];
  // A session waiting for an answer is not working, so its marker stands still.
  const marker = (tab: SessionTabState): string => (tab.attention === true ? GLYPHS.current : spinner);
  const blinkOn = Math.floor(spinnerTick / 4) % 2 === 0;
  const available = Math.max(
    SESSION_TAB_WIDTH,
    props.width - SPACING.xs * 2 - SESSION_TAB_NEW_WIDTH - SESSION_TAB_ARROWS_WIDTH,
  );
  const maxVisible = Math.max(1, Math.floor(available / SESSION_TAB_WIDTH));
  const activeIndex = props.tabs.findIndex((tab) => tab.id === props.activeId);
  const showHover = (id: string): void => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    setHoveredId(id);
  };
  const hideHover = (id: string): void => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    const timer = setTimeout(() => {
      setHoveredId((current) => (current === id ? undefined : current));
    }, 80);
    timer.unref?.();
    hoverTimer.current = timer;
  };
  React.useEffect(() => () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
  }, []);

  const hoveredTab = hoveredId
    ? props.tabs.find((tab) => tab.id === hoveredId)
    : undefined;
  const hoverTitle = hoveredTab ? sessionTitleText(hoveredTab.title) : '';
  const hoverPrefix = hoveredTab?.running === true ? ` ${marker(hoveredTab)} ` : '';
  const hoverScrolls =
    Boolean(hoveredTab) &&
    sessionTabHoverScrolls(hoverTitle, SESSION_TAB_HOVER_LABEL_WIDTH, hoverPrefix);
  const [hoverOffset, setHoverOffset] = React.useState(0);
  React.useEffect(() => {
    setHoverOffset(0);
    if (!hoverScrolls) return;
    const cycle = Array.from(hoverTitle).length + 4;
    const timer = setInterval(() => setHoverOffset((value) => (value + 1) % cycle), 140);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [hoveredId, hoverTitle, hoverScrolls]);

  // A blank scratch tab is replaced in place: slide the old tab out, then the
  // incoming tab in. `new` reverses the order so + shows the new tab first.
  React.useEffect(() => {
    const event = props.transition;
    if (!event || event.seq === lastTransitionSeq.current) return;
    lastTransitionSeq.current = event.seq;
    setTransition(event);
    setTransitionStep(0);
    let step = 0;
    const totalTicks =
      event.kind === 'close' || event.kind === 'open'
        ? TAB_TRANSITION_FIRST_END
        : TAB_TRANSITION_TICKS;
    const timer = setInterval(() => {
      step += 1;
      if (step > totalTicks) {
        clearInterval(timer);
        setTransition(undefined);
        return;
      }
      setTransitionStep(step);
    }, TAB_FRAME_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [props.transition]);

  React.useEffect(() => {
    setStart((current) => {
      const maxStart = Math.max(0, props.tabs.length - maxVisible);
      const clamped = Math.max(0, Math.min(maxStart, current));
      if (activeIndex < 0) return clamped;
      if (activeIndex < clamped) return activeIndex;
      if (activeIndex >= clamped + maxVisible) {
        return Math.min(maxStart, activeIndex - maxVisible + 1);
      }
      return clamped;
    });
  }, [activeIndex, maxVisible, props.tabs.length]);

  const canNew = props.width >= SESSION_TAB_WIDTH + SESSION_TAB_NEW_WIDTH + SPACING.xs * 2;
  React.useEffect(() => {
    if (props.disabled || !canNew) setPlusHovered(false);
  }, [props.disabled, canNew]);
  const plusActive = plusHovered && !props.disabled;
  const newTabButton = canNew ? (
    <box
      width={SESSION_TAB_NEW_WIDTH}
      height={1}
      flexShrink={0}
      onMouseOver={() => {
        if (!props.disabled) setPlusHovered(true);
      }}
      onMouseOut={() => setPlusHovered(false)}
      onMouseDown={(event) => {
        event.stopPropagation();
        props.onPress?.();
        if (event.button !== 0) return;
        if (!props.disabled) props.onNew();
      }}
    >
      <text selectable={false} fg={plusActive ? theme.text.base : theme.text.muted} wrapMode="none">
        {` ${GLYPHS.plus} `}
      </text>
    </box>
  ) : null;
  let oldWidth = 0;
  let newWidth = 0;
  let ghostWidth = 0;
  let openWidth = 0;
  if (transition?.kind === 'replace') {
    const firstPhase = transitionStep <= TAB_TRANSITION_FIRST_END;
    const closeWidth =
      TAB_WIDTH_STEPS[Math.min(transitionStep, TAB_TRANSITION_FIRST_END)] ?? 0;
    const lateWidth = TAB_WIDTH_STEPS[Math.max(0, transitionStep - TAB_TRANSITION_FIRST_END)] ?? 0;
    if (transition.action === 'close') {
      if (firstPhase) oldWidth = closeWidth;
      else newWidth = SESSION_TAB_WIDTH - lateWidth;
    } else if (firstPhase) {
      oldWidth = SESSION_TAB_WIDTH;
      newWidth = SESSION_TAB_WIDTH - closeWidth;
    } else {
      oldWidth = lateWidth;
      newWidth = SESSION_TAB_WIDTH;
    }
  } else if (transition?.kind === 'close') {
    ghostWidth = TAB_WIDTH_STEPS[Math.min(transitionStep, TAB_TRANSITION_FIRST_END)] ?? 0;
  } else if (transition?.kind === 'open') {
    const step = Math.min(transitionStep, TAB_TRANSITION_FIRST_END);
    openWidth = TAB_WIDTH_STEPS[TAB_TRANSITION_FIRST_END - step] ?? 0;
  }

  const animatedTab = (tab: SessionTabState, width: number): React.ReactNode => {
    if (width <= 0) return null;
    return (
      <box
        key={tab.id}
        width={width}
        height={1}
        flexShrink={0}
        overflow="hidden"
        backgroundColor={theme.background.raised.high}
      >
        <text
          selectable={false}
          wrapMode="none"
          truncate
          attributes={textAttributes({ bold: true })}
          fg={theme.text.base}
        >
          {sessionTabLabel(tab.title)}
        </text>
      </box>
    );
  };

  if (transition?.kind === 'replace') {
    return (
      <box
        flexDirection="row"
        width={props.width}
        height={2}
        flexShrink={0}
        paddingX={SPACING.xs}
        overflow="hidden"
        opacity={props.disabled ? Math.min(props.opacity ?? 1, 0.6) : props.opacity}
        border={['bottom']}
        borderColor={theme.border.base}
      >
        {animatedTab(transition.from, oldWidth)}
        {animatedTab(transition.to, newWidth)}
        {newTabButton}
      </box>
    );
  }

  const window = sessionTabWindow(props.tabs, start, available);
  const closing = transition?.kind === 'close' ? transition : undefined;
  const opening = transition?.kind === 'open' ? transition : undefined;
  let visible = window.visible;
  if (closing && ghostWidth > 0) {
    const position = closing.index - window.start;
    if (position >= 0 && position <= visible.length) {
      visible = [
        ...visible.slice(0, position),
        { ...closing.tab, label: sessionTabLabel(closing.tab.title) },
        ...visible.slice(position),
      ];
    }
  }
  const page = (delta: number): void => {
    const maxStart = Math.max(0, props.tabs.length - maxVisible);
    setStart(Math.max(0, Math.min(maxStart, window.start + delta)));
  };

  return (
    <box
      flexDirection="row"
      width={props.width}
      height={2}
      flexShrink={0}
      paddingX={SPACING.xs}
      overflow="hidden"
      opacity={props.disabled ? Math.min(props.opacity ?? 1, 0.6) : props.opacity}
      border={['bottom']}
      borderColor={theme.border.base}
    >
      {window.hiddenLeft > 0 ? (
        <box
          width={1}
          height={1}
          flexShrink={0}
          onMouseDown={(event) => {
            event.stopPropagation();
            props.onPress?.();
            if (event.button !== 0) return;
            page(-maxVisible);
          }}
        >
          <text selectable={false} fg={theme.text.faint} wrapMode="none">
            {GLYPHS.chevronLeft}
          </text>
        </box>
      ) : null}
      {visible.map((tab) => {
        const ghost = closing !== undefined && tab.id === closing.tab.id;
        const openingTab = opening !== undefined && tab.id === opening.tab.id;
        if (openingTab && openWidth <= 0) return null;
        const active = tab.id === props.activeId;
        const styledActive = active || (ghost && closing?.active === true) || openingTab;
        const running = tab.running === true;
        const attention = tab.attention === true && !active && !ghost && !openingTab;
        const closeable = !ghost && !openingTab && !props.disabled && hoveredId === tab.id;
        const label = ghost
          ? tab.label
          : closeable
            ? sessionTabHoverLabel(
                tab.title,
                SESSION_TAB_HOVER_LABEL_WIDTH,
                hoverOffset,
                running ? ` ${marker(tab)} ` : '',
              )
            : running
              ? sessionTabLabel(`${marker(tab)} ${tab.title}`)
              : tab.label;
        const width = ghost ? ghostWidth : openingTab ? openWidth : SESSION_TAB_WIDTH;
        return (
          <box
            key={tab.id}
            width={width}
            height={1}
            flexShrink={0}
            flexDirection="row"
            backgroundColor={
              attention && blinkOn
                ? theme.background.raised.max
                : styledActive
                  ? theme.background.raised.high
                  : undefined
            }
            onMouseOver={() => {
              if (!ghost) showHover(tab.id);
            }}
            onMouseOut={() => {
              if (!ghost) hideHover(tab.id);
            }}
            onMouseDown={(event) => {
              if (ghost) return;
              event.stopPropagation();
              if (event.button === 2) {
                props.onMenu?.(tab.id, event.x, event.y);
                return;
              }
              if (event.button !== 0) return;
              props.onPress?.();
              if (!props.disabled && !active) props.onSelect(tab.id);
            }}
          >
            <box width={closeable ? width - 2 : width} height={1} flexShrink={0}>
              <text
                selectable={false}
                wrapMode="none"
                truncate
                attributes={textAttributes({ bold: styledActive })}
                fg={
                  attention
                    ? blinkOn
                      ? theme.text.base
                      : theme.text.feedback.warning.base
                    : styledActive
                      ? theme.text.base
                      : theme.text.muted
                }
              >
                {label}
              </text>
            </box>
            {closeable ? (
              <box
                width={2}
                height={1}
                flexShrink={0}
                onMouseOver={() => showHover(tab.id)}
                onMouseOut={() => hideHover(tab.id)}
                onMouseDown={(event) => {
                  event.stopPropagation();
                  if (event.button === 2) {
                    props.onMenu?.(tab.id, event.x, event.y);
                    return;
                  }
                  if (event.button !== 0) return;
                  props.onPress?.();
                  setHoveredId(undefined);
                  props.onHide(tab.id);
                }}
              >
                <text selectable={false} fg={theme.text.feedback.error.base} wrapMode="none">
                  {GLYPHS.close}
                </text>
              </box>
            ) : null}
          </box>
        );
      })}
      {window.hiddenRight > 0 ? (
        <box
          width={1}
          height={1}
          flexShrink={0}
          onMouseDown={(event) => {
            event.stopPropagation();
            props.onPress?.();
            if (event.button !== 0) return;
            page(maxVisible);
          }}
        >
          <text selectable={false} fg={theme.text.faint} wrapMode="none">
            {GLYPHS.chevronRight}
          </text>
        </box>
      ) : null}
      {newTabButton}
    </box>
  );
}
