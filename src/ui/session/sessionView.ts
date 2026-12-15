import type { HostConfig } from '../../config/types.js';
import {
  branchTurns,
  DEFAULT_SESSION_TITLE,
  type ConversationContextSnapshot,
  type SessionFile,
} from '../../schema/session.js';
import { resolveTarget, targetCountLabel } from '../../core/target.js';
import { buildSessionHistory } from './sessionHistory.js';
import type { TabViewState } from './tabView.js';
import type { UIState } from '../state.js';

/** The context visible in a tab: the active branch, not every sibling turn. */
export function activeContext(context: ConversationContextSnapshot): ConversationContextSnapshot {
  return {
    summary: context.summary,
    turns: branchTurns(context.turns, context.leafId),
    ...(context.leafId ? { leafId: context.leafId } : {}),
  };
}

export interface SessionViewArgs {
  file: SessionFile;
  state: UIState;
  hosts: HostConfig[];
  nextTranscriptId: () => string;
  currentModelId?: string;
}

export function sessionViewForFile(args: SessionViewArgs): TabViewState {
  const { file, state, hosts } = args;

    
    const ui = file.ui;
    const savedHosts = ui?.targetHosts ? new Set(ui.targetHosts) : undefined;
    let targetExpression = 'all';
    let targetHosts = hosts.map((host) => host.name);
    if (ui?.targetHosts && ui.targetHosts.length === 0) {
      // An intentionally empty target set makes the session local-only. Keep it
      // empty instead of falling back to every host after a restart.
      targetExpression = 'manual';
      targetHosts = [];
    } else if (savedHosts) {
      // Never let a restored or forked session widen its target set. Resolve
      // the expression for display, but keep only hosts that were saved.
      const existing = hosts
        .map((host) => host.name)
        .filter((name) => savedHosts.has(name));
      if (ui?.targetExpression && ui.targetExpression !== 'manual') {
        try {
          const resolved = resolveTarget(ui.targetExpression, hosts);
          const narrowed = resolved.hosts
            .map((host) => host.name)
            .filter((name) => savedHosts.has(name));
          if (narrowed.length > 0) {
            targetExpression =
              narrowed.length === resolved.hosts.length ? resolved.expression : 'manual';
            targetHosts = narrowed;
          } else {
            targetExpression = 'manual';
            targetHosts = existing;
          }
        } catch {
          targetExpression = 'manual';
          targetHosts = existing;
        }
      } else {
        targetExpression = 'manual';
        targetHosts = existing;
      }
    } else if (ui?.targetExpression) {
      try {
        const resolved = resolveTarget(ui.targetExpression, hosts);
        if (resolved.hosts.length > 0) {
          targetExpression = resolved.expression;
          targetHosts = resolved.hosts.map((host) => host.name);
        }
      } catch {
        // Older sessions without a saved host list keep the previous behavior.
      }
    }
    const branch = branchTurns(file.context.turns, file.context.leafId);
    const branchLabel = branch.at(-1)?.label;
    const history = buildSessionHistory(activeContext(file.context), () => args.nextTranscriptId());
    const currentModelId = args.currentModelId ?? state.modelId;
    const mode =
      state.approvalLocked
        ? state.approvalMode
        : ui?.approvalMode ?? state.approvalMode;
    const effort =
      ui?.effort !== undefined && ui.modelId === currentModelId ? ui.effort : state.effort;
    return {
      transcript: history.items,
      turns: history.turns,
      activeTurnId: undefined,
      taskRunning: false,
      cancelArmed: false,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      contextTokens: ui?.contextTokens ?? 0,
      contextWindow: ui?.contextWindow ?? 0,
      targetExpression,
      targetHosts,
      targetLabel: targetCountLabel(targetExpression, targetHosts.length, hosts.length),
      branchLabel,
      approvalMode: mode,
      showWelcome: history.items.length === 0 && file.meta.title === DEFAULT_SESSION_TITLE,
      scrollBack: 0,
      modelId: state.modelId,
      modelLabel: state.modelLabel,
      effort,
    };
  }

export interface ScratchViewArgs {
  state: UIState;
  current?: TabViewState;
  showWelcome: boolean;
}

export function scratchViewFor(args: ScratchViewArgs): TabViewState {
  const current = args.current;
  const state = args.state;

    
    return {
      transcript: [],
      turns: {},
      activeTurnId: undefined,
      taskRunning: false,
      cancelArmed: false,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      contextTokens: 0,
      contextWindow: current?.contextWindow ?? 0,
      targetExpression: current?.targetExpression ?? state.targetExpression,
      targetHosts: current ? [...current.targetHosts] : [...state.targetHosts],
      targetLabel: current?.targetLabel ?? state.targetLabel,
      branchLabel: undefined,
      approvalMode: current?.approvalMode ?? state.approvalMode,
      showWelcome: args.showWelcome,
      scrollBack: 0,
      modelId: current?.modelId ?? state.modelId,
      modelLabel: current?.modelLabel ?? state.modelLabel,
      effort: current?.effort ?? state.effort,
    };
  }
