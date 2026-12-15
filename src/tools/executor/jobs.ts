import type { RunRecord } from '../../core/types.js';
import { truncateMiddle } from '../../util/text.js';
import { isTerminalStatus } from '../runs/supervisor.js';
import type { ToolRuntime } from './runtime.js';
import type { ToolContext, ToolResult } from './types.js';

const RUN_ID = /^run_[A-Za-z0-9_]{1,80}$/;

function blocked(runtime: ToolRuntime, tool: string, reason: string): ToolResult {
  return runtime.blockedResult(tool, [], reason);
}

function hostResult(runtime: ToolRuntime, record: RunRecord, text: string): ToolResult {
  return {
    tool: 'job_output',
    ok: true,
    summary: `${record.id}: ${record.status}${record.exitCode === undefined ? '' : ` exit=${record.exitCode}`}`,
    results: [
      {
        host: record.host,
        status: 'ok',
        exitCode: record.exitCode ?? null,
        durationMs: record.durationMs ?? 0,
        stdout: runtime.options.redactor.redact(text),
        stderr: '',
      },
    ],
  };
}

export function listJobs(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  _context: ToolContext,
): ToolResult {
  const all = input.all === true;
  const records = runtime.runs.list().filter((record) => all || !isTerminalStatus(record.status));
  if (records.length === 0) {
    return {
      tool: 'list_jobs',
      ok: true,
      summary: all ? 'No recorded jobs' : 'No active background jobs',
      results: [{ host: 'local', status: 'ok', exitCode: 0, durationMs: 0, stdout: '', stderr: '' }],
      data: { jobs: [] },
    };
  }
  const lines = records.map((record) => {
    const pid = record.pid === undefined ? '-' : String(record.pid);
    return `${record.id}  ${record.status.padEnd(10)}  ${record.host.padEnd(16)}  pid=${pid.padEnd(7)}  ${runtime.options.redactor.redact(record.command)}`;
  });
  return {
    tool: 'list_jobs',
    ok: true,
    summary: `${records.length} ${all ? 'recorded' : 'active'} job(s)`,
    results: [
      {
        host: 'local',
        status: 'ok',
        exitCode: 0,
        durationMs: 0,
        stdout: lines.join('\n'),
        stderr: '',
      },
    ],
    data: {
      jobs: records.map((record) => ({
        id: record.id,
        status: record.status,
        host: record.host,
        pid: record.pid,
        startedAt: record.startedAt,
        exitCode: record.exitCode,
      })),
    },
  };
}

export async function jobOutput(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  if (!RUN_ID.test(id)) return blocked(runtime, 'job_output', 'id must be a run id returned by a background command');
  const record = runtime.runs.get(id);
  if (!record) return blocked(runtime, 'job_output', `job ${id} was not found`);
  const output = runtime.runs.getOutput(id);
  if (!output) return blocked(runtime, 'job_output', `job ${id} has no retained output`);
  const stream = input.stream === 'stderr' ? 'stderr' : 'stdout';
  const offset =
    typeof input.offset === 'number' && input.offset > 0 ? Math.floor(input.offset) : 0;
  const requested =
    typeof input.max_bytes === 'number' && input.max_bytes > 0
      ? Math.floor(input.max_bytes)
      : 64 * 1024;
  const maxBytes = Math.min(requested, runtime.options.config.maxOutputBytes);
  const source = stream === 'stderr' ? output.stderr : output.stdout;
  const data = Buffer.from(source, 'utf8');
  const slice = data.subarray(offset, offset + maxBytes);
  const text = slice.toString('utf8');
  const truncated = offset + slice.length < data.length;
  await runtime.writeAudit({
    ts: new Date().toISOString(),
    taskId: context.taskId,
    host: record.host,
    command: `job_output ${id} ${stream}`,
    risk: 'read-only',
    approvalSource: 'auto',
    exitCode: 0,
    durationMs: 0,
    timedOut: false,
    userPrompt: runtime.options.redactor.redact(context.prompt ?? ''),
    cwd: runtime.options.cwd ?? process.cwd(),
    action: 'read',
    scope: 'remote',
    decision: 'allow',
    rule: 'job.read',
    capabilities: ['read'],
  });
  return {
    ...hostResult(runtime, record, text),
    summary: `${record.id}: ${record.status} ${stream}${truncated ? `; continue at offset ${offset + slice.length}` : ''}`,
    data: {
      id,
      status: record.status,
      stream,
      offset,
      nextOffset: offset + slice.length,
      truncated,
      exitCode: record.exitCode,
    },
  };
}

export async function jobStop(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  if (!RUN_ID.test(id)) return blocked(runtime, 'job_stop', 'id must be a run id returned by a background command');
  const record = runtime.runs.get(id);
  if (!record) return blocked(runtime, 'job_stop', `job ${id} was not found`);
  if (isTerminalStatus(record.status)) {
    return {
      tool: 'job_stop',
      ok: true,
      summary: `Job ${id} already ended with status ${record.status}`,
      results: [],
      data: { id, status: record.status },
    };
  }
  if (record.taskId !== context.taskId) {
    return blocked(
      runtime,
      'job_stop',
      `job ${id} belongs to another task; use "opsh runs kill ${id}" for operator control`,
    );
  }
  const stopped = runtime.runs.stop(id, 'cancelled');
  await runtime.writeAudit({
    ts: new Date().toISOString(),
    taskId: context.taskId,
    host: record.host,
    command: `job_stop ${id}`,
    risk: 'modifying',
    approvalSource: 'auto',
    exitCode: null,
    durationMs: 0,
    timedOut: false,
    userPrompt: runtime.options.redactor.redact(context.prompt ?? ''),
    cwd: runtime.options.cwd ?? process.cwd(),
    action: 'exec',
    scope: 'remote',
    decision: 'allow',
    rule: 'job.stop',
  });
  return {
    tool: 'job_stop',
    ok: true,
    summary: stopped ? `Stopping job ${id}` : `Job ${id} is starting; the stop was queued`,
    results: [],
    data: { id, status: record.status, stopped },
  };
}


type WaitOutcome =
  | { kind: 'done'; record: RunRecord }
  | { kind: 'timeout' }
  | { kind: 'cancelled' }
  | { kind: 'missing' };

function waitForRun(
  runtime: ToolRuntime,
  id: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<WaitOutcome> {
  if (signal.aborted) return Promise.resolve({ kind: 'cancelled' });
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (outcome: WaitOutcome): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const onAbort = (): void => finish({ kind: 'cancelled' });
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish({ kind: 'timeout' }), timeoutMs);
    timer.unref?.();
    runtime.runs.wait(id).then(
      (record) => finish(record ? { kind: 'done', record } : { kind: 'missing' }),
      () => finish({ kind: 'missing' }),
    );
  });
}

export async function jobWait(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  if (!RUN_ID.test(id)) return blocked(runtime, 'job_wait', 'id must be a run id returned by a background command');
  const initial = runtime.runs.get(id);
  if (!initial) return blocked(runtime, 'job_wait', `job ${id} was not found`);
  const requested =
    typeof input.timeout === 'number' && input.timeout > 0 ? Math.floor(input.timeout) : 60;
  const timeoutSeconds = Math.max(1, Math.min(requested, 300));
  const outcome = await waitForRun(runtime, id, context.signal, timeoutSeconds * 1000);
  if (outcome.kind === 'cancelled') {
    return {
      tool: 'job_wait',
      ok: false,
      summary: `Cancelled while waiting for job ${id}.`,
      results: [],
      data: { id, status: runtime.runs.get(id)?.status ?? initial.status },
    };
  }
  if (outcome.kind !== 'done') {
    const record = runtime.runs.get(id) ?? initial;
    return {
      tool: 'job_wait',
      ok: true,
      summary: outcome.kind === 'missing'
        ? `Job ${id} is no longer available.`
        : `Job ${id} is still ${record.status} after ${timeoutSeconds}s; call job_wait again or continue other work.`,
      results: [],
      data: { id, status: record.status, timedOut: true },
    };
  }
  const { record } = outcome;
  const output = runtime.runs.getOutput(id) ?? { stdout: '', stderr: '', truncated: false };
  const maxBytes = runtime.options.config.maxOutputBytes;
  const stdout = truncateMiddle(runtime.options.redactor.redact(output.stdout), maxBytes);
  const stderr = truncateMiddle(runtime.options.redactor.redact(output.stderr), maxBytes);
  const truncated = stdout.truncated || stderr.truncated;
  await runtime.writeAudit({
    ts: new Date().toISOString(),
    taskId: context.taskId,
    host: record.host,
    command: `job_wait ${id}`,
    risk: 'read-only',
    approvalSource: 'auto',
    exitCode: record.exitCode ?? null,
    durationMs: record.durationMs ?? 0,
    timedOut: false,
    userPrompt: runtime.options.redactor.redact(context.prompt ?? ''),
    cwd: runtime.options.cwd ?? process.cwd(),
    action: 'read',
    scope: 'remote',
    decision: 'allow',
    rule: 'job.wait',
    capabilities: ['read'],
  });
  const ok = record.status === 'exited';
  const status = ok ? 'ok' : record.status === 'timeout' ? 'timeout' : 'failed';
  return {
    tool: 'job_wait',
    ok,
    summary: `Job ${id} ended: ${record.status}${
      record.exitCode === undefined || record.exitCode === null ? '' : ` exit=${record.exitCode}`
    }`,
    results: [
      {
        host: record.host,
        status,
        exitCode: record.exitCode ?? null,
        durationMs: record.durationMs ?? 0,
        stdout: stdout.text,
        stderr: stderr.text,
        ...(truncated
          ? { truncated: true, originalBytes: stdout.originalBytes + stderr.originalBytes }
          : {}),
      },
    ],
    data: {
      id,
      status: record.status,
      exitCode: record.exitCode ?? null,
      durationMs: record.durationMs ?? 0,
      truncated: output.truncated || truncated,
    },
  };
}
