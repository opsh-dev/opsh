import { createTwoFilesPatch } from 'diff';
import { mapLimit } from '../../util/mapLimit.js';
import type { ToolRuntime } from './runtime.js';
import type { ToolContext, ToolHostResult, ToolResult } from './types.js';

/** Above this input size the inline diff is replaced with a bounded preview. */
export const MAX_DIFF_INPUT_CHARS = 200_000;
const DIFF_TIMEOUT_MS = 500;
const MAX_DIFF_EDIT_LENGTH = 20_000;
const LARGE_WRITE_PREVIEW_CHARS = 6_000;

function lineCount(text: string): number {
  if (!text) return 0;
  let count = 1;
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) === 10) count++;
  }
  return count;
}

function previewText(text: string): string {
  if (text.length <= LARGE_WRITE_PREVIEW_CHARS) return text;
  const headSize = Math.floor(LARGE_WRITE_PREVIEW_CHARS * 0.75);
  const tailSize = LARGE_WRITE_PREVIEW_CHARS - headSize;
  return `${text.slice(0, headSize)}\n… [preview truncated: ${text.length - LARGE_WRITE_PREVIEW_CHARS} characters not shown] …\n${text.slice(-tailSize)}`;
}

/**
 * Build the approval preview for a write. Normal writes get a real unified
 * diff; very large or very different files get a bounded summary instead so a
 * pathological diff cannot freeze the TUI or the agent loop.
 */
export function buildWritePreview(
  oldText: string,
  newText: string,
  host: string,
  path: string,
): { diff: string; abbreviated: boolean } {
  if (oldText.length <= MAX_DIFF_INPUT_CHARS && newText.length <= MAX_DIFF_INPUT_CHARS) {
    const diff = createTwoFilesPatch(
      `/remote/${host}${path} (current)`,
      `/remote/${host}${path} (new)`,
      oldText,
      newText,
      oldText ? '' : 'new file',
      '',
      { context: 3, timeout: DIFF_TIMEOUT_MS, maxEditLength: MAX_DIFF_EDIT_LENGTH },
    );
    if (diff !== undefined) return { diff, abbreviated: false };
  }

  const oldBytes = Buffer.byteLength(oldText, 'utf8');
  const newBytes = Buffer.byteLength(newText, 'utf8');
  const oldSummary = oldText
    ? `${lineCount(oldText)} lines, ${oldBytes} bytes`
    : 'new file';
  const summary = [
    `Large change on ${path} (${host})`,
    `Current: ${oldSummary}`,
    `New: ${lineCount(newText)} lines, ${newBytes} bytes`,
    '',
    'The inline diff was not generated because the change is too large to review in the terminal.',
    'Review the previews below before approving.',
    '',
    '--- current content (preview) ---',
    previewText(oldText) || '(empty)',
    '',
    '--- new content (preview) ---',
    previewText(newText),
  ].join('\n');
  return { diff: summary, abbreviated: true };
}

export async function readFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const { options } = runtime;
  const validation = runtime.validateHosts(input.hosts, context);
  if (validation.blocked) {
    return runtime.blockedResult(
      'read_file',
      validation.blocked,
      validation.blocked[0]?.startsWith('hosts must')
        ? validation.blocked[0]!
        : `BLOCKED: attempted to read outside the current target set: ${validation.blocked.join(', ')}`,
    );
  }
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  if (!path) return runtime.blockedResult('read_file', validation.hosts, 'path must be a non-empty string');
  const maxBytes =
    typeof input.max_bytes === 'number' && input.max_bytes > 0
      ? Math.min(input.max_bytes, options.config.maxOutputBytes)
      : options.config.maxOutputBytes;
  runtime.emit({ type: 'tool-start', name: 'read_file', summary: `read ${options.redactor.redact(path)}`, hosts: validation.hosts });

  const results = await mapLimit(validation.hosts, options.config.concurrency, async (host): Promise<ToolHostResult> => {
    if (options.sessions.status(host) !== 'connected') {
      return {
        host,
        status: 'skipped',
        exitCode: null,
        durationMs: 0,
        stdout: '',
        stderr: '',
        skippedReason: 'Host is not connected',
      };
    }
    runtime.emit({ type: 'host-start', name: 'read_file', host });
    const started = Date.now();
    try {
      const file = await options.sessions.readFile(host, path, maxBytes, options.config.commandTimeoutMs);
      const content = options.redactor.redact(file.content);
      const result: ToolHostResult = {
        host,
        status: 'ok',
        exitCode: 0,
        durationMs: Date.now() - started,
        stdout: content,
        stderr: '',
        ...(file.truncated ? { truncated: true, originalBytes: file.size } : {}),
      };
      runtime.emit({ type: 'host-data', host, stream: 'stdout', chunk: content });
      return result;
    } catch (error) {
      return {
        host,
        status: 'failed',
        exitCode: null,
        durationMs: Date.now() - started,
        stdout: '',
        stderr: '',
        error: options.redactor.redact((error as Error).message),
      };
    }
  });
  const result: ToolResult = {
    tool: 'read_file',
    ok: results.every((entry) => entry.status === 'ok' || entry.status === 'skipped'),
    summary: `Read ${options.redactor.redact(path)} on ${results.filter((entry) => entry.status === 'ok').length}/${results.length} hosts`,
    results,
  };
  runtime.emit({ type: 'tool-result', name: 'read_file', result });
  return result;
}

export async function writeFile(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const { options } = runtime;
  const validation = runtime.validateHosts(input.hosts, context);
  if (validation.blocked) {
    return runtime.blockedResult(
      'write_file',
      validation.blocked,
      validation.blocked[0]?.startsWith('hosts must')
        ? validation.blocked[0]!
        : `BLOCKED: attempted to write outside the current target set: ${validation.blocked.join(', ')}`,
    );
  }
  const path = typeof input.path === 'string' ? input.path.trim() : '';
  const content = typeof input.content === 'string' ? input.content : undefined;
  if (!path) return runtime.blockedResult('write_file', validation.hosts, 'path must be a non-empty string');
  if (content === undefined) return runtime.blockedResult('write_file', validation.hosts, 'content must be a string');
  if (Buffer.byteLength(content, 'utf8') > 1024 * 1024) {
    return runtime.blockedResult('write_file', validation.hosts, 'content exceeds the 1 MiB write limit');
  }
  const mode = typeof input.mode === 'number' ? input.mode : 0o644;
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o777) {
    return runtime.blockedResult('write_file', validation.hosts, 'mode must be an integer between 0 and 0777');
  }
  runtime.emit({ type: 'tool-start', name: 'write_file', summary: `write ${options.redactor.redact(path)}`, hosts: validation.hosts });

  const results = await mapLimit(validation.hosts, options.config.concurrency, async (host): Promise<ToolHostResult> => {
    if (options.sessions.status(host) !== 'connected') {
      return {
        host,
        status: 'skipped',
        exitCode: null,
        durationMs: 0,
        stdout: '',
        stderr: '',
        skippedReason: 'Host is not connected',
      };
    }
    const started = Date.now();
    runtime.emit({ type: 'host-start', name: 'write_file', host, command: `write ${options.redactor.redact(path)}` });
    let old = '';
    try {
      const existing = await options.sessions.readFile(host, path, 1024 * 1024);
      old = existing.content;
    } catch {
      old = '';
    }
    const preview = buildWritePreview(old, content, host, path);
    const approval = await options.approvals.approveWrite(host, path, preview.diff, context.signal);
    if (!approval.approved) {
      runtime.emit({ type: 'blocked', name: 'write_file', reason: approval.reason ?? 'Write denied', hosts: [host] });
      return {
        host,
        status: 'blocked',
        exitCode: null,
        durationMs: Date.now() - started,
        stdout: '',
        stderr: '',
        skippedReason: approval.reason ?? 'Write denied',
      };
    }
    try {
      await options.sessions.writeFile(host, path, content, mode, options.config.commandTimeoutMs);
      await runtime.writeAudit({
        ts: new Date().toISOString(),
        taskId: context.taskId,
        host,
        command: options.redactor.redact(`write_file ${path} (${Buffer.byteLength(content, 'utf8')} bytes, mode ${mode.toString(8)})`),
        risk: 'modifying',
        approvalSource: approval.source,
        exitCode: 0,
        durationMs: Date.now() - started,
        timedOut: false,
        userPrompt: options.redactor.redact(context.prompt),
        cwd: process.cwd(),
      });
      return {
        host,
        status: 'ok',
        exitCode: 0,
        durationMs: Date.now() - started,
        stdout: `Wrote ${Buffer.byteLength(content, 'utf8')} bytes to ${path}`,
        stderr: '',
      };
    } catch (error) {
      return {
        host,
        status: 'failed',
        exitCode: null,
        durationMs: Date.now() - started,
        stdout: '',
        stderr: '',
        error: options.redactor.redact((error as Error).message),
      };
    }
  });
  const result: ToolResult = {
    tool: 'write_file',
    ok: results.every((entry) => entry.status === 'ok' || entry.status === 'skipped'),
    summary: `Wrote ${options.redactor.redact(path)} on ${results.filter((entry) => entry.status === 'ok').length}/${results.length} hosts`,
    results,
  };
  runtime.emit({ type: 'tool-result', name: 'write_file', result });
  return result;
}
