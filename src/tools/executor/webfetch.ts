import { isAllowedEgress, type EgressOptions } from '../../safety/egress.js';
import type { ToolRuntime } from './runtime.js';
import type { ToolContext, ToolResult } from './types.js';

const MAX_BYTES = 1_048_576;
const MAX_REDIRECTS = 5;
const MAX_TIMEOUT_SECONDS = 120;
const DEFAULT_TIMEOUT_SECONDS = 30;
const USER_AGENT = 'opsh/0.2 (+https://opsh.dev)';

const DEFAULT_EGRESS: EgressOptions = {
  policy: 'inventory',
  allowlist: [],
  inventory: [],
};

function blocked(runtime: ToolRuntime, reason: string): ToolResult {
  return runtime.blockedResult('webfetch', [], reason);
}

function assertHttp(url: URL): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('URL must use http:// or https://');
  }
  if (url.username || url.password) throw new Error('URL must not include credentials');
}

function htmlToText(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function readBounded(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) throw new Error(`response exceeds the ${MAX_BYTES}-byte limit`);
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function webFetch(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const raw = typeof input.url === 'string' ? input.url.trim() : '';
  if (!raw) return blocked(runtime, 'url must be a non-empty HTTP or HTTPS URL');
  let url: URL;
  try {
    url = new URL(raw);
    assertHttp(url);
  } catch (error) {
    return blocked(runtime, (error as Error).message);
  }
  const timeoutSeconds =
    typeof input.timeout === 'number' && input.timeout > 0
      ? Math.min(Math.floor(input.timeout), MAX_TIMEOUT_SECONDS)
      : DEFAULT_TIMEOUT_SECONDS;
  const egress = runtime.options.egress ?? DEFAULT_EGRESS;
  const allowed = isAllowedEgress(url.hostname, egress);
  const risk = allowed ? 'read-only' : 'modifying';
  const approval = await runtime.options.approvals.approveCommand(
    `webfetch ${url.href}`,
    risk,
    ['local'],
    context.signal,
    allowed
      ? 'Fetch external documentation or data.'
      : `Fetch ${url.hostname}, which is outside the host inventory and egress allowlist.`,
    allowed ? ['read'] : ['read', 'net.egress'],
  );
  if (!approval.approved) return blocked(runtime, approval.reason ?? 'Web fetch denied');

  const started = Date.now();
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  if (context.signal.aborted) controller.abort();
  else context.signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutSeconds * 1_000);
  timer.unref?.();
  try {
    let current = url;
    let response: Response | undefined;
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      response = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': USER_AGENT, accept: 'text/markdown, text/plain, text/html, */*' },
        signal: controller.signal,
      });
      const location = response.headers.get('location');
      if (![301, 302, 303, 307, 308].includes(response.status) || !location) break;
      const next = new URL(location, current);
      assertHttp(next);
      if (!isAllowedEgress(next.hostname, egress)) {
        return blocked(runtime, `redirect to ${next.hostname} is outside the host inventory and egress allowlist`);
      }
      if (redirects === MAX_REDIRECTS) return blocked(runtime, `too many redirects (more than ${MAX_REDIRECTS})`);
      current = next;
    }
    if (!response) return blocked(runtime, 'no response from the web server');
    if (!response.ok) return blocked(runtime, `HTTP ${response.status} from ${current.href}`);
    const contentType = response.headers.get('content-type') ?? '';
    const body = await readBounded(response);
    const text = contentType.includes('text/html') ? htmlToText(body) : body;
    const result: ToolResult = {
      tool: 'webfetch',
      ok: true,
      summary: `Fetched ${current.href} (${Buffer.byteLength(text, 'utf8')} bytes)`,
      results: [
        {
          host: 'local',
          status: 'ok',
          exitCode: 0,
          durationMs: Date.now() - started,
          stdout: runtime.options.redactor.redact(text),
          stderr: '',
        },
      ],
      data: { url: current.href, contentType, bytes: Buffer.byteLength(text, 'utf8') },
    };
    await runtime.writeAudit({
      ts: new Date().toISOString(),
      taskId: context.taskId,
      host: 'local',
      command: `webfetch ${current.href}`,
      risk,
      approvalSource: approval.source,
      exitCode: 0,
      durationMs: Date.now() - started,
      timedOut: false,
      userPrompt: runtime.options.redactor.redact(context.prompt ?? ''),
      cwd: runtime.options.cwd ?? process.cwd(),
      action: 'read',
      scope: 'local',
      decision: 'allow',
      rule: 'webfetch',
      capabilities: allowed ? ['read'] : ['read', 'net.egress'],
      ...(context.planHash ? { planHash: context.planHash } : {}),
    });
    return result;
  } catch (error) {
    const message =
      controller.signal.aborted && !context.signal.aborted
        ? `web fetch timed out after ${timeoutSeconds}s`
        : (error as Error).message;
    return blocked(runtime, runtime.options.redactor.redact(message));
  } finally {
    clearTimeout(timer);
    context.signal.removeEventListener('abort', onAbort);
  }
}
