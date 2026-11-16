import { createTwoFilesPatch } from 'diff';
import { mapLimit } from '../../util/misc.js';
import type { ToolRuntime } from './runtime.js';
import type { ToolContext, ToolHostResult, ToolResult } from './types.js';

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
    const diff = createTwoFilesPatch(
      `/remote/${host}${path} (current)`,
      `/remote/${host}${path} (new)`,
      old,
      content,
      old ? '' : 'new file',
      '',
      { context: 3 },
    );
    const approval = await options.approvals.approveWrite(context.taskId, host, path, diff, context.signal);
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
