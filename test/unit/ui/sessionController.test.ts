import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ApprovalMode, HostConfig } from '../../../src/config/types.js';
import type { ContextTurn, ConversationContextSnapshot } from '../../../src/agent/context.js';
import { SessionStore } from '../../../src/agent/session.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { initialUIState, type UIState } from '../../../src/ui/state.js';
import {
  SessionController,
  type SessionControllerDeps,
  type SessionRuntime,
} from '../../../src/ui/sessionController.js';
import { host } from '../../support/fixtures.js';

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
    expect(hidden.has(second.meta.id)).toBe(true);
    expect(await store.load(second.meta.id)).toBeDefined();

    await session.resume(second.meta.id);

    expect(hidden.has(second.meta.id)).toBe(false);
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
    await session.initialize();
    expect(session.currentId()).toBe(second.meta.id);

    expect(await session.hide(second.meta.id)).toBe(true);

    expect(session.currentId()).toBe(first.meta.id);
    expect(hidden.has(second.meta.id)).toBe(true);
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

  it('deletes a blank inactive tab instead of hiding it', async () => {
    const first = await savedSession();
    const blank = store.create('Blank');
    await store.save(blank);
    const session = new SessionController(deps);
    await session.initialize(first.meta.id);

    expect(state.sessionTabs.some((tab) => tab.id === blank.meta.id)).toBe(true);
    expect(await session.hide(blank.meta.id)).toBe(true);

    expect(await store.load(blank.meta.id)).toBeUndefined();
    expect(hidden.has(blank.meta.id)).toBe(false);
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
    expect(hidden.has(file.meta.id)).toBe(true);
    expect(await store.load(file.meta.id)).toBeDefined();
    expect(await store.load(fresh)).toBeDefined();
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([fresh]);
    expect(state.sessionTabTransition).toMatchObject({
      kind: 'replace',
      action: 'close',
      from: { id: file.meta.id },
      to: { id: fresh },
    });
    expect(state.focus).toBe('input');
  });

  it('skips closed tabs when choosing the latest session at launch', async () => {
    const first = await savedSession();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = store.create('Second session');
    second.context.turns.push(turn('second task'));
    await store.save(second);
    hidden.add(second.meta.id);

    const session = new SessionController(deps);
    await session.initialize();

    expect(session.currentId()).toBe(first.meta.id);
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([first.meta.id]);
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
    expect(await store.load(second)).toBeDefined();
    expect(state.sessionTabTransition).toMatchObject({
      action: 'new',
      from: { id: first },
      to: { id: second },
    });
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([second]);
    expect(await store.list()).toHaveLength(1);
  });

  it('replaces the only blank tab when closing it', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    const first = session.currentId()!;

    expect(await session.hide(first)).toBe(true);
    const second = session.currentId()!;

    expect(second).not.toBe(first);
    expect(hidden.has(first)).toBe(false);
    expect(await store.load(first)).toBeUndefined();
    expect(await store.load(second)).toBeDefined();
    expect(state.sessionTabTransition).toMatchObject({
      action: 'close',
      from: { id: first },
      to: { id: second },
    });
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([second]);
  });

  it('opens the most recent saved session by default', async () => {
    const first = await savedSession();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = store.create('Latest session');
    second.context.turns.push(turn('latest task'));
    await store.save(second);
    const session = new SessionController(deps);

    await session.initialize();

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
    expect(resetStreaming).toHaveBeenCalled();
    expect(notices.some((text) => text.startsWith('Resumed "Saved session"'))).toBe(true);
  });

  it('shows every saved session plus the current session as tabs', async () => {
    const first = await savedSession();
    const second = store.create('Second session');
    second.context.turns.push(turn('second task'));
    await store.save(second);
    const session = new SessionController(deps);

    await session.initialize(first.meta.id);

    expect(state.sessionId).toBe(first.meta.id);
    expect(state.sessionTabs.map((tab) => tab.title)).toEqual(['Saved session', 'Second session']);

    await session.newSession();
    expect(state.sessionTabs.at(-1)?.title).toBe('New session');
    expect(state.sessionTabs.some((tab) => tab.id === first.meta.id)).toBe(true);

    session.maybeTitle('check disk');
    expect(state.sessionTabs.at(-1)?.title).toBe('check disk');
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
    };

    expect(await session.save()).toBe(true);
    const loaded = await store.load(session.currentId()!);

    expect(loaded?.context).toEqual(snapshot);
    expect(loaded?.ui).toEqual({
      targetExpression: 'manual',
      targetHosts: ['db-01'],
      approvalMode: 'plan',
      modelId: 'mock',
      effort: 'low',
    });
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
    expect(resetStreaming).toHaveBeenCalledTimes(2);
    expect(notices).toContain('Started a new session.');
  });

  it('discards a new empty tab when switching back to a saved session', async () => {
    const saved = await savedSession();
    const session = new SessionController(deps);
    await session.initialize(saved.meta.id);

    await session.newSession();
    const fresh = session.currentId()!;
    expect(fresh).not.toBe(saved.meta.id);
    expect(await store.load(fresh)).toBeDefined();
    expect(state.sessionId).toBe(fresh);
    expect(state.sessionTabs.at(-1)?.id).toBe(fresh);
    expect(state.sessionTabs.map((tab) => tab.id)).toContain(fresh);

    await session.resume(saved.meta.id);

    expect(session.currentId()).toBe(saved.meta.id);
    expect(await store.load(fresh)).toBeUndefined();
    expect(hidden.has(fresh)).toBe(false);
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([saved.meta.id]);
  });

  it('switches to a saved session and discards the blank scratch tab', async () => {
    const file = await savedSession();
    const session = new SessionController(deps);
    await session.initialize();
    snapshot = { summary: '', turns: [turn('first task')] };
    await session.save();
    await session.newSession();
    const fresh = session.currentId()!;

    await session.resume(file.meta.id);

    expect(session.currentId()).toBe(file.meta.id);
    expect(await store.load(fresh)).toBeUndefined();
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([file.meta.id]);
    expect(snapshot).toEqual({ summary: '', turns: [turn('first task')] });
    expect(state.transcript.map((item) => item.kind)).toContain('user');

    const reopened = new SessionController(deps);
    await reopened.initialize();
    expect(reopened.currentId()).toBe(file.meta.id);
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
    expect(await store.load(fresh)).toBeDefined();
    expect(state.sessionId).toBe(fresh);
    expect(state.sessionTabs.map((tab) => tab.id)).toEqual([fresh]);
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

  it('refuses to switch or clear while a task is running', async () => {
    const file = await savedSession();
    const session = new SessionController(deps);
    await session.initialize(file.meta.id);
    busy = true;

    await session.newSession();
    await session.resume('ses_other_12345678');
    expect(session.clear()).toBe(false);
    expect(errors).toHaveLength(3);
    expect(session.currentId()).toBe(file.meta.id);
  });

  it('titles an untitled session from the first prompt', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    session.maybeTitle('check   disk\nusage');
    snapshot = { summary: '', turns: [turn()] };
    await session.save();

    const [summary] = await store.list();
    expect(summary?.title).toBe('check disk usage');
  });
});
