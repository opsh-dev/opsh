import type { RunRecord } from '../../core/types.js';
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
