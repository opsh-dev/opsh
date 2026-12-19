import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  deleteRunbook,
  formatRunbookPreview,
  loadRunbooks,
  parseRunbook,
  parseVariableAssignment,
  parseVariableAssignments,
  renderCommand,
  resolveInvocationTarget,
  resolveStepHosts,
  resolveVariables,
  shellQuote,
  validateRunbook,
  validateRunbooks,
} from '../../../src/agent/runbooks.js';
import { hosts } from '../../support/fixtures.js';

function document(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Restart nginx',
    variables: {
      service: { default: 'nginx' },
    },
    steps: [{ name: 'restart', command: 'systemctl restart {{service}}' }],
    ...patch,
  };
}

interface RunbookDirs {
  project: string;
  userDir: string;
  projectDir: string;
  cleanup: () => Promise<void>;
}

async function withRunbookDirs(
  userFiles: Record<string, string>,
  projectFiles: Record<string, string> = {},
): Promise<RunbookDirs> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-runbooks-'));
  const previousConfig = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = path.join(root, 'config');
  const userDir = path.join(root, 'config', 'opsh', 'runbooks');
  const projectDir = path.join(root, 'project', '.opsh', 'runbooks');
  await fs.mkdir(userDir, { recursive: true });
  await fs.mkdir(projectDir, { recursive: true });
  for (const [name, content] of Object.entries(userFiles)) {
    await fs.writeFile(path.join(userDir, name), content);
  }
  for (const [name, content] of Object.entries(projectFiles)) {
    await fs.writeFile(path.join(projectDir, name), content);
  }
  return {
    project: path.join(root, 'project'),
    userDir,
    projectDir,
    cleanup: async () => {
      if (previousConfig === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previousConfig;
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}

describe('runbook documents', () => {
  it('parses a runbook and fills defaults', () => {
    const runbook = parseRunbook(document(), {
      id: 'restart-nginx',
      path: '/tmp/restart-nginx.yaml',
      source: 'user',
    });
    expect(runbook).toMatchObject({
      id: 'restart-nginx',
      name: 'Restart nginx',
      source: 'user',
      variables: { service: { default: 'nginx' } },
    });
    expect(runbook.steps).toHaveLength(1);
  });

  it('rejects a stale top-level target with a migration hint', () => {
    expect(() =>
      parseRunbook(document({ target: 'tag:web' }), {
        id: 'stale',
        path: '/tmp/stale.yaml',
        source: 'user',
      }),
    ).toThrow(/not supported in runbooks/);
  });

  it('accepts scalar variable shorthand and normalizes values', () => {
    const runbook = parseRunbook(
      {
        variables: {
          service: 'nginx',
          port: 8080,
          debug: false,
          version: null,
          environment: {
            default: 'prod',
            description: 'Deployment environment',
            required: false,
          },
        },
        steps: [{ name: 'restart', command: 'systemctl restart {{service}}' }],
      },
      { id: 'shorthand', path: '/tmp/shorthand.yaml', source: 'user' },
    );
    expect(runbook.variables).toEqual({
      service: { default: 'nginx' },
      port: { default: '8080' },
      debug: { default: 'false' },
      version: {},
      environment: {
        default: 'prod',
        description: 'Deployment environment',
        required: false,
      },
    });
    expect(() => resolveVariables(runbook)).toThrow(/requires variable "version"/);
  });

  it('migrates version 1 continueOnError to on_failure and fills defaults', () => {
    const meta = { id: 'v', path: '/tmp/v.yaml', source: 'user' as const };
    const runbook = parseRunbook(
      document({
        version: 1,
        steps: [
          { name: 'keep going', command: 'uptime', continueOnError: true },
          { name: 'stop', command: 'df -h', continueOnError: false },
          { name: 'default', command: 'free -m' },
        ],
      }),
      meta,
    );
    expect(runbook.steps).toEqual([
      { name: 'keep going', command: 'uptime', when: 'always', on_failure: 'continue' },
      { name: 'stop', command: 'df -h', when: 'always', on_failure: 'stop' },
      { name: 'default', command: 'free -m', when: 'always', on_failure: 'stop' },
    ]);
    expect(() =>
      parseRunbook(
        document({
          version: 1,
          steps: [{ name: 'bad', command: 'uptime', continueOnError: 'yes' }],
        }),
        meta,
      ),
    ).toThrow(/invalid runbook/);
  });

  it('accepts version 2 conditions and rejects the legacy field in version 2', () => {
    const meta = { id: 'v', path: '/tmp/v.yaml', source: 'user' as const };
    const runbook = parseRunbook(
      document({
        version: 2,
        steps: [
          { name: 'check', command: 'uptime', when: 'failure', on_failure: 'continue' },
        ],
      }),
      meta,
    );
    expect(runbook.steps[0]).toMatchObject({ when: 'failure', on_failure: 'continue' });
    expect(() =>
      parseRunbook(
        document({
          version: 2,
          steps: [{ name: 'legacy', command: 'uptime', continueOnError: true }],
        }),
        meta,
      ),
    ).toThrow(/invalid runbook/);
  });

  it('refuses a newer runbook format', () => {
    const meta = { id: 'v', path: '/tmp/v.yaml', source: 'user' as const };
    expect(() => parseRunbook(document({ version: 3 }), meta)).toThrow(
      /\/tmp\/v\.yaml is runbook version 3, but this opsh reads up to version 2/,
    );
  });

  it('rejects unknown keys and invalid steps', () => {
    expect(() =>
      parseRunbook(document({ unexpected: true }), {
        id: 'bad',
        path: '/tmp/bad.yaml',
        source: 'user',
      }),
    ).toThrow(/invalid runbook/);
    expect(() =>
      parseRunbook(document({ steps: [] }), {
        id: 'bad',
        path: '/tmp/bad.yaml',
        source: 'user',
      }),
    ).toThrow(/steps/);
  });

  it('accepts and validates secret variable sources', () => {
    const meta = { id: 'secret', path: '/tmp/secret.yaml', source: 'user' as const };
    const parsed = parseRunbook(
      document({
        variables: {
          service: 'nginx',
          db_password: { secret: true, source: 'env', env: 'OPSH_DB_PASSWORD' },
          api_token: { secret: true, source: 'prompt', description: 'API token' },
          vault_secret: {
            secret: true,
            source: 'command',
            command: ['op', 'read', 'op://prod/db/password'],
          },
        },
      }),
      meta,
    );
    expect(parsed.variables).toMatchObject({
      service: { default: 'nginx' },
      db_password: { secret: true, source: 'env', env: 'OPSH_DB_PASSWORD' },
      api_token: { secret: true, source: 'prompt', description: 'API token' },
      vault_secret: {
        secret: true,
        source: 'command',
        command: ['op', 'read', 'op://prod/db/password'],
      },
    });
    const invalid = [
      { secret: true },
      { secret: true, source: 'env' },
      { secret: true, source: 'env', env: 'not-valid' },
      { secret: true, source: 'env', env: 'OK', default: 'plain' },
      { secret: true, source: 'env', env: 'OK', required: false },
      { secret: true, source: 'prompt', command: ['op', 'read', 'x'] },
      { secret: true, source: 'command' },
      { source: 'env', env: 'OPSH_DB_PASSWORD' },
    ];
    for (const variable of invalid) {
      expect(() => parseRunbook(document({ variables: { bad: variable } }), meta)).toThrow(
        /invalid runbook|secret/,
      );
    }
  });

  it('rejects unsafe variable defaults', () => {
    expect(() =>
      parseRunbook(
        document({ variables: { service: { default: 'nginx\nrm -rf /' } } }),
        { id: 'bad', path: '/tmp/bad.yaml', source: 'user' },
      ),
    ).toThrow(/newline or NUL/);
  });
});

describe('runbook variables', () => {
  it('quotes literal values', () => {
    expect(shellQuote('nginx')).toBe("'nginx'");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
    expect(shellQuote('')).toBe("''");
    expect(() => shellQuote('two\nlines')).toThrow(/newlines or NUL/);
  });

  it('renders only declared placeholders', () => {
    const rendered = renderCommand('restart {{ service }} and {{ .Values.other }}', {
      service: 'nginx',
    });
    expect(rendered).toBe("restart 'nginx' and {{ .Values.other }}");
  });

  it('resolves defaults and required values', () => {
    const runbook = {
      id: 'deploy',
      variables: {
        service: { default: 'nginx' },
        env: { required: false },
      },
    };
    expect(resolveVariables(runbook)).toEqual({ service: 'nginx', env: '' });
    expect(resolveVariables(runbook, { env: 'prod' })).toEqual({
      service: 'nginx',
      env: 'prod',
    });
    expect(() =>
      resolveVariables({ id: 'deploy', variables: { env: { default: undefined } } }),
    ).toThrow(/requires variable "env"/);
    expect(() => resolveVariables(runbook, { nope: 'x' })).toThrow(/no variable "nope"/);
  });

  it('skips secret variables in non-secret resolution and rejects --set for them', () => {
    const runbook = {
      id: 'deploy',
      variables: {
        service: { default: 'nginx' },
        db_password: { secret: true, source: 'env' as const, env: 'OPSH_DB_PASSWORD' },
      },
    };
    expect(resolveVariables(runbook)).toEqual({ service: 'nginx' });
    expect(() => resolveVariables(runbook, { db_password: 'plaintext' })).toThrow(/is secret/);
  });

  it('parses quoted assignments for the TUI and one value for --set', () => {
    expect(
      parseVariableAssignments(`service=nginx env="prod west" note='a b'`),
    ).toEqual({ service: 'nginx', env: 'prod west', note: 'a b' });
    expect(parseVariableAssignment('service=nginx web')).toEqual({
      name: 'service',
      value: 'nginx web',
    });
    expect(() => parseVariableAssignments('service')).toThrow(/name=value/);
    expect(() => parseVariableAssignments('service=a service=b')).toThrow(/more than once/);
  });
});

describe('runbook target containment', () => {
  it('resolves the current target expression', () => {
    const resolved = resolveInvocationTarget(hosts, {
      expression: 'tag:web AND NOT tag:staging',
    });
    expect(resolved.hosts.map((host) => host.name)).toEqual(['web-01', 'web-02']);
  });

  it('accepts a manual target set', () => {
    const resolved = resolveInvocationTarget(hosts, {
      expression: 'manual',
      hosts: ['web-01'],
    });
    expect(resolved).toMatchObject({ expression: 'manual' });
    expect(resolved.hosts.map((host) => host.name)).toEqual(['web-01']);
  });

  it('rejects an empty target', () => {
    expect(() => resolveInvocationTarget(hosts, { expression: 'manual', hosts: [] })).toThrow(
      /target set is empty/,
    );
  });

  it('narrows a step but never expands it', () => {
    expect(resolveStepHosts({ name: 'db', hosts: 'db-01' }, hosts, ['web-01', 'db-01'])).toEqual([
      'db-01',
    ]);
    expect(() =>
      resolveStepHosts({ name: 'all', hosts: 'all' }, hosts, ['web-01']),
    ).toThrow(/outside the current target/);
  });
});

describe('runbook loading', () => {
  it('loads user files and lets a project file override the same id', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-runbooks-'));
    const previousConfig = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = path.join(root, 'config');
    try {
      const userDir = path.join(root, 'config', 'opsh', 'runbooks');
      const projectDir = path.join(root, 'project', '.opsh', 'runbooks');
      await fs.mkdir(userDir, { recursive: true });
      await fs.mkdir(projectDir, { recursive: true });
      await fs.writeFile(
        path.join(userDir, 'deploy.yaml'),
        'name: User deploy\nsteps:\n  - name: check\n    command: uptime\n',
      );
      await fs.writeFile(
        path.join(projectDir, 'deploy.yaml'),
        'name: Project deploy\nsteps:\n  - name: check\n    command: uptime\n',
      );
      const { runbooks, warnings, issues } = await loadRunbooks(path.join(root, 'project'));
      expect(warnings).toEqual([]);
      expect(issues).toEqual([]);
      expect(runbooks).toHaveLength(1);
      expect(runbooks[0]).toMatchObject({
        id: 'deploy',
        name: 'Project deploy',
        source: 'project',
      });
    } finally {
      if (previousConfig === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previousConfig;
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('formats a readable preview with risks and host sets', () => {
    const preview = formatRunbookPreview(
      { id: 'restart', name: 'Restart nginx', description: 'Reload safely' },
      'tag:web',
      ['web-01', 'web-02'],
      [
        {
          name: 'validate',
          command: "nginx -t",
          hosts: ['web-01', 'web-02'],
          risk: 'read-only',
          sudo: false,
          when: 'always',
          on_failure: 'stop',
        },
        {
          name: 'rollback',
          command: 'systemctl restart nginx',
          hosts: ['web-01'],
          risk: 'modifying',
          sudo: true,
          when: 'failure',
          on_failure: 'continue',
        },
      ],
    );
    expect(preview).toContain('Runbook: Restart nginx (restart)');
    expect(preview).toContain('Target: tag:web -> web-01, web-02');
    expect(preview).toContain('1. validate  read-only  [web-01, web-02]');
    expect(preview).toContain(
      '2. rollback  modifying  sudo  when: failure  on_failure: continue  [web-01]',
    );
  });

  it('shows secret variable sources in the preview without values', () => {
    const preview = formatRunbookPreview(
      {
        id: 'deploy',
        name: 'Deploy',
        variables: {
          db_password: {
            secret: true,
            source: 'env',
            env: 'OPSH_DB_PASSWORD',
            description: 'Database password',
          },
          vault_secret: {
            secret: true,
            source: 'command',
            command: ['op', 'read', 'op://prod/db/password'],
          },
          api_token: { secret: true, source: 'prompt' },
        },
      },
      'tag:web',
      ['web-01'],
      [
        {
          name: 'deploy',
          command: 'app --password {{db_password}}',
          hosts: ['web-01'],
          risk: 'modifying',
          sudo: false,
          when: 'always',
          on_failure: 'stop',
        },
      ],
    );
    expect(preview).toContain('Secret variables:');
    expect(preview).toContain('db_password: env OPSH_DB_PASSWORD — Database password');
    expect(preview).toContain('vault_secret: command: op read op://prod/db/password');
    expect(preview).toContain('api_token: hidden prompt');
    expect(preview).toContain('app --password {{db_password}}');
  });
});

describe('runbook deletion', () => {
  it('deletes the effective file, project before user', async () => {
    const fixture = await withRunbookDirs(
      { 'deploy.yaml': 'steps:\n  - name: user\n    command: uptime\n' },
      { 'deploy.yaml': 'steps:\n  - name: project\n    command: uptime\n' },
    );
    try {
      const first = await deleteRunbook('deploy', fixture.project);
      expect(first).toMatchObject({
        source: 'project',
        path: path.join(fixture.projectDir, 'deploy.yaml'),
      });
      expect((await loadRunbooks(fixture.project)).runbooks[0]).toMatchObject({ source: 'user' });
      const second = await deleteRunbook('deploy', fixture.project);
      expect(second).toMatchObject({
        source: 'user',
        path: path.join(fixture.userDir, 'deploy.yaml'),
      });
      expect((await loadRunbooks(fixture.project)).runbooks).toEqual([]);
    } finally {
      await fixture.cleanup();
    }
  });
});

describe('runbook validation', () => {
  it('reports invalid files as issues while keeping valid runbooks', async () => {
    const fixture = await withRunbookDirs({
      'good.yaml': 'steps:\n  - name: check\n    command: uptime\n',
      'bad.yaml': 'steps: []\n',
    });
    try {
      const loaded = await loadRunbooks(fixture.project);
      expect(loaded.runbooks.map((runbook) => runbook.id)).toEqual(['good']);
      expect(loaded.warnings).toHaveLength(1);
      expect(loaded.issues).toHaveLength(1);
      expect(loaded.issues[0]).toMatchObject({
        id: 'bad',
        path: path.join(fixture.userDir, 'bad.yaml'),
      });
      expect(loaded.issues[0]!.message).toMatch(/steps/);
    } finally {
      await fixture.cleanup();
    }
  });

  it('validates every runbook and reports ok only when all files parse', async () => {
    const fixture = await withRunbookDirs({
      'good.yaml': 'steps:\n  - name: check\n    command: uptime\n',
      'bad.yaml': 'steps: []\n',
    });
    try {
      const validation = await validateRunbooks(fixture.project);
      expect(validation.ok).toBe(false);
      expect(validation.runbooks.map((runbook) => runbook.id)).toEqual(['good']);
      expect(validation.issues).toHaveLength(1);
      expect(validation.issues[0]).toMatchObject({ id: 'bad' });
    } finally {
      await fixture.cleanup();
    }
  });

  it('validates the effective file for one id and prefers the project copy', async () => {
    const fixture = await withRunbookDirs(
      { 'deploy.yaml': 'steps:\n  - name: user\n    command: uptime\n' },
      { 'deploy.yaml': 'steps: []\n' },
    );
    try {
      const validation = await validateRunbook('deploy', fixture.project);
      expect(validation.ok).toBe(false);
      expect(validation.issues[0]).toMatchObject({
        id: 'deploy',
        path: path.join(fixture.projectDir, 'deploy.yaml'),
      });
      expect(validation.issues[0]!.message).toMatch(/steps/);
    } finally {
      await fixture.cleanup();
    }
  });

  it('validates a valid runbook by id', async () => {
    const fixture = await withRunbookDirs({
      'deploy.yaml': 'name: Deploy\nsteps:\n  - name: check\n    command: uptime\n',
    });
    try {
      const validation = await validateRunbook('deploy', fixture.project);
      expect(validation).toMatchObject({ ok: true, issues: [] });
      expect(validation.runbooks[0]).toMatchObject({ id: 'deploy', name: 'Deploy', source: 'user' });
    } finally {
      await fixture.cleanup();
    }
  });

  it('reports a missing id as an issue instead of throwing', async () => {
    const fixture = await withRunbookDirs({});
    try {
      const validation = await validateRunbook('missing', fixture.project);
      expect(validation.ok).toBe(false);
      expect(validation.issues).toHaveLength(1);
      expect(validation.issues[0]).toMatchObject({ id: 'missing' });
      expect(validation.issues[0]!.message).toMatch(/was not found/);
      expect(validation.issues[0]!.path).toBeUndefined();
    } finally {
      await fixture.cleanup();
    }
  });
});
