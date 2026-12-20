import type { Method, Params } from './types.js';

export const CLIENT_CLOSE_PATH = '/api/client/close';
export const GLOBAL_EVENT_PATH = '/api/event';

export interface MethodRoute {
  http: 'GET' | 'POST';
  /** Path template with `:param` segments. */
  path: string;
  /** Parameter names read from the query string. */
  query?: readonly string[];
  /** Query parameters converted to the boolean `true` (or omitted). */
  booleanQuery?: readonly string[];
  /**
   * Body fields accepted for this route. Omitted accepts the whole JSON body;
   * an empty list ignores request bodies, as for path-only actions.
   */
  body?: readonly string[];
}

export const METHOD_ROUTES: Readonly<Record<Method, MethodRoute>> = {
  'daemon.info': { http: 'GET', path: '/api/info' },
  'daemon.stop': { http: 'POST', path: '/api/daemon/stop' },
  'run.start': { http: 'POST', path: '/api/run' },
  'run.cancel': { http: 'POST', path: '/api/run/:runId/cancel', body: [] },
  'run.list': { http: 'GET', path: '/api/runs', query: ['sessionId', 'active'], booleanQuery: ['active'] },
  'run.attach': { http: 'POST', path: '/api/run/:runId/attach', body: ['fromSeq'] },
  'run.detach': { http: 'POST', path: '/api/run/:runId/detach', body: [] },
  'interaction.reply': {
    http: 'POST',
    path: '/api/interaction/:interactionId/reply',
    body: ['reply'],
  },
  'hosts.list': { http: 'GET', path: '/api/hosts', query: ['cwd'] },
  'target.resolve': {
    http: 'POST',
    path: '/api/target/resolve',
    body: ['cwd', 'expression'],
  },
  'sessions.list': { http: 'GET', path: '/api/sessions' },
  'sessions.get': { http: 'GET', path: '/api/sessions/:sessionId' },
  'hosts.watch': { http: 'POST', path: '/api/hosts/watch' },
  'hosts.unwatch': { http: 'POST', path: '/api/hosts/unwatch' },
  'hosts.connect': { http: 'POST', path: '/api/hosts/connect' },
  'hosts.disconnect': { http: 'POST', path: '/api/hosts/disconnect' },
  'hosts.reconnect': { http: 'POST', path: '/api/hosts/reconnect' },
  'context.refresh': { http: 'POST', path: '/api/context/refresh' },
  'mcp.status': { http: 'POST', path: '/api/mcp/status', body: ['cwd', 'reconnect'] },
};

export const METHODS = Object.keys(METHOD_ROUTES) as Method[];

function pathParamNames(template: string): string[] {
  return [...template.matchAll(/:([A-Za-z0-9_]+)/g)].map((match) => match[1]!);
}

export interface HttpRequestSpec {
  http: 'GET' | 'POST';
  path: string;
  body?: Record<string, unknown>;
}

/** Build the HTTP request for one method and its parameters. */
export function requestFor<M extends Method>(method: M, params: Params<M>): HttpRequestSpec {
  const route = METHOD_ROUTES[method];
  const record = params as Record<string, unknown>;
  const pathKeys = pathParamNames(route.path);
  const path = route.path.replace(/:([A-Za-z0-9_]+)/g, (_match, key: string) => {
    if (!(key in record) || record[key] === undefined) {
      throw new Error(`opsh: missing route parameter ${key} for ${method}`);
    }
    return encodeURIComponent(String(record[key]));
  });

  const query = new URLSearchParams();
  const queryKeys = new Set(route.query ?? []);
  for (const key of queryKeys) {
    const value = record[key];
    if (value === undefined || value === null) continue;
    if (typeof value === 'boolean') {
      if (value) query.set(key, 'true');
      continue;
    }
    query.set(key, String(value));
  }
  const queryString = query.size > 0 ? `?${query.toString()}` : '';

  let body: Record<string, unknown> | undefined;
  if (route.http === 'POST') {
    const pathSet = new Set(pathKeys);
    const entries = Object.entries(record).filter(([key, value]) => {
      if (value === undefined || pathSet.has(key) || queryKeys.has(key)) return false;
      return route.body === undefined || route.body.includes(key);
    });
    if (entries.length > 0) body = Object.fromEntries(entries);
  }

  return {
    http: route.http,
    path: `${path}${queryString}`,
    ...(body ? { body } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface MatchedRoute {
  method: Method;
  params: Record<string, unknown>;
}

/** Match an incoming HTTP request to one method and extract its parameters. */
export function matchRoute(
  httpMethod: string,
  url: URL,
  body: unknown,
): MatchedRoute | undefined {
  const segments = url.pathname.split('/').filter(Boolean);
  const object = isRecord(body) ? body : {};
  for (const method of METHODS) {
    const route = METHOD_ROUTES[method];
    if (route.http !== httpMethod) continue;
    const template = route.path.split('/').filter(Boolean);
    if (template.length !== segments.length) continue;
    const pathParams: Record<string, string> = {};
    let matched = true;
    for (let index = 0; index < template.length; index++) {
      const part = template[index]!;
      if (part.startsWith(':')) {
        pathParams[part.slice(1)] = decodeURIComponent(segments[index]!);
      } else if (part !== segments[index]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;

    const params: Record<string, unknown> = {};
    if (route.http === 'POST') {
      if (route.body === undefined) {
        Object.assign(params, object);
      } else {
        for (const key of route.body) {
          if (key in object) params[key] = object[key];
        }
      }
    }
    for (const key of route.query ?? []) {
      const raw = url.searchParams.get(key);
      if (raw === null) continue;
      if (route.booleanQuery?.includes(key)) {
        if (raw === 'true' || raw === '1') params[key] = true;
        continue;
      }
      if (raw) params[key] = raw;
    }
    Object.assign(params, pathParams);
    return { method, params };
  }
  return undefined;
}

/** Path of the global SSE feed. */
export function globalEventPath(): string {
  return GLOBAL_EVENT_PATH;
}

/** Path of one run's SSE feed, optionally resuming from a sequence number. */
export function runEventPath(runId: string, fromSeq?: number): string {
  const query = fromSeq !== undefined && fromSeq > 0 ? `?fromSeq=${fromSeq}` : '';
  return `/api/run/${encodeURIComponent(runId)}/event${query}`;
}

/** Extract the run id from a run SSE path, or undefined when it is not one. */
export function parseRunEventPath(pathname: string): { runId: string } | undefined {
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length !== 4 || segments[0] !== 'api' || segments[1] !== 'run' || segments[3] !== 'event') {
    return undefined;
  }
  return { runId: decodeURIComponent(segments[2]!) };
}
