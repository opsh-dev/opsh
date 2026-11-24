import { describe, expect, it } from 'vitest';
import { AppController } from '../../../src/ui/AppController.js';
import { UIStore } from '../../../src/ui/store.js';
import { TranscriptStream } from '../../../src/ui/transcript/transcriptStream.js';
import { buildTranscriptTurns } from '../../../src/ui/transcript/transcriptModel.js';
import { themes } from '../../../src/ui/theme.js';

function makeStream(store: UIStore): TranscriptStream {
  return new TranscriptStream({
    getState: () => store.getSnapshot(),
    update: (patch) => store.update(patch),
    addTranscript: (item) => store.addTranscript(item),
    nextTranscriptId: () => store.nextTranscriptId(),
    notice: (text, tone) => store.notice(text, tone),
    error: (text) => store.error(text),
  });
}

describe('session context controls', () => {
  it('reports an empty context before the first task', async () => {
    const controller = new AppController();
    await controller.handleSlash('/context');
    const item = controller.getSnapshot().transcript[0];
    expect(item).toMatchObject({ kind: 'command', command: '/context' });
    expect((item as { text: string }).text).toContain('Agent context is empty');
  });

  it('clears only the transcript with /clear and both with /reset', async () => {
    const controller = new AppController();
    controller.showNotice('first notice');
    await controller.handleSlash('/clear');
    expect(
      controller
        .getSnapshot()
        .transcript.some((item) => item.kind === 'notice' && item.text === 'first notice'),
    ).toBe(false);
    expect(controller.getSnapshot().transcript).toHaveLength(0);

    controller.showNotice('second notice');
    await controller.handleSlash('/reset');
    expect(
      controller
        .getSnapshot()
        .transcript.some((item) => item.kind === 'notice' && item.text === 'second notice'),
    ).toBe(false);
    expect(controller.getSnapshot().transcript).toHaveLength(0);
  });
});

describe('welcome panel', () => {
  it('stays visible while using commands', async () => {
    const controller = new AppController();
    expect(controller.getSnapshot().showWelcome).toBe(true);
    await controller.runPrompt('/help');
    expect(controller.getSnapshot().showWelcome).toBe(true);
  });

  it('stays hidden after /clear and /reset', async () => {
    const controller = new AppController();
    expect(controller.getSnapshot().showWelcome).toBe(true);
    await controller.handleSlash('/clear');
    expect(controller.getSnapshot().showWelcome).toBe(false);

    const resetController = new AppController();
    await resetController.handleSlash('/reset');
    expect(resetController.getSnapshot().showWelcome).toBe(false);
  });
});

describe('streaming text', () => {
  it('keeps the first chunk of assistant and thinking messages', () => {
    const store = new UIStore();
    const stream = makeStream(store);
    const handle = (event: unknown) => stream.handleAgentEvent(event as never);

    handle({ type: 'assistant-text', text: 'I' });
    handle({ type: 'assistant-text', text: "'ll check." });
    const assistant = store.getSnapshot().transcript.find((item) => item.kind === 'assistant');
    expect(assistant?.text).toBe("I'll check.");

    handle({ type: 'thinking-text', text: 'Plan' });
    handle({ type: 'thinking-text', text: 'ning' });
    const thinking = store.getSnapshot().transcript.find((item) => item.kind === 'thinking');
    expect(thinking?.text).toBe('Planning');
  });
});

describe('retry state', () => {
  it('shows a retry line and clears it when output resumes', () => {
    const store = new UIStore();
    const stream = makeStream(store);
    const turnId = stream.beginTurn();
    stream.handleAgentEvent({
      type: 'llm-retry',
      provider: 'gemini',
      model: 'gemini-2.5-pro',
      attempt: 2,
      maxAttempts: 3,
      delayMs: 4_000,
      retryAt: Date.now() + 4_000,
      kind: 'rate_limit',
      status: 429,
      message: 'gemini rate limited (HTTP 429)',
    });
    expect(store.getSnapshot().turns[turnId]?.retry).toMatchObject({
      attempt: 2,
      maxAttempts: 3,
      message: 'gemini rate limited (HTTP 429)',
    });

    stream.handleAgentEvent({ type: 'assistant-text', text: 'done' });
    expect(store.getSnapshot().turns[turnId]?.retry).toBeUndefined();
  });
});

describe('task errors', () => {
  it('keeps the red error notice and suppresses the duplicate task summary', () => {
    const store = new UIStore();
    const stream = makeStream(store);
    stream.beginTurn();
    const message =
      'opsh: gemini rejected the request (HTTP 404): This model models/gemini-2.5-flash is no longer available.';
    stream.handleAgentEvent({ type: 'error', message } as never);
    stream.handleAgentEvent({
      type: 'task-end',
      task: {
        id: 'failed-task',
        status: 'failed',
        summary: message,
        endedAt: new Date().toISOString(),
      },
    } as never);

    const transcript = store.getSnapshot().transcript;
    expect(
      transcript.filter((item) => item.kind === 'notice' && item.text === message),
    ).toHaveLength(1);
    expect(
      transcript.some((item) => item.kind === 'summary' && item.text === message),
    ).toBe(false);
  });

  it('keeps a summary when a task fails before emitting an error notice', () => {
    const store = new UIStore();
    const stream = makeStream(store);
    stream.beginTurn();
    const message = 'The target set is empty. Select hosts with /target or Space in the sidebar.';
    stream.handleAgentEvent({
      type: 'task-end',
      task: {
        id: 'empty-target',
        status: 'failed',
        summary: message,
        endedAt: new Date().toISOString(),
      },
    } as never);

    const transcript = store.getSnapshot().transcript;
    expect(
      transcript.some((item) => item.kind === 'summary' && item.text === message),
    ).toBe(true);
  });
});

describe('direct commands', () => {
  it('replaces the /run prompt with a user-owned command block', () => {
    const store = new UIStore();
    const stream = makeStream(store);
    store.addTranscript({ id: 'u1', kind: 'user', text: '/run hostname -I', at: 0, mode: 'plan' });
    stream.setDirectUserItem('u1');
    // Direct commands emit task-start before the first tool event. It must not
    // clear the marker that replaces the /run prompt with a user-owned block.
    stream.handleAgentEvent({
      type: 'task-start',
      task: { id: 'direct-1', startedAt: new Date().toISOString() },
    } as never);
    stream.handleAgentEvent({
      type: 'tool-event',
      event: {
        type: 'tool-start',
        name: 'run_command',
        summary: 'read-only: hostname -I',
        hosts: ['node1'],
      },
    });

    const transcript = store.getSnapshot().transcript;
    expect(transcript).toHaveLength(1);
    expect(transcript[0]).toMatchObject({
      kind: 'tool',
      text: 'read-only: hostname -I',
      tool: 'run_command',
      byUser: true,
      userMode: 'plan',
      hosts: ['node1'],
    });
    const blocks = buildTranscriptTurns(transcript, store.getSnapshot().turns);
    expect(blocks[0]?.kind).toBe('command-turn');

    stream.handleAgentEvent({
      type: 'task-end',
      task: {
        id: 'direct-1',
        status: 'completed',
        summary: 'Command completed on 1 host.',
        endedAt: new Date().toISOString(),
      },
    } as never);
    const finished = store.getSnapshot().transcript;
    expect(finished).toHaveLength(1);
    expect(finished.some((item) => item.kind === 'summary')).toBe(false);
  });
});

describe('slash command blocks', () => {
  it('routes a submitted slash command through the dispatcher', async () => {
    const controller = new AppController();
    controller.setInput('/status');
    controller.submitInput();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const transcript = controller.getSnapshot().transcript;
    expect(transcript.some((item) => item.kind === 'command' && item.command === '/status')).toBe(true);
  });

  it('opens the host maintenance menu from /hosts', async () => {
    const controller = new AppController();
    await controller.handleSlash('/hosts');
    const menu = controller.getSnapshot().menu;
    expect(menu).toMatchObject({ kind: 'hosts' });
    expect(menu?.items.map((item) => item.id)).toEqual([
      'add',
      'edit-host',
      'delete-host',
      'connect',
      'disconnect',
      'reconnect',
      'create-group',
      'rename-group',
      'delete-group',
      'move-host',
      'move-group-up',
      'move-group-down',
    ]);
    expect(controller.getSnapshot().transcript).toHaveLength(0);
  });

  it('wraps /status output and keeps the command line', async () => {
    const controller = new AppController();
    await controller.handleSlash('/status');
    const transcript = controller.getSnapshot().transcript;
    expect(transcript).toHaveLength(1);
    expect(transcript[0]).toMatchObject({ kind: 'command', command: '/status' });
    expect((transcript[0] as { text: string }).text).toContain('mode');
    expect(
      (transcript[0] as { sections?: Array<{ kind: string; format?: string }> }).sections?.[0],
    ).toMatchObject({ kind: 'report', format: 'text' });
  });

  it('opens a menu for commands that need a parameter', async () => {
    const controller = new AppController();
    await controller.handleSlash('/effort');
    expect(controller.getSnapshot().menu).toMatchObject({ kind: 'effort' });
    expect(controller.getSnapshot().transcript).toHaveLength(0);
  });

  it('opens the run form without running anything yet', async () => {
    const controller = new AppController();
    await controller.handleSlash('/run');
    expect(controller.getSnapshot().menu).toMatchObject({
      kind: 'run',
      inputFocused: true,
    });
    expect(controller.getSnapshot().transcript).toHaveLength(0);
  });

  it('creates one block per slash command', async () => {
    const controller = new AppController();
    await controller.handleSlash('/status');
    await controller.handleSlash('/context');
    const transcript = controller.getSnapshot().transcript;
    expect(transcript).toHaveLength(2);
    expect(transcript[1]).toMatchObject({ kind: 'command', command: '/context' });
  });

  it('does not create output blocks for state-only commands', async () => {
    const controller = new AppController();
    await controller.handleSlash('/target');
    expect(controller.getSnapshot().menu).toMatchObject({ kind: 'target' });
    controller.backMenu();
    await controller.handleSlash('/sidebar');
    expect(controller.getSnapshot().transcript).toHaveLength(0);
    expect(controller.getSnapshot().sidebarHidden).toBe(true);
  });

  it('clears without leaving a /clear block behind', async () => {
    const controller = new AppController();
    controller.showNotice('old output');
    await controller.handleSlash('/clear');
    expect(controller.getSnapshot().transcript).toHaveLength(0);
  });
});

describe('theme menu', () => {
  it('opens from /themes without leaving a transcript block', async () => {
    const controller = new AppController();
    await controller.handleSlash('/themes');
    expect(controller.getSnapshot().menu).toMatchObject({
      kind: 'theme',
      index: themes().findIndex((entry) => entry.id === controller.getSnapshot().themeId),
    });
    expect(controller.getSnapshot().transcript).toHaveLength(0);
  });

  it('previews live and restores on cancel until a theme is selected', async () => {
    const controller = new AppController();
    const original = controller.getSnapshot().themeId;
    await controller.handleSlash('/themes');

    controller.menuMove(1);
    expect(controller.getSnapshot().themePreview).toBe(themes()[1]?.id);
    expect(controller.getSnapshot().themeId).toBe(original);

    controller.backMenu();
    expect(controller.getSnapshot().menu).toBeUndefined();
    expect(controller.getSnapshot().themePreview).toBeUndefined();
    expect(controller.getSnapshot().themeId).toBe(original);
  });

  it('commits a hovered theme only when it is selected', async () => {
    const controller = new AppController();
    await controller.handleSlash('/themes');
    controller.setMenuIndex(2);
    expect(controller.getSnapshot().themeId).not.toBe(themes()[2]?.id);
    controller.chooseMenuItem();
    expect(controller.getSnapshot().themeId).toBe(themes()[2]?.id);
    expect(controller.getSnapshot().themePreview).toBeUndefined();
    expect(controller.getSnapshot().menu).toBeUndefined();
  });
});

describe('sidebar visibility', () => {
  it('starts visible and toggles', () => {
    const controller = new AppController();
    expect(controller.getSnapshot().sidebarHidden).toBe(false);
    controller.toggleSidebar();
    expect(controller.getSnapshot().sidebarHidden).toBe(true);
    controller.toggleSidebar();
    expect(controller.getSnapshot().sidebarHidden).toBe(false);
  });

  it('returns focus to the prompt when the sidebar is hidden', () => {
    const controller = new AppController();
    controller.toggleFocus();
    expect(controller.getSnapshot().focus).toBe('sidebar');

    controller.setSidebarHidden(true);
    expect(controller.getSnapshot().sidebarHidden).toBe(true);
    expect(controller.getSnapshot().focus).toBe('input');

    controller.toggleFocus();
    expect(controller.getSnapshot().focus).toBe('input');
  });
});

describe('agent turn state', () => {
  it('tracks live counters, finishes the turn, and deduplicates the final summary', () => {
    const store = new UIStore();
    const stream = makeStream(store);
    const turnId = stream.beginTurn();
    store.addTranscript({
      id: 'user-1',
      kind: 'user',
      text: 'Check the servers',
      at: Date.now(),
      turnId,
    });

    stream.handleAgentEvent({
      type: 'task-start',
      task: { id: 'task-1', startedAt: new Date().toISOString() },
    } as never);
    stream.handleAgentEvent({ type: 'thinking-text', text: 'Plan the check.' });
    stream.handleAgentEvent({
      type: 'tool-event',
      event: {
        type: 'tool-start',
        name: 'run_command',
        summary: 'read-only: uptime',
        hosts: ['web-01'],
      },
    });
    stream.handleAgentEvent({ type: 'assistant-text', text: 'All servers are healthy.' });
    stream.handleAgentEvent({
      type: 'task-end',
      task: {
        id: 'task-1',
        status: 'completed',
        summary: 'All servers are healthy.',
        endedAt: new Date(Date.now() + 1_500).toISOString(),
      },
    } as never);

    const state = store.getSnapshot();
    expect(state.turns[turnId]).toMatchObject({
      expanded: false,
      thoughts: 1,
      commands: 1,
      edits: 0,
      reads: 0,
    });
    expect(state.turns[turnId]?.finishedAt).toBeTypeOf('number');
    expect(state.activeTurnId).toBe(turnId);
    expect(state.transcript.some((item) => item.kind === 'summary')).toBe(false);
    expect(
      state.transcript.some(
        (item) => item.kind === 'assistant' && item.text === 'All servers are healthy.',
      ),
    ).toBe(true);
  });

  it('toggles the active turn from the controller', () => {
    const controller = new AppController();
    const state = controller.getSnapshot();
    expect(state.turns).toEqual({});
    controller.toggleTurn();
    // No turn yet, so the legacy host-output fallback is a no-op notice.
    expect(controller.getSnapshot().transcript.at(-1)?.kind).toBe('notice');
  });

  it('keeps Ctrl+O on the newest turn after an older summary is clicked', () => {
    const controller = new AppController();
    controller.update({
      transcript: [
        { id: 'u1', kind: 'user', text: 'first', at: 1, turnId: 'turn-1' },
        { id: 'a1', kind: 'assistant', text: 'first answer', at: 2, turnId: 'turn-1' },
        { id: 'u2', kind: 'user', text: 'second', at: 3, turnId: 'turn-2' },
        { id: 'a2', kind: 'assistant', text: 'second answer', at: 4, turnId: 'turn-2' },
      ],
      activeTurnId: 'turn-1',
    });

    // Clicking an older summary still toggles that turn.
    controller.toggleTurn('turn-1');
    expect(controller.getSnapshot().turns['turn-1']?.expanded).toBe(true);

    // Ctrl+O ignores the click and stays on the newest turn.
    controller.toggleTurn();
    const state = controller.getSnapshot();
    expect(state.turns['turn-2']?.expanded).toBe(true);
    expect(state.activeTurnId).toBe('turn-2');
  });
});
