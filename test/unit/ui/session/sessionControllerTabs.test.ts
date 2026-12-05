import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ApprovalMode, HostConfig } from '../../../../src/config/types.js';
import type { ContextTurn, ConversationContextSnapshot } from '../../../../src/agent/context.js';
import { SessionStore } from '../../../../src/agent/session.js';
import { Redactor } from '../../../../src/safety/redaction.js';
import { initialUIState, type UIState } from '../../../../src/ui/state.js';
import { SessionController, type SessionRuntime } from '../../../../src/ui/session/sessionController.js';
import type { TabViewStore } from '../../../../src/ui/session/tabView.js';
import type { TranscriptStream } from '../../../../src/ui/transcript/transcriptStream.js';
import { host } from '../../../support/fixtures.js';

const turn = (prompt = 'check disk'): ContextTurn => ({
  prompt,
  summary: 'Disk is 80% full.',
  status: 'completed',
  actions: [],
  at: '2026-11-26T10:00:00.000Z',
});

interface FakeTabRuntime extends SessionRuntime {
  id: string;
  busy: boolean;
}

describe('concurrent session tabs', () => {
  let dir: string;
  let store: SessionStore;
  let state: UIState;
  let runtimeById: Map<string, FakeTabRuntime>;
  let viewById: Map<string, TabViewStore>;
  let activeRuntime: SessionRuntime | undefined;
  let hidden: Set<string>;
  let openIds: string[] | undefined;
  let deps: ConstructorParameters<typeof SessionController>[0];

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-session-tabs-'));
    store = new SessionStore(dir);
    state = { ...initialUIState(), ready: true };
    runtimeById = new Map();
    viewById = new Map();
    activeRuntime = undefined;
    hidden = new Set();
    openIds = undefined;
    const hosts: HostConfig[] = [host('web-01'), host('db-01')];
    const stream = { resetStreaming: vi.fn() } as unknown as TranscriptStream;

    deps = {
      getState: () => state,
      update: (patch) => {
        state = { ...state, ...patch };
      },
      addTranscript: (item) => {
        state = { ...state, transcript: [...state.transcript, item] };
      },
      nextTranscriptId: (() => {
        let id = 0;
        return () => `t${++id}`;
      })(),
      notice: vi.fn(),
      error: vi.fn(),
      resetStreaming: vi.fn(),
      redactor: () => new Redactor(),
      runtime: () => activeRuntime ?? ({} as SessionRuntime),
      createTab: (id, view, file) => {
        const runtime: FakeTabRuntime = {
          id,
          busy: false,
          model: { id: 'mock' },
          isBusy: () => runtime.busy,
          contextSnapshot: () => structuredClone(snapshotOf(file)),
          restoreContext: (snapshot) => {
            file.context = structuredClone(snapshot);
          },
          clearContext: () => {
            file.context = { summary: '', turns: [] };
          },
          requestApprovalMode: vi.fn(),
          setEffort: vi.fn(),
          cancel: () => {
            runtime.busy = false;
          },
        };
        runtimeById.set(id, runtime);
        viewById.set(id, view);
        return { runtime, stream };
      },
      setActiveRuntime: (runtime) => {
        activeRuntime = runtime;
      },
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

  function snapshotOf(file: { context: ConversationContextSnapshot }): ConversationContextSnapshot {
    return file.context;
  }

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function saveSession(title = 'Task'): Promise<string> {
    const file = store.create(title);
    file.context.turns.push(turn());
    await store.save(file);
    return file.meta.id;
  }

  it('marks attention without changing the active tab', async () => {
    const first = await saveSession('First session');
    const second = await saveSession('Second session');
    const session = new SessionController(deps);
    await session.initialize(first);
    await session.resume(second);

    session.setSessionAttention(first, true);
    expect(session.currentId()).toBe(second);
    expect(state.sessionTabs.find((tab) => tab.id === first)?.attention).toBe(true);

    session.setSessionAttention(first, false);
    expect(state.sessionTabs.find((tab) => tab.id === first)?.attention).toBeUndefined();
  });

  it('brings a hidden running tab back for attention without selecting it', async () => {
    const saved = await saveSession('Running session');
    const session = new SessionController(deps);
    await session.initialize(saved);
    const runtime = runtimeById.get(saved)!;
    const view = viewById.get(saved)!;
    runtime.busy = true;
    view.update({ taskRunning: true });
    await session.newSession();
    const active = session.currentId()!;
    await session.hide(saved);
    expect(state.sessionTabs.some((tab) => tab.id === saved)).toBe(false);

    session.setSessionAttention(saved, true);
    expect(session.currentId()).toBe(active);
    expect(state.sessionTabs.find((tab) => tab.id === saved)?.attention).toBe(true);
    session.setSessionAttention(saved, false);
  });

  it('keeps another tab running while a new tab is created and selected', async () => {
    const session = new SessionController(deps);
    await session.initialize();
    const first = session.currentId()!;
    const firstRuntime = runtimeById.get(first)!;
    const firstView = viewById.get(first)!;
    firstRuntime.busy = true;
    firstView.update({ taskRunning: true });
    expect(state.sessionTabs.find((tab) => tab.id === first)?.running).toBe(true);

    await session.newSession();
    const second = session.currentId()!;
    expect(second).not.toBe(first);
    expect(firstRuntime.busy).toBe(true);
    expect(runtimeById.get(second)).not.toBe(firstRuntime);

    await session.resume(first);
    expect(session.currentId()).toBe(first);
    expect(state.taskRunning).toBe(true);
    expect(state.sessionTabs.find((tab) => tab.id === first)?.running).toBe(true);
  });

  it('keeps a running tab alive when it is closed and reopened from the picker', async () => {
    const saved = await saveSession('Running session');
    const session = new SessionController(deps);
    await session.initialize(saved);
    const runtime = runtimeById.get(saved)!;
    const view = viewById.get(saved)!;
    runtime.busy = true;
    view.update({ taskRunning: true });

    await session.newSession();
    const other = session.currentId()!;
    await session.hide(saved);

    expect(hidden.has(saved)).toBe(false);
    expect(openIds?.includes(saved)).toBe(false);
    expect(state.sessionTabs.some((tab) => tab.id === saved)).toBe(false);
    expect(runtimeById.has(saved)).toBe(true);
    expect(await store.load(saved)).toBeDefined();

    await session.resume(saved);
    expect(session.currentId()).toBe(saved);
    expect(session.currentId()).not.toBe(other);
    expect(state.taskRunning).toBe(true);
  });

  it('closes a running active tab by hiding it and switching to another tab', async () => {
    const saved = await saveSession('Running session');
    const second = await saveSession('Second session');
    const session = new SessionController(deps);
    await session.initialize(saved);
    const runtime = runtimeById.get(saved)!;
    const view = viewById.get(saved)!;
    runtime.busy = true;
    view.update({ taskRunning: true });

    await session.resume(second);
    expect(session.currentId()).toBe(second);
    await session.resume(saved);
    expect(session.currentId()).toBe(saved);

    expect(await session.hide(saved)).toBe(true);

    expect(session.currentId()).toBe(second);
    expect(openIds?.includes(saved)).toBe(false);
    expect(runtimeById.get(saved)?.busy).toBe(true);
    expect(state.sessionTabs.some((tab) => tab.id === saved)).toBe(false);
  });
});
