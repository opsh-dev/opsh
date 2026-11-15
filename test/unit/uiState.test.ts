import { describe, expect, it } from 'vitest';
import { AppController } from '../../src/ui/AppController.js';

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
    expect(controller.getSnapshot().transcript).toHaveLength(1);

    controller.showNotice('second notice');
    await controller.handleSlash('/reset');
    expect(
      controller
        .getSnapshot()
        .transcript.some((item) => item.kind === 'notice' && item.text === 'second notice'),
    ).toBe(false);
    expect(controller.getSnapshot().transcript).toHaveLength(1);
  });
});

describe('thinking display', () => {
  it('starts hidden and can be toggled from the prompt', async () => {
    const controller = new AppController();
    expect(controller.getSnapshot().showThinking).toBe(false);

    controller.toggleThinking();
    expect(controller.getSnapshot().showThinking).toBe(true);

    await controller.handleSlash('/thinking hide');
    expect(controller.getSnapshot().showThinking).toBe(false);
  });
});

describe('streaming text', () => {
  it('keeps the first chunk of assistant and thinking messages', () => {
    const controller = new AppController();
    const handle = (event: unknown) =>
      (controller as unknown as { handleAgentEvent: (event: unknown) => void }).handleAgentEvent(event);

    handle({ type: 'assistant-text', text: 'I' });
    handle({ type: 'assistant-text', text: "'ll check." });
    const assistant = controller.getSnapshot().transcript.find((item) => item.kind === 'assistant');
    expect(assistant?.text).toBe("I'll check.");

    handle({ type: 'thinking-text', text: 'Plan' });
    handle({ type: 'thinking-text', text: 'ning' });
    const thinking = controller.getSnapshot().transcript.find((item) => item.kind === 'thinking');
    expect(thinking?.text).toBe('Planning');
  });
});

describe('direct commands', () => {
  it('replaces the /run prompt with a user-owned command block', () => {
    const controller = new AppController();
    const internal = controller as unknown as {
      addTranscript: (item: unknown) => void;
      directUserItemId?: string;
      handleToolEvent: (event: unknown) => void;
    };
    internal.addTranscript({ id: 'u1', kind: 'user', text: '/run hostname -I', at: 0 });
    internal.directUserItemId = 'u1';
    internal.handleToolEvent({
      type: 'tool-start',
      name: 'run_command',
      summary: 'read-only: hostname -I',
      hosts: ['node1'],
    });

    const transcript = controller.getSnapshot().transcript;
    expect(transcript).toHaveLength(1);
    expect(transcript[0]).toMatchObject({
      kind: 'tool',
      text: 'read-only: hostname -I',
      tool: 'run_command',
      byUser: true,
      hosts: ['node1'],
    });
  });
});

describe('slash command blocks', () => {
  it('wraps /hosts output in a You command block', async () => {
    const controller = new AppController();
    await controller.handleSlash('/hosts');
    const transcript = controller.getSnapshot().transcript;
    expect(transcript).toHaveLength(1);
    expect(transcript[0]).toMatchObject({ kind: 'command', command: '/hosts' });
    expect((transcript[0] as { text: string }).text).toContain('No hosts configured');
  });

  it('wraps /status output and keeps the command line', async () => {
    const controller = new AppController();
    await controller.handleSlash('/status');
    const transcript = controller.getSnapshot().transcript;
    expect(transcript).toHaveLength(1);
    expect(transcript[0]).toMatchObject({ kind: 'command', command: '/status' });
    expect((transcript[0] as { text: string }).text).toContain('policy');
  });

  it('keeps report footers inside the command block', async () => {
    const controller = new AppController();
    await controller.handleSlash('/effort');
    const item = controller.getSnapshot().transcript[0] as {
      kind: string;
      footer?: string;
    };
    expect(item.kind).toBe('command');
    expect(item.footer).toContain('Saved per model');
  });

  it('creates one block per slash command', async () => {
    const controller = new AppController();
    await controller.handleSlash('/status');
    await controller.handleSlash('/effort');
    const transcript = controller.getSnapshot().transcript;
    expect(transcript).toHaveLength(2);
    expect(transcript[1]).toMatchObject({ kind: 'command', command: '/effort' });
  });

  it('wraps argument commands too', async () => {
    const controller = new AppController();
    await controller.handleSlash('/target');
    const transcript = controller.getSnapshot().transcript;
    expect(transcript).toHaveLength(1);
    expect(transcript[0]).toMatchObject({ kind: 'command', command: '/target' });
  });

  it('shows /clear as a command block after clearing', async () => {
    const controller = new AppController();
    controller.showNotice('old output');
    await controller.handleSlash('/clear');
    const transcript = controller.getSnapshot().transcript;
    expect(transcript).toHaveLength(1);
    expect(transcript[0]).toMatchObject({ kind: 'command', command: '/clear' });
    expect((transcript[0] as { text: string }).text).toContain('Transcript cleared');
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

  it('hides the sidebar during selection mode and restores it', () => {
    const controller = new AppController();
    controller.toggleFocus();
    expect(controller.getSnapshot().focus).toBe('sidebar');

    controller.enterSelectionMode();
    expect(controller.getSnapshot().sidebarHidden).toBe(true);
    expect(controller.getSnapshot().focus).toBe('input');

    controller.exitSelectionMode();
    expect(controller.getSnapshot().sidebarHidden).toBe(false);
    expect(controller.getSnapshot().focus).toBe('sidebar');
  });

  it('keeps a sidebar hidden before selection mode hidden afterwards', () => {
    const controller = new AppController();
    controller.setSidebarHidden(true);

    controller.enterSelectionMode();
    expect(controller.getSnapshot().sidebarHidden).toBe(true);

    controller.exitSelectionMode();
    expect(controller.getSnapshot().sidebarHidden).toBe(true);
  });

  it('does not show the sidebar while selection mode is active', () => {
    const controller = new AppController();
    controller.enterSelectionMode();

    controller.toggleSidebar();
    expect(controller.getSnapshot().sidebarHidden).toBe(true);

    controller.setSidebarHidden(false);
    expect(controller.getSnapshot().sidebarHidden).toBe(true);

    controller.exitSelectionMode();
    expect(controller.getSnapshot().sidebarHidden).toBe(false);
  });
});
