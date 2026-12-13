import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ApprovalMode, HostConfig } from '../../../../src/config/types.js';
import type { ContextTurn, ConversationContextSnapshot } from '../../../../src/agent/context.js';
import type { TaskRecord } from '../../../../src/core/types.js';
import { SessionStore } from '../../../../src/agent/session.js';
import { Redactor } from '../../../../src/safety/redaction.js';
import { initialUIState, type UIState } from '../../../../src/ui/state.js';
import {
  SessionController,
  type SessionControllerDeps,
  type SessionRuntime,
} from '../../../../src/ui/session/sessionController.js';
import { host } from '../../../support/fixtures.js';

const turn = (prompt = 'check disk'): ContextTurn => ({
  prompt,
  summary: 'Disk is 80% full.',
  status: 'completed',
  actions: [],
  at: '2026-11-26T10:00:00.000Z',
});

describe('session controller', () => {
  let dir: string;
  let store: SessionStore;
  let state: UIState;
  let snapshot: ConversationContextSnapshot;
  let busy: boolean;
  let notices: string[];
  let errors: string[];
  let resetStreaming: ReturnType<typeof vi.fn>;
  let nextId: number;
  let runtime: SessionRuntime;
  let hidden: Set<string>;
  let openIds: string[] | undefined;
  let deps: SessionControllerDeps;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-session-controller-'));
    store = new SessionStore(dir);
    state = { ...initialUIState(), ready: true };
    snapshot = { summary: '', turns: [] };
    busy = false;
    notices = [];
    errors = [];
    resetStreaming = vi.fn();
    hidden = new Set();
    openIds = undefined;
    nextId = 0;
    runtime = {
      model: { id: 'mock' },
      isBusy: () => busy,
      contextSnapshot: () => structuredClone(snapshot),
      restoreContext: (value) => {
        snapshot = structuredClone(value);
      },
      clearContext: () => {
        snapshot = { summary: '', turns: [] };
      },
      requestApprovalMode: (mode) => {
        state = { ...state, approvalMode: mode as ApprovalMode };
      },
      setEffort: (value) => {
        state = { ...state, effort: value as UIState['effort'] };
      },
    };
    const hosts: HostConfig[] = [host('web-01'), host('db-01')];
    deps = {
      getState: () => state,
      update: (patch) => {
        state = { ...state, ...patch };
      },
      notice: (text) => notices.push(text),
      error: (text) => errors.push(text),
      nextTranscriptId: () => `t${++nextId}`,
      resetStreaming,
      redactor: () => new Redactor(),
      runtime: () => runtime,
      hostConfigs: () => hosts,
      hiddenSessionIds: () => [...hidden],
      openSessionIds: () => (openIds ? [...openIds] : undefined),
      setOpenSessionIds: (ids) => {
        openIds = [...ids];
      },
      setSessionHidden: (id, value) => {
        if (value) hidden.add(id);
        else hidden.delete(id);
      },
      store,
    };
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function branchedSession() {
    const file = store.create('Branched session');
    file.context.turns.push(
      { ...turn('root'), id: 't1', parentId: null },
      { ...turn('left'), id: 't2', parentId: 't1', plan: 'restart nginx', planStatus: 'approved' },
      { ...turn('right'), id: 't3', parentId: 't1' },
    );
    file.context.leafId = 't2';
    await store.save(file);
    return file;
  }

  async function savedSession() {
    const file = store.create('Saved session');
    file.context.turns.push(turn());
    file.ui = {
      targetExpression: 'manual',
      targetHosts: ['web-01'],
      approvalMode: 'plan',
      modelId: 'mock',
      effort: 'high',
    };
    await store.save(file);
    return file;
  }

  it('does not duplicate a completed turn left with a pending checkpoint', async () => {
    const file = store.create('Crash after turn');
    file.context.turns.push({ ...turn(), id: 'task-1', parentId: null });
    file.pendingTurn = { ...turn(), id: 'task-1', status: 'running' };
    await store.save(file);

    const session = new SessionController(deps);
    await session.initialize(file.meta.id);
    const loaded = await store.load(file.meta.id);

    expect(loaded?.pendingTurn).toBeUndefined();
    expect(loaded?.context.turns).toHaveLength(1);
    expect(loaded?.context.turns[0]?.status).toBe('completed');
  });

  it('keeps targets per session', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    const first = session.currentId()!;

    state = {
      ...state,
      targetExpression: 'manual',
      targetHosts: ['web-01'],
    };
    snapshot = { summary: '', turns: [turn('first task')] };
    await session.save();
    expect((await store.load(first))?.ui?.targetHosts).toEqual(['web-01']);

    await session.newSession();
    const second = session.currentId()!;
    state = {
      ...state,
      targetExpression: 'manual',
      targetHosts: ['db-01'],
    };
    snapshot = { summary: '', turns: [turn('second task')] };
    await session.save();
    expect((await store.load(second))?.ui?.targetHosts).toEqual(['db-01']);

    await session.resume(first);
    expect(state.targetExpression).toBe('manual');
    expect(state.targetHosts).toEqual(['web-01']);

    await session.resume(second);
    expect(state.targetExpression).toBe('manual');
    expect(state.targetHosts).toEqual(['db-01']);
  });

  it('restores a saved target without widening it', async () => {
    const file = store.create('Narrow target');
    file.ui = {
      targetExpression: 'all',
      targetHosts: ['web-01'],
      approvalMode: 'build',
      modelId: 'mock',
    };
    await store.save(file);

    const session = new SessionController(deps);
    await session.initialize(file.meta.id);
    expect(state.targetExpression).toBe('manual');
    expect(state.targetHosts).toEqual(['web-01']);
  });

  it('restores an intentionally empty target set instead of all hosts', async () => {
    const file = store.create('Local session');
    file.context.turns.push(turn('create main.c'));
    file.ui = {
      targetExpression: 'manual',
      targetHosts: [],
      approvalMode: 'build',
      modelId: 'mock',
    };
    await store.save(file);

    const session = new SessionController(deps);
    await session.initialize(file.meta.id);

    expect(state.targetExpression).toBe('manual');
    expect(state.targetHosts).toEqual([]);
  });

  it('does not turn a session saved without hosts into all hosts', async () => {
    const file = store.create('No hosts at save time');
    file.context.turns.push(turn('create main.c'));
    file.ui = {
      targetExpression: 'all',
      targetHosts: [],
      approvalMode: 'build',
      modelId: 'mock',
    };
    await store.save(file);

    const session = new SessionController(deps);
    await session.initialize(file.meta.id);

    expect(state.targetExpression).toBe('manual');
    expect(state.targetHosts).toEqual([]);
  });

  it('hides a tab without deleting its session and reopens it from the picker', async () => {
    const first = await savedSession();
    const second = store.create('Second session');
    second.context.turns.push(turn('second task'));
    await store.save(second);
    const session = new SessionController(deps);
    await session.initialize(first.meta.id);
    await session.refreshChoices();

    expect(await session.hide(second.meta.id)).toBe(true);
    expect(state.sessionTabs.some((tab) => tab.id === second.meta.id)).toBe(false);
    expect(openIds?.includes(second.meta.id)).toBe(false);
    expect(await store.load(second.meta.id)).toBeDefined();

    await session.resume(second.meta.id);

    expect(openIds?.includes(second.meta.id)).toBe(true);
    expect(state.sessionTabs.some((tab) => tab.id === second.meta.id)).toBe(true);
    expect(session.currentId()).toBe(second.meta.id);
    expect(state.sessionTabTransition).toMatchObject({
      kind: 'open',
      tab: { id: second.meta.id },
      active: true,
    });
  });

  it('closes the current tab by moving to another open tab', async () => {
    const first = await savedSession();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = store.create('Second session');
    second.context.turns.push(turn('second task'));
    await store.save(second);
    const session = new SessionController(deps);
    await session.initialize(second.meta.id);
    expect(session.currentId()).toBe(second.meta.id);

    expect(await session.hide(second.meta.id)).toBe(true);

    expect(session.currentId()).toBe(first.meta.id);
    expect(openIds?.includes(second.meta.id)).toBe(false);
    expect(await store.load(second.meta.id)).toBeDefined();
    expect(state.sessionTabTransition).toMatchObject({
      kind: 'close',
      tab: { id: second.meta.id },
      active: true,
    });
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([first.meta.id]);
    expect(state.focus).toBe('input');
  });

  it('deletes a blank current tab instead of hiding it', async () => {
    const first = await savedSession();
    const session = new SessionController(deps);
    await session.initialize(first.meta.id);
    await session.newSession();
    const blank = session.currentId()!;
    expect(blank).not.toBe(first.meta.id);

    expect(await session.hide(blank)).toBe(true);

    expect(session.currentId()).toBe(first.meta.id);
    expect(await store.load(blank)).toBeUndefined();
    expect(hidden.has(blank)).toBe(false);
    expect(state.sessionTabTransition).toMatchObject({
      kind: 'close',
      tab: { id: blank },
      active: true,
    });
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([first.meta.id]);
  });

  it('hides a persisted empty session instead of deleting it', async () => {
    const first = await savedSession();
    const blank = store.create('Blank');
    await store.save(blank);
    const session = new SessionController(deps);
    await session.initialize(first.meta.id);

    expect(state.sessionTabs.some((tab) => tab.id === blank.meta.id)).toBe(true);
    expect(await session.hide(blank.meta.id)).toBe(true);

    expect(await store.load(blank.meta.id)).toBeDefined();
    expect(openIds?.includes(blank.meta.id)).toBe(false);
    expect(state.sessionTabTransition).toMatchObject({
      kind: 'close',
      tab: { id: blank.meta.id },
      active: false,
    });
    expect(state.sessionTabs.some((tab) => tab.id === blank.meta.id)).toBe(false);
  });

  it('closes the last tab by starting a fresh session', async () => {
    const file = await savedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);

    expect(await session.hide(file.meta.id)).toBe(true);
    const fresh = session.currentId()!;

    expect(fresh).not.toBe(file.meta.id);
    expect(openIds?.includes(file.meta.id)).toBe(false);
    expect(await store.load(file.meta.id)).toBeDefined();
    expect(await store.load(fresh)).toBeUndefined();
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([fresh]);
    expect(state.sessionTabTransition).toMatchObject({
      kind: 'replace',
      action: 'close',
      from: { id: file.meta.id },
      to: { id: fresh },
    });
    expect(state.focus).toBe('input');
  });

  it('restores the saved tab row and starts in a fresh scratch tab', async () => {
    const first = await savedSession();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = store.create('Second session');
    second.context.turns.push(turn('second task'));
    await store.save(second);
    openIds = [second.meta.id];

    const session = new SessionController(deps);
    await session.initialize();
    const scratch = session.currentId()!;

    expect(scratch).not.toBe(second.meta.id);
    expect(await store.load(scratch)).toBeUndefined();
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([second.meta.id, scratch]);
    expect(state.sessionTabs.some((tab) => tab.id === first.meta.id)).toBe(false);
    expect(openIds).toEqual([second.meta.id]);
  });

  it('shows the welcome panel on the launch scratch tab', async () => {
    state = { ...state, showWelcome: false };
    const session = new SessionController(deps);
    await session.initialize();
    expect(state.showWelcome).toBe(true);
  });

  it('dismisses the launch welcome without replacing the session', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    const id = session.currentId();
    expect(state.showWelcome).toBe(true);

    session.dismissWelcome();

    expect(state.showWelcome).toBe(false);
    expect(session.currentId()).toBe(id);
  });

  it('keeps the welcome panel hidden for an explicit new tab', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    expect(state.showWelcome).toBe(true);

    await session.newSession();
    expect(state.showWelcome).toBe(false);
  });

  it('replaces a lone scratch tab instead of stacking another', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    const first = session.currentId()!;
    expect(state.sessionTabs).toHaveLength(1);

    await session.newSession();
    const second = session.currentId()!;

    expect(second).not.toBe(first);
    expect(await store.load(first)).toBeUndefined();
    expect(await store.load(second)).toBeUndefined();
    expect(state.sessionTabTransition).toMatchObject({
      action: 'new',
      from: { id: first },
      to: { id: second },
    });
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([second]);
    expect(await store.list()).toHaveLength(0);
    expect(openIds).toEqual([]);
  });

  it('checkpoints a running task and restores it as interrupted', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    const id = session.currentId()!;
    const startedAt = '2026-11-26T10:00:00.000Z';
    const endedAt = '2026-11-26T10:00:01.000Z';
    const task: TaskRecord = {
      id: 'task-running',
      prompt: 'check disk',
      targetExpression: 'manual',
      targetHosts: ['web-01'],
      startedAt,
      mode: 'build',
      commandResults: [
        {
          host: 'web-01',
          command: 'df -h',
          risk: 'read-only',
          exitCode: 0,
          stdout: '/dev/sda1 80% /',
          stderr: '',
          durationMs: 12,
          timedOut: false,
          remoteKilled: false,
          skipped: false,
          startedAt,
          endedAt,
        },
      ],
      toolCalls: [],
      activity: [
        { kind: 'thinking', text: 'Checked the disk first.', durationMs: 500 },
        { kind: 'tool', callId: 'call-1', label: 'read-only: df -h' },
      ],
      iterations: 1,
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      status: 'running',
    };

    await session.handleTaskCheckpoint(id, task);

    const checkpoint = await store.load(id);
    expect(checkpoint?.pendingTurn).toMatchObject({
      prompt: 'check disk',
      status: 'running',
      mode: 'build',
    });
    expect(checkpoint?.context.turns).toHaveLength(0);

    const reopened = new SessionController(deps);
    await reopened.initialize(id);

    expect(state.transcript.some((item) => item.kind === 'thinking')).toBe(true);
    expect(state.transcript.some((item) => item.kind === 'tool')).toBe(true);
    expect(
      state.transcript.some(
        (item) => item.kind === 'summary' && item.text === 'Task interrupted before completion.',
      ),
    ).toBe(true);
    const restored = await store.load(id);
    expect(restored?.pendingTurn).toBeUndefined();
    expect(restored?.context.turns[0]?.status).toBe('cancelled');
  });

  it('keeps a renamed empty tab as a persistent session', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    const renamed = session.currentId()!;

    expect(await session.rename(renamed, 'Named scratch')).toBe(true);
    expect(await store.load(renamed)).toBeDefined();
    expect(openIds).toContain(renamed);

    await session.newSession();
    expect(session.currentId()).not.toBe(renamed);
    expect(state.sessionTabs.some((tab) => tab.id === renamed)).toBe(true);
    expect(state.sessionTabs.find((tab) => tab.id === renamed)?.title).toBe('Named scratch');

    expect(await session.hide(renamed)).toBe(true);
    expect(await store.load(renamed)).toBeDefined();
    expect(openIds?.includes(renamed)).toBe(false);
  });

  it('replaces the only blank tab when closing it', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    const first = session.currentId()!;

    expect(await session.hide(first)).toBe(true);
    const second = session.currentId()!;

    expect(second).not.toBe(first);
    expect(openIds?.includes(first)).toBe(false);
    expect(await store.load(first)).toBeUndefined();
    expect(await store.load(second)).toBeUndefined();
    expect(state.sessionTabTransition).toMatchObject({
      action: 'close',
      from: { id: first },
      to: { id: second },
    });
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([second]);
  });

  it('opens the most recent saved session with --continue', async () => {
    const first = await savedSession();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = store.create('Latest session');
    second.context.turns.push(turn('latest task'));
    await store.save(second);
    openIds = [second.meta.id, first.meta.id];
    const session = new SessionController(deps);

    await session.initialize('latest');

    expect(session.currentId()).toBe(second.meta.id);
    expect(state.sessionId).toBe(second.meta.id);
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([second.meta.id, first.meta.id]);
    expect(state.transcript.map((item) => item.kind)).toContain('user');
  });

  it('restores context, transcript, target, mode, and effort', async () => {
    const file = await savedSession();
    const session = new SessionController(deps);

    await session.initialize(file.meta.id);

    expect(session.currentId()).toBe(file.meta.id);
    expect(snapshot).toEqual(file.context);
    expect(state.transcript.map((item) => item.kind)).toContain('user');
    expect(state.targetExpression).toBe('manual');
    expect(state.targetHosts).toEqual(['web-01']);
    expect(state.approvalMode).toBe('plan');
    expect(state.effort).toBe('high');
    expect(notices.some((text) => text.startsWith('Resumed "Saved session"'))).toBe(true);
  });

  it('restores open tabs in order and appends a new scratch tab', async () => {
    const first = await savedSession();
    const second = store.create('Second session');
    second.context.turns.push(turn('second task'));
    await store.save(second);
    openIds = [first.meta.id, second.meta.id];
    const session = new SessionController(deps);

    await session.initialize(first.meta.id);

    expect(state.sessionId).toBe(first.meta.id);
    expect(state.sessionTabs.map((tab) => tab.title)).toEqual(['Saved session', 'Second session']);

    await session.newSession();
    expect(state.sessionTabs.at(-1)?.title).toBe('New session');
    expect(state.sessionTabs.some((tab) => tab.id === first.meta.id)).toBe(true);

    session.maybeTitle('check disk');
    expect(state.sessionTabs.at(-1)?.title).toBe('New session');
  });

  it('marks the requesting tab without changing the active session', async () => {
    const file = await savedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);
    await session.newSession();
    const scratch = session.currentId()!;
    expect(session.titleFor(file.meta.id)).toBe('Saved session');

    session.setSessionAttention(file.meta.id, true);
    expect(session.currentId()).toBe(scratch);
    expect(state.sessionTabs.find((tab) => tab.id === file.meta.id)?.attention).toBe(true);

    session.setSessionAttention(file.meta.id, false);
    expect(state.sessionTabs.find((tab) => tab.id === file.meta.id)?.attention).toBeUndefined();
  });

  it('renames a saved session and refreshes its tab title', async () => {
    const file = await savedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);

    expect(await session.rename(file.meta.id, '  Renamed session  ')).toBe(true);

    expect((await store.load(file.meta.id))?.meta.title).toBe('Renamed session');
    expect((await store.load(file.meta.id))?.meta.titleSource).toBe('manual');
    expect(state.sessionTabs.find((tab) => tab.id === file.meta.id)?.title).toBe(
      'Renamed session',
    );
  });

  it('saves the context and UI metadata', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    snapshot = { summary: '', turns: [turn()] };
    state = {
      ...state,
      targetExpression: 'manual',
      targetHosts: ['db-01'],
      approvalMode: 'plan',
      effort: 'low',
      contextTokens: 1234,
      contextWindow: 8000,
    };

    expect(await session.save()).toBe(true);
    const loaded = await store.load(session.currentId()!);

    expect(loaded?.context).toMatchObject(snapshot);
    expect(loaded?.ui).toEqual({
      targetExpression: 'manual',
      targetHosts: ['db-01'],
      approvalMode: 'plan',
      modelId: 'mock',
      effort: 'low',
      contextTokens: 1234,
      contextWindow: 8000,
    });
  });

  it('keeps older turns when the runtime context has compacted them', async () => {
    const file = store.create('History');
    for (let index = 0; index < 25; index++) file.context.turns.push(turn(`prompt ${index}`));
    await store.save(file);

    const session = new SessionController(deps);
    await session.initialize(file.meta.id);
    snapshot = { summary: 'earlier turns', turns: snapshot.turns.slice(-20) };

    expect(await session.save()).toBe(true);
    const loaded = await store.load(file.meta.id);
    expect(loaded?.context.turns).toHaveLength(25);
    expect(loaded?.context.turns[0]?.prompt).toBe('prompt 0');
    expect(loaded?.context.summary).toBe('earlier turns');
  });

  it('switches the active leaf and rebuilds the transcript', async () => {
    const file = await branchedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);

    const prompts = () =>
      state.transcript
        .filter((item) => item.kind === 'user')
        .map((item) => (item.kind === 'user' ? item.text : ''));
    expect(prompts()).toEqual(['root', 'left']);

    expect(await session.switchLeaf('t3')).toBe(true);
    expect(snapshot.leafId).toBe('t3');
    expect(prompts()).toEqual(['root', 'right']);
    expect((await store.load(file.meta.id))?.context.leafId).toBe('t3');
  });

  it('labels the active branch, restores it, and clears it', async () => {
    const file = await branchedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);

    expect(state.branchLabel).toBeUndefined();
    expect(await session.labelLeaf('  restart   nginx  ')).toBe(true);
    expect(state.branchLabel).toBe('restart nginx');
    expect((await store.load(file.meta.id))?.context.turns.find((turn) => turn.id === 't2')?.label).toBe(
      'restart nginx',
    );

    expect(await session.labelLeaf('')).toBe(true);
    expect(state.branchLabel).toBeUndefined();
    expect(
      (await store.load(file.meta.id))?.context.turns.find((turn) => turn.id === 't2')?.label,
    ).toBeUndefined();
  });

  it('uses the active label for a fork title', async () => {
    const file = await branchedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);

    expect(await session.labelLeaf('pre-restart')).toBe(true);
    expect(await session.fork()).toBe(true);
    expect((await store.load(session.currentId()!))?.meta.title).toBe('pre-restart (fork)');
  });

  it('refuses to label a branch while a task is running', async () => {
    const file = await branchedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);
    busy = true;
    expect(await session.labelLeaf('nope')).toBe(false);
  });

  it('forks the active branch into a new session', async () => {
    const file = await branchedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);

    expect(await session.fork()).toBe(true);
    const forkId = session.currentId()!;
    expect(forkId).not.toBe(file.meta.id);
    const fork = await store.load(forkId);
    expect(fork?.meta.title).toBe('Branched session (fork)');
    expect(fork?.context.turns.map((entry) => entry.prompt)).toEqual(['root', 'left']);
    expect(fork?.context.leafId).toBe('t2');
    expect(fork?.context.turns[1]?.planStatus).toBe('stale');
    expect(await store.load(file.meta.id)).toBeDefined();
    expect(state.sessionTabs.map((tab) => tab.id)).toContain(file.meta.id);
    expect(state.sessionTabs.map((tab) => tab.id)).toContain(forkId);
  });

  it('clones the whole session including sibling branches', async () => {
    const file = await branchedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);

    expect(await session.clone()).toBe(true);
    const clone = await store.load(session.currentId()!);
    expect(clone?.meta.title).toBe('Branched session (clone)');
    expect(clone?.context.turns.map((entry) => entry.prompt)).toEqual(['root', 'left', 'right']);
    expect(clone?.context.leafId).toBe('t2');
    expect(clone?.context.turns[1]?.planStatus).toBe('stale');
  });

  it('refuses to fork or switch turns while a task is running', async () => {
    const file = await branchedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);
    busy = true;

    expect(await session.fork()).toBe(false);
    expect(await session.switchLeaf('t3')).toBe(false);
    expect(session.currentId()).toBe(file.meta.id);
  });

  it('restores context usage with the session', async () => {
    const file = store.create('Context session');
    file.context.turns.push(turn());
    file.ui = {
      targetExpression: 'manual',
      targetHosts: ['web-01'],
      approvalMode: 'build',
      contextTokens: 4321,
      contextWindow: 16000,
    };
    await store.save(file);

    const session = new SessionController(deps);
    await session.initialize(file.meta.id);

    expect(state.contextTokens).toBe(4321);
    expect(state.contextWindow).toBe(16000);
  });

  it('starts a new session after saving the previous one', async () => {
    const file = await savedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);
    const old = session.currentId();

    await session.newSession();

    expect(session.currentId()).not.toBe(old);
    expect(await store.load(old!)).toBeDefined();
    expect(snapshot).toEqual({ summary: '', turns: [] });
    expect(state.transcript).toEqual([]);
    expect(state.sessionTabTransition).toMatchObject({
      kind: 'open',
      tab: { id: session.currentId() },
      active: true,
    });
    expect(notices).toContain('Started a new session.');
  });

  it('discards a new empty tab when switching back to a saved session', async () => {
    const saved = await savedSession();
    const session = new SessionController(deps);
    await session.initialize(saved.meta.id);

    await session.newSession();
    const fresh = session.currentId()!;
    expect(fresh).not.toBe(saved.meta.id);
    expect(await store.load(fresh)).toBeUndefined();
    expect(state.sessionId).toBe(fresh);
    expect(state.sessionTabs.at(-1)?.id).toBe(fresh);
    expect(state.sessionTabs.map((tab) => tab.id)).toContain(fresh);

    await session.resume(saved.meta.id);

    expect(session.currentId()).toBe(saved.meta.id);
    expect(await store.load(fresh)).toBeUndefined();
    expect(openIds?.includes(fresh)).toBe(false);
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([saved.meta.id]);
  });

  it('switches to a saved session and discards the blank scratch tab', async () => {
    const file = await savedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);
    snapshot = { summary: '', turns: [turn('first task')] };
    await session.save();
    await session.newSession();
    const fresh = session.currentId()!;

    await session.resume(file.meta.id);

    expect(session.currentId()).toBe(file.meta.id);
    expect(await store.load(fresh)).toBeUndefined();
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([file.meta.id]);
    expect(snapshot.summary).toBe('');
    expect(snapshot.turns.map((entry) => entry.prompt)).toContain('first task');
    expect(state.transcript.map((item) => item.kind)).toContain('user');

    const reopened = new SessionController(deps);
    await reopened.initialize();
    expect(reopened.currentId()).not.toBe(file.meta.id);
    expect(state.sessionTabs.some((tab) => tab.id === file.meta.id)).toBe(true);
  });

  it('clears the current session and removes its file', async () => {
    const file = await savedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);

    expect(session.clear()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(await store.load(file.meta.id)).toBeUndefined();
    await session.save();
    await session.saveOnShutdown();
    expect(await store.load(file.meta.id)).toBeUndefined();
    expect(snapshot).toEqual({ summary: '', turns: [] });
    expect(state.transcript).toEqual([]);
    expect(state.sessionId).toBe(file.meta.id);
    expect(state.sessionTabs.find((tab) => tab.id === file.meta.id)?.title).toBe('New session');
  });

  it('removes another saved session and updates the picker list', async () => {
    const first = await savedSession();
    const second = store.create('Second session');
    second.context.turns.push(turn('second task'));
    await store.save(second);
    const session = new SessionController(deps);
    await session.initialize(first.meta.id);
    await session.refreshChoices();
    expect(session.choices().map((entry) => entry.id)).toContain(second.meta.id);

    expect(await session.remove(second.meta.id, 'Second session')).toBe(true);
    expect(await store.load(second.meta.id)).toBeUndefined();
    expect(session.choices().map((entry) => entry.id)).not.toContain(second.meta.id);
    expect(state.sessionTabs.some((tab) => tab.id === second.meta.id)).toBe(false);
    expect(notices.some((text) => text.startsWith('Deleted session'))).toBe(false);
  });

  it('deletes the current session by switching to another tab', async () => {
    const first = await savedSession();
    const second = store.create('Second session');
    second.context.turns.push(turn('second task'));
    await store.save(second);
    const session = new SessionController(deps);
    await session.initialize(first.meta.id);
    await session.refreshChoices();

    expect(await session.remove(first.meta.id, 'Saved session')).toBe(true);

    expect(session.currentId()).toBe(second.meta.id);
    expect(state.sessionId).toBe(second.meta.id);
    expect(await store.load(first.meta.id)).toBeUndefined();
    expect(state.sessionTabs.some((tab) => tab.id === first.meta.id)).toBe(false);
    expect(state.sessionTabs.some((tab) => tab.id === second.meta.id)).toBe(true);
    expect(state.transcript.map((item) => item.kind)).toContain('user');
    expect(notices.some((text) => text.startsWith('Deleted session'))).toBe(false);
  });

  it('deletes the last session by starting a fresh one', async () => {
    const file = await savedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);

    expect(await session.remove(file.meta.id, 'Saved session')).toBe(true);
    const fresh = session.currentId()!;

    expect(fresh).not.toBe(file.meta.id);
    expect(await store.load(file.meta.id)).toBeUndefined();
    expect(await store.load(fresh)).toBeUndefined();
    expect(state.sessionId).toBe(fresh);
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([fresh]);
    expect(openIds).toEqual([]);
    expect(state.transcript.some((item) => item.kind === 'user')).toBe(false);
    expect(notices.some((text) => text.startsWith('Deleted session'))).toBe(false);
  });

  it('reports a missing session and blocks current deletion while busy', async () => {
    const file = await savedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);

    expect(await session.remove('ses_missing_1234')).toBe(false);
    busy = true;
    expect(await session.remove(file.meta.id)).toBe(false);
    expect(errors).toHaveLength(2);
  });

  it('allows switching tabs while a task is running but blocks clear', async () => {
    const file = await savedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);
    busy = true;

    await session.newSession();
    expect(session.currentId()).not.toBe(file.meta.id);
    expect(errors).toHaveLength(0);

    await session.resume('ses_other_12345678');
    expect(session.clear()).toBe(false);
    expect(errors).toHaveLength(2);
  });

  it('keeps New session until the title agent replies, then saves it', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    state = { ...state, targetHosts: ['web-01'] };
    let reply!: (title: string | undefined) => void;
    runtime.suggestTitle = vi.fn(
      () => new Promise<string | undefined>((resolve) => {
        reply = resolve;
      }),
    );

    session.maybeTitle('check disk usage');
    expect(runtime.suggestTitle).toHaveBeenCalledWith('check disk usage', expect.any(AbortSignal));
    expect(state.sessionTabs.at(-1)?.title).toBe('New session');

    reply('Check disk usage');
    await vi.waitFor(() => expect(state.sessionTabs.at(-1)?.title).toBe('Check disk usage'));

    snapshot = { summary: '', turns: [turn()] };
    await session.save();
    const [summary] = await store.list();
    expect(summary?.title).toBe('Check disk usage');
    expect(summary?.titleSource).toBe('auto');
  });

  it('keeps a manual rename when the title agent finishes later', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    state = { ...state, targetHosts: ['web-01'] };
    let reply!: (title: string | undefined) => void;
    runtime.suggestTitle = vi.fn(
      () => new Promise<string | undefined>((resolve) => {
        reply = resolve;
      }),
    );

    session.maybeTitle('check disk');
    const id = session.currentId()!;
    expect(await session.rename(id, 'My session')).toBe(true);
    reply('Generated title');
    await Promise.resolve();

    expect(state.sessionTabs.at(-1)?.title).toBe('My session');
    expect((await store.load(id))?.meta.titleSource).toBe('manual');
  });

  it('retries naming on the next message while the session is untitled', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    state = { ...state, targetHosts: ['web-01'] };
    const suggest = vi
      .fn<NonNullable<SessionRuntime['suggestTitle']>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce('Second title');
    runtime.suggestTitle = suggest;

    session.maybeTitle('first');
    await vi.waitFor(() => expect(suggest).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(state.sessionTabs.at(-1)?.title).toBe('New session'));
    await new Promise((resolve) => setTimeout(resolve, 0));

    session.maybeTitle('second');
    await vi.waitFor(() => expect(state.sessionTabs.at(-1)?.title).toBe('Second title'));
    expect(suggest).toHaveBeenNthCalledWith(2, 'first', expect.any(AbortSignal));
  });

  it('skips automatic naming when disabled', async () => {
    deps.autoTitle = () => false;
    const session = new SessionController(deps);
    await session.initialize();
    state = { ...state, targetHosts: ['web-01'] };
    runtime.suggestTitle = vi.fn(async () => 'Generated title');

    session.maybeTitle('check disk');
    await Promise.resolve();
    expect(runtime.suggestTitle).not.toHaveBeenCalled();
    expect(state.sessionTabs.at(-1)?.title).toBe('New session');

    expect(session.nameFromAction('ping -c 3 127.0.0.1')).toBe(false);
    expect(state.sessionTabs.at(-1)?.title).toBe('New session');
  });

  it('names an untitled session from a local action without a model request', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    runtime.suggestTitle = vi.fn(async () => 'Generated title');

    expect(session.nameFromAction('ping -c 3 127.0.0.1')).toBe(true);
    expect(state.sessionTabs.at(-1)?.title).toBe('ping -c 3 127.0.0.1');
    expect(runtime.suggestTitle).not.toHaveBeenCalled();

    expect(session.nameFromAction('df -h')).toBe(false);
    expect(state.sessionTabs.at(-1)?.title).toBe('ping -c 3 127.0.0.1');

    snapshot = { summary: '', turns: [turn('ping')] };
    await session.save();
    const [summary] = await store.list();
    expect(summary?.title).toBe('ping -c 3 127.0.0.1');
    expect(summary?.titleSource).toBe('auto');
  });

  it('does not locally overwrite a manual title', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    const id = session.currentId()!;
    expect(await session.rename(id, 'My session')).toBe(true);

    expect(session.nameFromAction('df -h')).toBe(false);
    expect(state.sessionTabs.at(-1)?.title).toBe('My session');
  });
});
