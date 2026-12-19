import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_SESSION_TITLE,
  SessionStore,
  hasSessionContent,
  isSessionId,
  titleFromPrompt,
} from '../../../src/agent/session.js';
import type { SessionFile } from '../../../src/agent/session.js';
import type { ContextTurn } from '../../../src/agent/context.js';

const turn = (prompt: string): ContextTurn => ({
  prompt,
  summary: `${prompt} done`,
  status: 'completed',
  actions: [],
  at: '2026-11-26T10:00:00.000Z',
});

describe('session store', () => {
  let dir: string;
  let store: SessionStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-sessions-'));
    store = new SessionStore(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  function session(prompt = 'check disk'): SessionFile {
    const created = store.create();
    created.context.turns.push(turn(prompt));
    created.ui = {
      targetExpression: 'web',
      targetHosts: ['web-01'],
      approvalMode: 'build',
      modelId: 'mock',
      effort: 'medium',
    };
    return created;
  }

  it('creates valid ids and titles', () => {
    const created = store.create();
    expect(isSessionId(created.meta.id)).toBe(true);
    expect(created.meta.title).toBe(DEFAULT_SESSION_TITLE);
    expect(titleFromPrompt('  check\n\tdisk  ', 20)).toBe('check disk');
    expect(titleFromPrompt('x'.repeat(200), 20)).toHaveLength(20);
    expect(titleFromPrompt('\u0000\u0001', 20)).toBe(DEFAULT_SESSION_TITLE);
    expect(titleFromPrompt('\u009b2J', 20)).toBe('2J');
    expect(titleFromPrompt('\u0080\u009f', 20)).toBe(DEFAULT_SESSION_TITLE);
    expect(titleFromPrompt('check\u009bdisk', 20)).toBe('check disk');
  });

  it('round-trips context and UI with mode 0600', async () => {
    const created = session();
    await store.save(created);
    const loaded = await store.load(created.meta.id);

    expect(loaded).toEqual(created);
    const stat = await fs.stat(store.pathFor(created.meta.id));
    expect(stat.mode & 0o777).toBe(0o600);
  });

  it('round-trips prompt mentions', async () => {
    const created = store.create();
    created.context.turns.push({
      ...turn('inspect @src/main.ts'),
      mentions: [{ path: 'src/main.ts', type: 'file' }],
    });
    await store.save(created);
    expect((await store.load(created.meta.id))?.context.turns[0]?.mentions).toEqual([
      { path: 'src/main.ts', type: 'file' },
    ]);
  });

  it('keeps automatic and manual title sources', async () => {
    const automatic = store.create();
    automatic.meta.title = 'Check disk usage';
    automatic.meta.titleSource = 'auto';
    await store.save(automatic);
    expect((await store.load(automatic.meta.id))?.meta.titleSource).toBe('auto');

    const manual = store.create('Operator name');
    expect(manual.meta.titleSource).toBe('manual');
    await store.save(manual);
    expect((await store.load(manual.meta.id))?.meta.titleSource).toBe('manual');
  });

  it('treats a legacy non-default title as manual', async () => {
    const created = session();
    created.meta.title = 'Legacy prompt title';
    const payload = { ...created, meta: { ...created.meta, titleSource: undefined } };
    await fs.writeFile(store.pathFor(created.meta.id), `${JSON.stringify(payload)}\n`);
    expect((await store.load(created.meta.id))?.meta.titleSource).toBe('manual');
  });

  it('lists newest first and loads the latest', async () => {
    const first = session('first');
    await store.save(first);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = session('second');
    await store.save(second);

    const list = await store.list();
    expect(list.map((entry) => entry.id)).toEqual([second.meta.id, first.meta.id]);
    expect(list[0]?.turns).toBe(1);
    expect((await store.latest())?.meta.id).toBe(second.meta.id);
  });

  it('skips corrupt and foreign files', async () => {
    const created = session();
    await store.save(created);
    await fs.writeFile(path.join(dir, 'broken.json'), '{not json');
    await fs.writeFile(path.join(dir, 'notes.txt'), 'ignore me');
    await fs.writeFile(path.join(dir, 'ses_other.json'), '{"version":1}');

    const list = await store.list();
    expect(list.map((entry) => entry.id)).toEqual([created.meta.id]);
    expect(await store.load('ses_other')).toBeUndefined();
  });

  it('rejects invalid ids and path traversal', async () => {
    expect(isSessionId('../config')).toBe(false);
    expect(await store.load('../config')).toBeUndefined();
    expect(await store.remove('../config')).toBe(false);
    await expect(store.save({ ...session(), meta: { ...session().meta, id: '../escape' } })).rejects.toThrow();
  });

  it('removes a session and reports a missing one', async () => {
    const created = session();
    await store.save(created);
    expect(await store.remove(created.meta.id)).toBe(true);
    expect(await store.load(created.meta.id)).toBeUndefined();
    expect(await store.remove(created.meta.id)).toBe(false);
  });

  it('serializes concurrent saves', async () => {
    const created = session('first');
    await store.save(created);
    created.context.turns[0]!.prompt = 'second';
    await Promise.all([store.save(created), store.save(created)]);
    const loaded = await store.load(created.meta.id);
    expect(loaded?.context.turns[0]?.prompt).toBe('second');
  });

  it('detects content', () => {
    const empty = store.create();
    expect(hasSessionContent(empty)).toBe(false);
    empty.context.summary = 'earlier';
    expect(hasSessionContent(empty)).toBe(true);
  });

  it('appends new turns without rewriting the log', async () => {
    const created = session('first');
    await store.save(created);
    const file = store.pathFor(created.meta.id);
    const before = await fs.readFile(file, 'utf8');
    const lines = before.trim().split('\n').length;

    created.context.turns.push(turn('second'));
    await store.save(created);
    const after = await fs.readFile(file, 'utf8');

    expect(after.startsWith(before)).toBe(true);
    expect(after.trim().split('\n').length).toBe(lines + 2); // turn + meta
    expect((await store.load(created.meta.id))?.context.turns.map((entry) => entry.prompt)).toEqual([
      'first',
      'second',
    ]);
  });

  it('migrates a v1 JSON session on the next save', async () => {
    const created = session('legacy');
    const legacy = path.join(dir, `${created.meta.id}.json`);
    await fs.writeFile(
      legacy,
      `${JSON.stringify({ ...created, version: 1, context: { summary: '', turns: [turn('legacy')] } })}\n`,
    );

    const loaded = await store.load(created.meta.id);
    expect(loaded?.context.turns[0]?.prompt).toBe('legacy');
    expect(loaded?.context.turns[0]?.id).toBeDefined();

    await store.save(loaded!);
    expect((await store.load(created.meta.id))?.context.turns[0]?.prompt).toBe('legacy');
    await expect(fs.stat(legacy)).rejects.toThrow();
    expect((await fs.stat(`${legacy}.v1.bak`)).isFile()).toBe(true);
  });

  it('tolerates a corrupt final log line', async () => {
    const created = session('kept');
    await store.save(created);
    await fs.appendFile(store.pathFor(created.meta.id), '{"kind":"turn"');

    const loaded = await store.load(created.meta.id);
    expect(loaded?.context.turns.map((entry) => entry.prompt)).toEqual(['kept']);
  });

  it('round-trips the active leaf and branch parent links', async () => {
    const created = store.create();
    created.context.turns.push(
      { ...turn('root'), id: 't1', parentId: null },
      { ...turn('left'), id: 't2', parentId: 't1', label: 'fix nginx' },
      { ...turn('right'), id: 't3', parentId: 't1' },
    );
    created.context.leafId = 't2';
    await store.save(created);

    const loaded = await store.load(created.meta.id);
    expect(loaded?.context.leafId).toBe('t2');
    expect(loaded?.context.turns.map((entry) => entry.parentId)).toEqual([null, 't1', 't1']);
    expect(loaded?.context.turns[1]?.label).toBe('fix nginx');
  });

  it('round-trips native turn messages', async () => {
    const created = store.create();
    created.context.turns.push({
      ...turn('inspect uptime'),
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'inspect uptime' }] },
        {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'call-1',
              name: 'run_command',
              input: { command: 'uptime' },
            },
          ],
        },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'call-1',
              tool_name: 'run_command',
              content: 'up 1 day',
            },
          ],
        },
      ],
    });

    await store.save(created);
    const loaded = await store.load(created.meta.id);
    expect(loaded?.context.turns[0]?.messages).toEqual(created.context.turns[0]?.messages);
  });
});
