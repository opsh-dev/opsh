import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ContextTurn } from '../../../src/schema/session.js';
import {
  buildRunbookDraftFromTurn,
  canSaveTurnAsRunbook,
  formatRunbookDraftReview,
  formatRunbookDraftYaml,
  runbookFilePath,
  saveRunbookYaml,
  suggestRunbookId,
} from '../../../src/agent/runbookSave.js';

function turn(actions: ContextTurn['actions']): ContextTurn {
  return {
    id: 'turn-1',
    prompt: 'Restart nginx and reload it',
    summary: 'Done',
    status: 'completed',
    targetHosts: ['web-01', 'web-02'],
    actions,
    at: '2026-12-19T12:00:00.000Z',
  };
}

const okResult = (host: string) => ({
  host,
  status: 'ok' as const,
  exitCode: 0,
  durationMs: 5,
});

const failedResult = (host: string) => ({
  host,
  status: 'failed' as const,
  exitCode: 1,
  durationMs: 5,
});

describe('runbook from session turn', () => {
  it('extracts successful run_command actions and preserves sudo, timeout, and host narrowing', () => {
    const draft = buildRunbookDraftFromTurn(
      turn([
        {
          id: 'a1',
          tool: 'run_command',
          command: 'systemctl restart nginx',
          label: 'Restart nginx',
          ok: true,
          sudo: true,
          timeout: 30,
          summary: 'ok',
          outcomes: ['web-01: ok exit 0', 'web-02: ok exit 0'],
          results: [okResult('web-01'), okResult('web-02')],
        },
        {
          id: 'a2',
          tool: 'run_command',
          command: 'uptime',
          ok: true,
          summary: 'ok',
          outcomes: ['web-01: ok exit 0'],
          results: [okResult('web-01')],
        },
        {
          id: 'a3',
          tool: 'write_file',
          command: 'echo ignored',
          ok: true,
          summary: 'wrote file',
          outcomes: [],
          results: [],
        },
        {
          id: 'a4',
          tool: 'run_command',
          command: 'false',
          label: 'Failed probe',
          ok: false,
          summary: 'failed',
          outcomes: ['web-01: failed exit 1'],
          results: [failedResult('web-01')],
        },
        {
          id: 'a5',
          tool: 'run_command',
          command: 'echo [REDACTED]',
          label: 'Echo secret marker',
          ok: true,
          summary: 'ok',
          outcomes: ['web-01: ok exit 0'],
          results: [okResult('web-01')],
        },
      ]),
    );

    expect(draft.name).toBe('Restart nginx and reload it');
    expect(draft.steps).toEqual([
      {
        name: 'Restart nginx',
        command: 'systemctl restart nginx',
        sudo: true,
        timeout: 30,
      },
      { name: 'uptime', command: 'uptime', hosts: 'web-01' },
      { name: 'Echo secret marker', command: 'echo [REDACTED]', hosts: 'web-01' },
    ]);
    expect(draft.skipped).toEqual([
      { tool: 'write_file', reason: 'only run_command steps are saved' },
      { tool: 'run_command', reason: 'the command did not succeed on every host' },
    ]);
    expect(draft.warnings).toEqual([
      expect.stringContaining('redacted or placeholder value'),
    ]);
  });

  it('is only available for a turn with a successful command', () => {
    const read = (tool: string) => ({ tool, ok: true, summary: 'ok', outcomes: [] });
    const command = (ok: boolean) => ({
      tool: 'run_command',
      command: 'uptime',
      ok,
      summary: '',
      outcomes: [],
      results: [ok ? okResult('web-01') : failedResult('web-01')],
    });
    expect(canSaveTurnAsRunbook(turn([]))).toBe(false);
    expect(canSaveTurnAsRunbook(turn([read('glob'), read('glob'), read('read_file')]))).toBe(false);
    expect(canSaveTurnAsRunbook(turn([command(false)]))).toBe(false);
    expect(canSaveTurnAsRunbook(turn([read('glob'), command(true)]))).toBe(true);
  });

  it('never turns a local command into a remote step', () => {
    const run = (command: string, host: string) => ({
      tool: 'run_command',
      command,
      ok: true,
      summary: 'ok',
      outcomes: [],
      results: [okResult(host)],
    });
    const mixed = buildRunbookDraftFromTurn(
      turn([run('rm -rf build', 'local'), run('uptime', 'web-01')]),
    );
    expect(mixed.steps.map((step) => step.command)).toEqual(['uptime']);
    expect(mixed.skipped).toEqual([
      { tool: 'run_command', reason: "local commands can't be saved" },
    ]);
    expect(canSaveTurnAsRunbook(turn([run('rm -rf build', 'local')]))).toBe(false);
    const { results: _results, ...withoutResults } = run('rm -rf build', 'local');
    expect(canSaveTurnAsRunbook(turn([{ ...withoutResults, hosts: ['local'] }]))).toBe(false);
  });

  it('produces reviewable YAML with warnings and skipped actions', () => {
    const draft = buildRunbookDraftFromTurn(
      turn([
        {
          tool: 'run_command',
          command: 'echo [REDACTED]',
          ok: true,
          summary: 'ok',
          outcomes: [],
          results: [okResult('web-01'), okResult('web-02')],
        },
        {
          tool: 'delete_file',
          ok: true,
          summary: 'deleted',
          outcomes: [],
          results: [],
        },
      ]),
    );
    const yaml = formatRunbookDraftYaml(draft);
    expect(yaml).toContain('version: 2');
    expect(yaml).toContain('# WARNING:');
    expect(yaml).toContain('echo [REDACTED]');
    const review = formatRunbookDraftReview(
      draft,
      {
        location: 'project',
        id: 'restart-nginx',
        path: '/tmp/project/.opsh/runbooks/restart-nginx.yaml',
        overwrite: true,
        otherPath: '/tmp/user/runbooks/restart-nginx.yaml',
      },
      yaml,
      'fix warning',
    );
    expect(review).toContain('This will overwrite the existing runbook file.');
    expect(review).toContain('project runbooks take precedence');
    expect(review).toContain('Review warnings:');
    expect(review).toContain('Skipped actions:');
    expect(review).toContain('Note: fix warning');
    expect(review).toContain('Press e to edit the YAML');
  });

  it('suggests a safe runbook id from the turn', () => {
    expect(
      suggestRunbookId({
        ...turn([]),
        prompt: 'Restart Nginx & Reload!!',
      }),
    ).toBe('restart-nginx-reload');
    expect(suggestRunbookId({ ...turn([]), prompt: '' })).toBe('saved-runbook');
  });

  it('validates and writes runbook YAML atomically, refusing silent overwrites', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-runbook-save-'));
    const previous = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = path.join(root, 'config');
    const cwd = path.join(root, 'project');
    try {
      const draft = buildRunbookDraftFromTurn(
        turn([
          {
            tool: 'run_command',
            command: 'uptime',
            label: 'Check uptime',
            ok: true,
            summary: 'ok',
            outcomes: [],
            results: [okResult('web-01'), okResult('web-02')],
          },
        ]),
      );
      const yaml = formatRunbookDraftYaml(draft);
      const saved = await saveRunbookYaml({
        location: 'user',
        id: 'check-uptime',
        yaml,
        cwd,
      });
      expect(saved.path).toBe(runbookFilePath('user', 'check-uptime', cwd));
      expect(saved.runbook.steps[0]).toMatchObject({
        name: 'Check uptime',
        command: 'uptime',
      });
      expect(await fs.readFile(saved.path, 'utf8')).toBe(yaml);
      await expect(
        saveRunbookYaml({ location: 'user', id: 'check-uptime', yaml, cwd }),
      ).rejects.toThrow(/already exists/);
      await expect(
        saveRunbookYaml({ location: 'user', id: 'check-uptime', yaml, cwd, overwrite: true }),
      ).resolves.toMatchObject({ path: saved.path });

      const projectPath = runbookFilePath('project', 'check-uptime', cwd);
      await expect(
        saveRunbookYaml({ location: 'project', id: 'check-uptime', yaml, cwd }),
      ).resolves.toMatchObject({ path: projectPath });

      await expect(
        saveRunbookYaml({ location: 'user', id: 'bad-yaml', yaml: 'steps: [', cwd }),
      ).rejects.toThrow(/invalid runbook YAML/);
      await expect(
        saveRunbookYaml({
          location: 'user',
          id: 'bad-schema',
          yaml: 'version: 2\nsteps: []\n',
          cwd,
        }),
      ).rejects.toThrow(/invalid runbook/);
      await expect(
        saveRunbookYaml({ location: 'user', id: 'bad id', yaml, cwd }),
      ).rejects.toThrow(/invalid/);
    } finally {
      if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previous;
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
