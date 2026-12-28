import { describe, expect, it } from 'vitest';
import { AppController } from '../../../src/ui/AppController.js';
import { UIStore } from '../../../src/ui/store.js';
import { toolNote } from '../../../src/ui/transcript/toolGroup.js';
import { turnSummaryLine } from '../../../src/ui/transcript/turnSummary.js';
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
  it('reports an empty context in a dialog before the first task', async () => {
    const controller = new AppController();
    await controller.handleSlash('/context');
    expect(controller.getSnapshot().transcript).toHaveLength(0);
    expect(controller.getSnapshot().report).toMatchObject({ title: 'Agent context' });
    expect(controller.getSnapshot().report?.body).toContain('Agent context is empty');
  });

  it('clears the transcript with /clear', async () => {
    const controller = new AppController();
    controller.notice('first notice');
    await controller.handleSlash('/clear');
    expect(
      controller
        .getSnapshot()
        .transcript.some((item) => item.kind === 'notice' && item.text === 'first notice'),
    ).toBe(false);
    expect(controller.getSnapshot().transcript).toHaveLength(0);
  });

  it('rejects the removed /reset command', async () => {
    const controller = new AppController();
    await controller.handleSlash('/reset');
    expect(controller.getSnapshot().transcript[0]).toMatchObject({
      kind: 'notice',
      tone: 'error',
    });
  });
});

describe('welcome panel', () => {
  it('stays visible while using commands', async () => {
    const controller = new AppController();
    expect(controller.getSnapshot().showWelcome).toBe(true);
    await controller.runPrompt('/help');
    expect(controller.getSnapshot().showWelcome).toBe(true);
  });

  it('stays hidden after /clear', async () => {
    const controller = new AppController();
    expect(controller.getSnapshot().showWelcome).toBe(true);
    await controller.handleSlash('/clear');
    expect(controller.getSnapshot().showWelcome).toBe(false);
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

  it('pauses the turn time around prompts, including one open when the task stops', () => {
    const store = new UIStore();
    const stream = makeStream(store);
    const id = stream.beginTurn();
    const turn = () => store.getSnapshot().turns[id]!;
    // A reattached run is timed from the task, not from when this client joined.
    stream.handleAgentEvent({ type: 'task-start', task: { id: 't', startedAt: new Date(1_000).toISOString() } } as never);
    expect(turn().startedAt).toBe(1_000);
    stream.handleAgentEvent({ type: 'waiting', since: 2_000, waitedMs: 0 });
    expect(turn()).toMatchObject({ waitingSince: 2_000, waitedMs: 0 });
    stream.handleAgentEvent({ type: 'waiting', waitedMs: 5_000 });
    expect(turn().waitingSince).toBeUndefined();
    stream.handleAgentEvent({ type: 'waiting', since: 9_000, waitedMs: 5_000 });
    stream.finishTurn(10_000);
    expect(turn()).toMatchObject({ finishedAt: 10_000, waitedMs: 6_000 });
    expect(turn().waitingSince).toBeUndefined();
  });

  it('keeps the streamed answer visible when the task is cancelled', () => {
    const store = new UIStore();
    const stream = makeStream(store);
    stream.beginTurn();
    stream.handleAgentEvent({ type: 'assistant-text', text: 'Half an answer' } as never);
    stream.handleAgentEvent({
      type: 'task-end',
      task: {
        id: 'cancelled-task',
        status: 'cancelled',
        summary: 'Task cancelled by the operator.',
        endedAt: new Date().toISOString(),
      },
    } as never);

    const transcript = store.getSnapshot().transcript;
    expect(transcript.find((item) => item.kind === 'assistant')).toMatchObject({
      text: 'Half an answer',
      streaming: false,
    });
    const blocks = buildTranscriptTurns(transcript, store.getSnapshot().turns);
    expect(blocks[0]).toMatchObject({
      kind: 'agent-turn',
      final: { kind: 'assistant', text: 'Half an answer' },
      afterFinal: [{ kind: 'notice', text: 'Task cancelled by the operator.' }],
    });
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
    controller.nav.setInput('/status');
    controller.nav.submitInput();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(controller.getSnapshot().transcript).toHaveLength(0);
    expect(controller.getSnapshot().report).toMatchObject({ title: 'Status' });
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

  it('opens /status output in a report dialog without a transcript block', async () => {
    const controller = new AppController();
    await controller.handleSlash('/status');
    expect(controller.getSnapshot().transcript).toHaveLength(0);
    expect(controller.getSnapshot().report).toMatchObject({ title: 'Status' });
    expect(controller.getSnapshot().report?.body).toContain('mode');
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
    controller.notice('old output');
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

    controller.menu.move(1);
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
    controller.menu.setIndex(2);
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
    controller.nav.toggleSidebar();
    expect(controller.getSnapshot().sidebarHidden).toBe(true);
    controller.nav.toggleSidebar();
    expect(controller.getSnapshot().sidebarHidden).toBe(false);
  });

  it('returns focus to the prompt when the sidebar is hidden', () => {
    const controller = new AppController();
    controller.nav.toggleFocus();
    expect(controller.getSnapshot().focus).toBe('sidebar');

    controller.nav.setSidebarHidden(true);
    expect(controller.getSnapshot().sidebarHidden).toBe(true);
    expect(controller.getSnapshot().focus).toBe('input');

    controller.nav.toggleFocus();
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

  it('keeps parallel tool output attached to its own call', () => {
    const store = new UIStore();
    const stream = makeStream(store);
    stream.handleAgentEvent({
      type: 'task-start',
      task: { id: 'parallel-1', startedAt: new Date().toISOString() },
    } as never);
    const emit = (event: Record<string, unknown>): void =>
      stream.handleAgentEvent({ type: 'tool-event', event } as never);

    emit({ type: 'tool-start', callId: 'call-a', name: 'read_file', summary: 'read-only: read a.txt', hosts: ['local'] });
    emit({ type: 'tool-start', callId: 'call-b', name: 'read_file', summary: 'read-only: read b.txt', hosts: ['local'] });
    emit({ type: 'host-start', callId: 'call-a', name: 'read_file', host: 'local', command: 'read a.txt' });
    emit({ type: 'host-start', callId: 'call-b', name: 'read_file', host: 'local', command: 'read b.txt' });
    emit({ type: 'host-data', callId: 'call-a', host: 'local', stream: 'stdout', chunk: 'A' });
    emit({ type: 'host-data', callId: 'call-b', host: 'local', stream: 'stdout', chunk: 'B' });
    emit({
      type: 'tool-result',
      callId: 'call-a',
      name: 'read_file',
      result: {
        tool: 'read_file',
        ok: true,
        summary: 'a',
        results: [{ host: 'local', status: 'ok', exitCode: 0, durationMs: 1, stdout: 'A', stderr: '' }],
      },
    });
    emit({
      type: 'tool-result',
      callId: 'call-b',
      name: 'read_file',
      result: {
        tool: 'read_file',
        ok: true,
        summary: 'b',
        results: [{ host: 'local', status: 'ok', exitCode: 0, durationMs: 1, stdout: 'B', stderr: '' }],
      },
    });

    const transcript = store.getSnapshot().transcript;
    const toolA = transcript.find((item) => item.kind === 'tool' && item.text.includes('a.txt'));
    const toolB = transcript.find((item) => item.kind === 'tool' && item.text.includes('b.txt'));
    const outputA = transcript.find((item) => item.kind === 'host-output' && item.toolId === toolA?.id);
    const outputB = transcript.find((item) => item.kind === 'host-output' && item.toolId === toolB?.id);
    expect(outputA?.stdout).toBe('A');
    expect(outputB?.stdout).toBe('B');
  });

  it('shows the progress of a transfer until it ends', () => {
    const store = new UIStore();
    const stream = makeStream(store);
    stream.handleAgentEvent({ type: 'task-start', task: { id: 'up-1', startedAt: new Date().toISOString() } } as never);
    const emit = (event: Record<string, unknown>): void =>
      stream.handleAgentEvent({ type: 'tool-event', event: { callId: 'call-a', ...event } } as never);
    const note = (): string | undefined => {
      const { transcript } = store.getSnapshot();
      const tool = transcript.find((item) => item.kind === 'tool')!;
      const outputs = transcript.filter((item) => item.kind === 'host-output');
      return toolNote({ kind: 'tool-group', id: tool.id, tool, outputs } as never);
    };
    const summary = (): string => {
      const { transcript, turns } = store.getSnapshot();
      const turn = buildTranscriptTurns(transcript, turns).find((block) => block.kind === 'agent-turn')!;
      return turnSummaryLine(turn as never);
    };
    emit({ type: 'tool-start', name: 'upload_file', summary: 'upload', hosts: ['a', 'b'] });
    for (const host of ['a', 'b']) emit({ type: 'host-start', name: 'upload_file', host });
    expect(note()).toBeUndefined();
    emit({ type: 'host-progress', host: 'a', done: 1024, total: 4096 });
    expect(note()).toBe('1.0 KB of 4.0 KB, 25%');
    emit({ type: 'host-progress', host: 'b', done: 3072, total: 4096 });
    expect(note()).toBe('4.0 KB of 8.0 KB, 50%');
    // The steps are collapsed by default, so the summary line shows it too.
    expect(summary()).toContain('Copying 50% of 8.0 KB');
    emit({
      type: 'tool-result',
      name: 'upload_file',
      result: {
        tool: 'upload_file',
        ok: true,
        summary: 'done',
        results: ['a', 'b'].map((host) => ({ host, status: 'ok', exitCode: 0, durationMs: 1, stdout: 'x', stderr: '' })),
      },
    });
    expect(note()).toBeUndefined();
    expect(summary()).not.toContain('Copying');
  });

  it('shows failure reasons for settled tools without host output', () => {
    const store = new UIStore();
    const stream = makeStream(store);
    stream.handleAgentEvent({
      type: 'task-start',
      task: { id: 'failed-1', startedAt: new Date().toISOString() },
    } as never);
    const emit = (event: Record<string, unknown>): void =>
      stream.handleAgentEvent({ type: 'tool-event', event } as never);

    emit({
      type: 'tool-start',
      callId: 'call-a',
      name: 'run_command',
      summary: 'modifying: uptime',
      hosts: [],
      risk: 'modifying',
      detail: 'uptime',
    });
    emit({
      type: 'tool-result',
      callId: 'call-a',
      name: 'run_command',
      result: {
        tool: 'run_command',
        ok: false,
        summary: 'Invalid arguments for tool "run_command"\n- path: missing',
        results: [],
      },
    });

    const transcript = store.getSnapshot().transcript;
    expect(transcript.find((item) => item.kind === 'tool')).toMatchObject({
      ok: false,
      state: 'failed',
      risk: 'modifying',
      detail: 'uptime',
    });
    expect(transcript.find((item) => item.kind === 'notice')).toMatchObject({
      tone: 'warn',
      text: expect.stringContaining('Invalid arguments for tool "run_command"'),
    });
  });

  it('toggles the active turn from the controller', () => {
    const controller = new AppController();
    const state = controller.getSnapshot();
    expect(state.turns).toEqual({});
    controller.nav.toggleTurn();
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
    controller.nav.toggleTurn('turn-1');
    expect(controller.getSnapshot().turns['turn-1']?.expanded).toBe(true);

    // Ctrl+O ignores the click and stays on the newest turn.
    controller.nav.toggleTurn();
    const state = controller.getSnapshot();
    expect(state.turns['turn-2']?.expanded).toBe(true);
    expect(state.activeTurnId).toBe('turn-2');
  });
});
