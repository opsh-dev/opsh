import { describe, expect, it } from 'vitest';
import {
  CLIENT_CLOSE_PATH,
  GLOBAL_EVENT_PATH,
  METHOD_ROUTES,
  METHODS,
  matchRoute,
  parseRunEventPath,
  requestFor,
  runEventPath,
} from '../../../src/protocol/routes.js';
import type { Method, Params } from '../../../src/protocol/types.js';

const samples: { [M in Method]: Params<M> } = {
  'daemon.info': {},
  'daemon.stop': { force: true },
  'run.start': {
    kind: 'direct',
    command: 'uptime',
    cwd: '/srv',
    targetExpression: 'web',
    targetHosts: ['web1'],
    mode: 'build',
    approvals: { kind: 'interactive' },
  },
  'run.cancel': { runId: 'run_1' },
  'run.list': { sessionId: 'ses_1', active: true },
  'run.attach': { runId: 'run_1', fromSeq: 3 },
  'run.detach': { runId: 'run_1' },
  'interaction.reply': {
    interactionId: 'int_1',
    reply: { kind: 'approval', decision: { approved: true } },
  },
  'hosts.list': { cwd: '/srv' },
  'target.resolve': { cwd: '/srv', expression: 'all' },
  'sessions.list': {},
  'sessions.get': { sessionId: 'ses_abcdefgh' },
  'hosts.watch': { cwd: '/srv' },
  'hosts.unwatch': { cwd: '/srv' },
  'hosts.connect': { cwd: '/srv', host: 'web1' },
  'hosts.disconnect': { cwd: '/srv', host: 'web1' },
  'hosts.reconnect': { cwd: '/srv', host: 'web1' },
  'context.refresh': { cwd: '/srv' },
  'mcp.status': { cwd: '/srv', reconnect: true },
};

describe('daemon route table', () => {
  it('defines one route for every method', () => {
    expect(Object.keys(METHOD_ROUTES).sort()).toEqual([...METHODS].sort());
    expect(new Set(METHODS).size).toBe(METHODS.length);
  });

  it('round-trips every method through requestFor and matchRoute', () => {
    for (const method of METHODS) {
      const request = requestFor(method, samples[method]);
      const matched = matchRoute(
        request.http,
        new URL(request.path, 'http://127.0.0.1'),
        request.body ?? {},
      );
      expect(matched, method).toEqual({ method, params: samples[method] });
    }
  });

  it('encodes path parameters and reuses them on the server', () => {
    const request = requestFor('run.cancel', { runId: 'a/b' });
    expect(request.path).toBe('/api/run/a%2Fb/cancel');
    expect(
      matchRoute(request.http, new URL(request.path, 'http://127.0.0.1'), {}),
    ).toEqual({ method: 'run.cancel', params: { runId: 'a/b' } });
  });

  it('parses run list query flags and ignores unrelated bodies', () => {
    const url = new URL('/api/runs?sessionId=ses_1&active=1', 'http://127.0.0.1');
    expect(matchRoute('GET', url, { ignored: true })).toEqual({
      method: 'run.list',
      params: { sessionId: 'ses_1', active: true },
    });
    expect(matchRoute('POST', url, {})).toBeUndefined();
  });

  it('shares stream and close paths with the server', () => {
    expect(CLIENT_CLOSE_PATH).toBe('/api/client/close');
    expect(GLOBAL_EVENT_PATH).toBe('/api/event');
    expect(runEventPath('run_1', 4)).toBe('/api/run/run_1/event?fromSeq=4');
    expect(runEventPath('run_1')).toBe('/api/run/run_1/event');
    expect(parseRunEventPath('/api/run/run_1/event')).toEqual({ runId: 'run_1' });
    expect(parseRunEventPath('/api/run/run_1/other')).toBeUndefined();
  });
});
