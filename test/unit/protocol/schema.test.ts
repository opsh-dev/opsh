import { describe, expect, it } from 'vitest';
import { CLIENT_HEADERS, parseClientIdentity, parseParams } from '../../../src/protocol/schema.js';

describe('protocol schema', () => {
  it('parses a client identity from headers', () => {
    const identity = parseClientIdentity({
      [CLIENT_HEADERS.id]: 'cl_123',
      [CLIENT_HEADERS.kind]: 'tui',
      [CLIENT_HEADERS.pid]: '42',
      [CLIENT_HEADERS.version]: '1.0.0',
    });
    expect(identity).toEqual({ id: 'cl_123', kind: 'tui', pid: 42, version: '1.0.0' });
    expect(() =>
      parseClientIdentity({
        [CLIENT_HEADERS.id]: 'bad id',
        [CLIENT_HEADERS.kind]: 'tui',
        [CLIENT_HEADERS.pid]: '42',
        [CLIENT_HEADERS.version]: '1.0.0',
      }),
    ).toThrow(/invalid client identity/);
  });

  it('requires absolute directories and strict parameters', () => {
    expect(parseParams('hosts.watch', { cwd: '/srv' })).toEqual({ cwd: '/srv' });
    expect(() => parseParams('hosts.watch', { cwd: 'relative/dir' })).toThrow(/absolute/);
    expect(() => parseParams('run.cancel', { runId: 'r', force: true })).toThrow(/run.cancel/);
  });

  it('validates run requests', () => {
    const base = {
      kind: 'direct',
      command: 'uptime',
      cwd: '/srv',
      targetExpression: 'web',
      targetHosts: ['web1'],
      mode: 'build',
      approvals: { kind: 'interactive' },
    };
    expect(parseParams('run.start', base)).toMatchObject({ kind: 'direct', command: 'uptime' });
    expect(() => parseParams('run.start', { ...base, mode: 'yolo' })).toThrow();
    expect(() => parseParams('run.start', { ...base, approvals: { kind: 'auto' } })).toThrow();
  });

  it('accepts runbook secret sources and separates secret values', () => {
    const runbook = {
      kind: 'runbook',
      runbook: {
        id: 'deploy',
        name: 'Deploy',
        path: '/tmp/deploy.yaml',
        source: 'user',
        variables: {
          db_password: { secret: true, source: 'env', env: 'OPSH_DB_PASSWORD' },
        },
        steps: [{ name: 'run', command: 'true' }],
      },
      variables: {},
      secretVariables: { db_password: 's3cr3t' },
      cwd: '/srv',
      targetExpression: 'web',
      targetHosts: ['web1'],
      mode: 'build',
      approvals: { kind: 'interactive' },
    };
    expect(parseParams('run.start', runbook)).toMatchObject({
      secretVariables: { db_password: 's3cr3t' },
    });
    expect(() =>
      parseParams('run.start', { ...runbook, secretVariables: { db_password: 'line\nbreak' } }),
    ).toThrow(/newline or NUL/);
  });

  it('validates public discovery parameters', () => {
    expect(parseParams('hosts.list', { cwd: '/srv' })).toEqual({ cwd: '/srv' });
    expect(() => parseParams('hosts.list', { cwd: 'relative' })).toThrow(/absolute/);
    expect(parseParams('target.resolve', { cwd: '/srv', expression: 'tag:web' })).toEqual({
      cwd: '/srv',
      expression: 'tag:web',
    });
    expect(() => parseParams('target.resolve', { cwd: '/srv', expression: '' })).toThrow();
    expect(parseParams('sessions.get', { sessionId: 'ses_abcdefgh' })).toEqual({
      sessionId: 'ses_abcdefgh',
    });
    expect(parseParams('sessions.list', {})).toEqual({});
    expect(parseParams('mcp.status', { cwd: '/srv', reconnect: true })).toEqual({
      cwd: '/srv',
      reconnect: true,
    });
    expect(() => parseParams('mcp.status', { cwd: 'relative' })).toThrow(/absolute/);
  });

  it('accepts only well-formed interaction replies', () => {
    expect(
      parseParams('interaction.reply', {
        interactionId: 'i',
        reply: { kind: 'approval', decision: { approved: true } },
      }),
    ).toBeTruthy();
    expect(() => parseParams('interaction.reply', { interactionId: 'i', reply: { kind: 'approve-all' } })).toThrow();
  });
});
