import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Reporter } from '../../../src/ui/reports.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { DEFAULT_CONFIG } from '../../../src/config/defaults.js';
import type { UIState } from '../../../src/ui/state.js';

async function setupReporter(workspaceRoot: string) {
  const openReport = vi.fn();
  const notice = vi.fn();
  const reporter = new Reporter({
    getState: () => ({ workspaceRoot } as UIState),
    update: vi.fn(),
    notice,
    error: vi.fn(),
    hostCount: () => 0,
    openReport,
    contextMessages: () => [],
    contextView: () => ({ messages: [], estimatedTokens: 0, turns: [] }) as never,
    activeModel: () => undefined,
    config: () => DEFAULT_CONFIG,
    redactor: () => new Redactor(),
    customCommands: () => [],
  });
  return { reporter, openReport, notice };
}

describe('context reports', () => {
  it('lists loaded AGENTS.md and skills in /context', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-reports-'));
    await fs.writeFile(path.join(root, 'AGENTS.md'), 'Check the maintenance window first.\n');
    const skillDir = path.join(root, '.opsh', 'skills', 'nginx');
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(
      path.join(skillDir, 'SKILL.md'),
      '---\ndescription: Nginx checks.\n---\n\nRun nginx -t.\n',
    );
    const { reporter, openReport } = await setupReporter(root);

    await reporter.showContext();

    const body = openReport.mock.calls[0]?.[1] as string;
    expect(body).toContain('Context sources loaded for the next task');
    expect(body).toContain('AGENTS.md (project)');
    expect(body).toContain('skill nginx (project)');
  });

  it('reports a fresh /reload count', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-reports-'));
    await fs.writeFile(path.join(root, 'AGENTS.md'), 'Course of action.\n');
    const { reporter, notice } = await setupReporter(root);

    await reporter.reloadContext();

    expect(notice).toHaveBeenCalledWith(
      expect.stringMatching(
        /Context reloaded: \d+ AGENTS\.md file\w*, \d+ skill\w*, \d+ custom command\w*, \d+ MCP server\w*, \d+ package\w*\./,
      ),
      'success',
    );
  });

  it('lists packages and resource provenance in /context', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-reports-'));
    const openReport = vi.fn();
    const reporter = new Reporter({
      getState: () => ({ workspaceRoot: root } as UIState),
      update: vi.fn(),
      notice: vi.fn(),
      error: vi.fn(),
      hostCount: () => 0,
      openReport,
      contextMessages: () => [],
      contextView: () => ({ messages: [], estimatedTokens: 0, turns: [] }) as never,
      activeModel: () => undefined,
      config: () => DEFAULT_CONFIG,
      redactor: () => new Redactor(),
      customCommands: () => [
        {
          name: 'nginx-package',
          description: 'Package command',
          scope: 'user',
          packageName: 'ops-pack',
          path: '/tmp/ops-pack/commands/nginx-package.md',
          body: 'Check $1.',
          chars: 8,
          bytes: 8,
          truncated: false,
        },
      ],
      packages: () => ({
        packages: [
          {
            name: 'ops-pack',
            version: '2.0.0',
            source: './pkg',
            scope: 'user',
            resources: { skills: 1, commands: 1, runbooks: 1, themes: 1 },
          },
        ],
        issues: ['package warning sample'],
      }),
    });
    await reporter.showContext();
    const body = openReport.mock.calls[0]?.[1] as string;
    expect(body).toContain('package ops-pack@2.0.0 (user)  ./pkg  · 1 skill, 1 command, 1 runbook, 1 theme');
    expect(body).toContain('package warning: package warning sample');
    expect(body).toContain('/nginx-package (user, package ops-pack)');
  });

  it('shows loaded packages in /status', async () => {
    const openReport = vi.fn();
    const reporter = new Reporter({
      getState: () =>
        ({
          hosts: [],
          approvalMode: 'build',
          approvalLocked: false,
          effort: 'default',
          contextWindow: 0,
          contextTokens: 0,
          targetExpression: 'all',
          targetHosts: [],
          workspaceRoot: '/tmp',
          usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
        }) as unknown as UIState,
      update: vi.fn(),
      notice: vi.fn(),
      error: vi.fn(),
      hostCount: () => 0,
      openReport,
      contextMessages: () => [],
      contextView: () => ({ messages: [], estimatedTokens: 0, turns: [] }) as never,
      activeModel: () => undefined,
      config: () => DEFAULT_CONFIG,
      redactor: () => new Redactor(),
      customCommands: () => [],
      packages: () => ({
        packages: [
          {
            name: 'ops-pack',
            version: '2.0.0',
            source: './pkg',
            scope: 'user',
            resources: { skills: 1, commands: 1, runbooks: 1, themes: 1 },
          },
        ],
        issues: [],
      }),
    });
    reporter.showStatus();
    const body = openReport.mock.calls[0]?.[1] as string;
    expect(body).toContain('1 loaded: ops-pack@2.0.0');
  });

  it('lists configured MCP servers in /context', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-reports-'));
    const openReport = vi.fn();
    const reporter = new Reporter({
      getState: () => ({ workspaceRoot: root } as UIState),
      update: vi.fn(),
      notice: vi.fn(),
      error: vi.fn(),
      hostCount: () => 0,
      openReport,
      contextMessages: () => [],
      contextView: () => ({ messages: [], estimatedTokens: 0, turns: [] }) as never,
      activeModel: () => undefined,
      config: () => DEFAULT_CONFIG,
      redactor: () => new Redactor(),
      customCommands: () => [],
      mcp: () => ({
        servers: [
          {
            name: 'docs',
            source: 'user',
            transport: 'stdio',
            enabled: true,
            state: 'connected',
            toolCount: 2,
            tools: [],
            description: 'Docs tools',
          },
        ],
        issues: ['broken (user): missing environment variable(s): TOKEN'],
      }),
    });
    await reporter.showContext();
    const body = openReport.mock.calls[0]?.[1] as string;
    expect(body).toContain('MCP docs (user, stdio) connected · 2 tools · Docs tools');
    expect(body).toContain('MCP warning: broken (user): missing environment variable(s): TOKEN');
  });
});
