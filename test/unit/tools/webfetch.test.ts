import { afterEach, describe, expect, it, vi } from 'vitest';
import { Redactor } from '../../../src/safety/redaction.js';
import { ToolExecutor, type ToolExecutorOptions } from '../../../src/tools/executor.js';
import type { ToolContext } from '../../../src/tools/executor/types.js';
import { targetRuntime } from '../../support/targets.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

function executor(options: { approved?: boolean; policy?: 'inventory' | 'allowlist' | 'any'; allowlist?: string[] } = {}) {
  const approvals = {
    approveCommand: vi.fn(async () => ({
      approved: options.approved ?? true,
      source: 'user' as const,
    })),
  };
  const audit = { append: vi.fn(async () => {}) };
  const tool = new ToolExecutor({
    sessions: {} as ToolExecutorOptions['sessions'],
    classifier: {} as ToolExecutorOptions['classifier'],
    approvals: approvals as never,
    audit: audit as never,
    redactor: new Redactor(),
    sudo: {} as ToolExecutorOptions['sudo'],
    config: {
      concurrency: 1,
      maxOutputBytes: 1_000_000,
      commandTimeoutMs: 1_000,
      failFast: false,
    },
    targets: targetRuntime([]),
    egress: {
      policy: options.policy ?? 'any',
      allowlist: options.allowlist ?? [],
      inventory: [],
    },
  });
  return { tool, approvals, audit };
}

const context = (): ToolContext =>
  ({ taskId: 'task-web', prompt: 'fetch docs', signal: new AbortController().signal }) as ToolContext;

describe('webfetch', () => {
  it('fetches and converts HTML to text', async () => {
    const fetch = vi.fn(async () =>
      new Response('<h1>Hello</h1><script>bad()</script><p>world</p>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const { tool, approvals, audit } = executor();

    const result = await tool.webFetch({ url: 'https://example.com/docs' }, context());
    expect(result.ok).toBe(true);
    expect(result.results[0]?.stdout).toContain('Hello');
    expect(result.results[0]?.stdout).toContain('world');
    expect(result.results[0]?.stdout).not.toContain('bad()');
    expect(approvals.approveCommand).toHaveBeenCalledWith(
      'webfetch https://example.com/docs',
      'read-only',
      ['local'],
      expect.anything(),
      expect.any(String),
      ['read'],
    );
    expect(audit.append).toHaveBeenCalledWith(expect.objectContaining({ rule: 'webfetch' }));
  });

  it('refuses a redirect to a destination outside the allowlist', async () => {
    const fetch = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example/' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const { tool } = executor({ policy: 'allowlist', allowlist: ['example.com'] });

    const result = await tool.webFetch({ url: 'https://example.com/docs' }, context());
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('outside the host inventory');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('refuses when approval is denied and rejects credentials in the URL', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { tool } = executor({ approved: false, policy: 'inventory' });

    const denied = await tool.webFetch({ url: 'https://outside.example/' }, context());
    expect(denied.ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();

    const credentials = await tool.webFetch({ url: 'https://user:pass@example.com/' }, context());
    expect(credentials.ok).toBe(false);
    expect(credentials.summary).toContain('must not include credentials');
  });
});
