import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { outputsDir } from '../../util/paths.js';
import type { ToolRuntime } from './runtime.js';
import type { ToolContext, ToolResult } from './types.js';

const OUTPUT_ID = /^out_[a-z0-9_]{8,80}$/;
const MAX_OUTPUT_SETS = 200;
const MAX_OUTPUT_AGE_MS = 7 * 24 * 60 * 60_000;
let lastPrune = 0;

interface OutputMeta {
  taskId: string;
  host: string;
  command: string;
  createdAt: string;
  stdoutBytes: number;
  stderrBytes: number;
}

export interface OutputToPersist {
  taskId: string;
  host: string;
  command: string;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

function idFor(now: number): string {
  return `out_${now.toString(36)}_${randomBytes(5).toString('hex')}`;
}

/**
 * Keep the redacted, captured command output so a model can retrieve more than
 * the compact tool result. The capture ceiling still applies; this is the full
 * retained head/tail, not the bytes above `app.maxCaptureBytes`.
 */
export async function persistOutput(runtime: ToolRuntime, output: OutputToPersist): Promise<string | undefined> {
  const threshold = runtime.options.config.maxToolResultChars ?? 12_000;
  if (!output.truncated && output.stdout.length + output.stderr.length <= threshold) return undefined;
  const id = idFor(Date.now());
  const dir = outputsDir();
  const meta: OutputMeta = {
    taskId: output.taskId,
    host: output.host,
    command: runtime.options.redactor.redact(output.command),
    createdAt: new Date().toISOString(),
    stdoutBytes: Buffer.byteLength(output.stdout, 'utf8'),
    stderrBytes: Buffer.byteLength(output.stderr, 'utf8'),
  };
  try {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(dir, `${id}.out`), output.stdout, { mode: 0o600 });
    await fs.writeFile(path.join(dir, `${id}.err`), output.stderr, { mode: 0o600 });
    await fs.writeFile(path.join(dir, `${id}.json`), `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
    void pruneOutputs(dir);
    return id;
  } catch {
    return undefined;
  }
}

/** Read a persisted output, bounded by the configured model output cap. */
export async function readOutput(
  runtime: ToolRuntime,
  input: Record<string, unknown>,
  context: ToolContext,
): Promise<ToolResult> {
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  if (!OUTPUT_ID.test(id)) {
    return runtime.blockedResult('read_output', [], 'id must be an output id returned by a truncated tool result');
  }
  const stream = input.stream === 'stderr' ? 'stderr' : 'stdout';
  const offset =
    typeof input.offset === 'number' && input.offset > 0 ? Math.floor(input.offset) : 0;
  const requested =
    typeof input.max_bytes === 'number' && input.max_bytes > 0
      ? Math.floor(input.max_bytes)
      : 64 * 1024;
  const maxBytes = Math.min(requested, runtime.options.config.maxOutputBytes);
  const dir = outputsDir();
  const file = path.join(dir, `${id}.${stream === 'stderr' ? 'err' : 'out'}`);
  try {
    const meta = await readMeta(dir, id);
    const data = await fs.readFile(file);
    const slice = data.subarray(offset, offset + maxBytes);
    const truncated = offset + slice.length < data.length;
    const text = runtime.options.redactor.redact(slice.toString('utf8'));
    const host = meta?.host ?? 'local';
    await runtime.writeAudit({
      ts: new Date().toISOString(),
      taskId: context.taskId,
      host,
      command: `read_output ${id} ${stream}`,
      risk: 'read-only',
      approvalSource: 'auto',
      exitCode: 0,
      durationMs: 0,
      timedOut: false,
      userPrompt: runtime.options.redactor.redact(context.prompt ?? ''),
      cwd: runtime.options.cwd ?? process.cwd(),
      action: 'read',
      scope: host === 'local' ? 'local' : 'remote',
      decision: 'allow',
      rule: 'output.read',
      path: id,
      capabilities: ['read'],
    });
    return {
      tool: 'read_output',
      ok: true,
      summary: `Read ${text.length} bytes from ${id} ${stream}${
        truncated ? `; continue at offset ${offset + slice.length}` : ''
      }`,
      results: [
        {
          host,
          status: 'ok',
          exitCode: 0,
          durationMs: 0,
          stdout: text,
          stderr: '',
          ...(truncated ? { truncated: true, originalBytes: data.length } : {}),
        },
      ],
      data: { id, stream, offset, nextOffset: offset + slice.length, truncated },
    };
  } catch {
    return runtime.blockedResult('read_output', [], `output ${id} was not found or is no longer available`);
  }
}

/** Keep retained output bounded; runs at most once an hour after a write. */
async function pruneOutputs(dir: string): Promise<void> {
  const now = Date.now();
  if (now - lastPrune < 60 * 60_000) return;
  lastPrune = now;
  try {
    const names = await fs.readdir(dir);
    const files = new Map<string, { file: string; mtime: number }[]>();
    for (const name of names) {
      const match = /^(out_[a-z0-9_]{8,80})\.(?:out|err|json)$/.exec(name);
      if (!match) continue;
      const id = match[1]!;
      const stat = await fs.stat(path.join(dir, name));
      const entries = files.get(id) ?? [];
      entries.push({ file: name, mtime: stat.mtimeMs });
      files.set(id, entries);
    }
    const ordered = [...files.entries()].sort(
      (a, b) => Math.min(...b[1].map((item) => item.mtime)) - Math.min(...a[1].map((item) => item.mtime)),
    );
    for (const [index, [, entries]] of ordered.entries()) {
      const tooOld = now - Math.min(...entries.map((item) => item.mtime)) > MAX_OUTPUT_AGE_MS;
      const tooMany = index >= MAX_OUTPUT_SETS;
      if (!tooOld && !tooMany) continue;
      await Promise.all(entries.map((item) => fs.rm(path.join(dir, item.file), { force: true })));
    }
  } catch {
    // Cleanup is best effort and must never fail the tool that wrote output.
  }
}

async function readMeta(dir: string, id: string): Promise<OutputMeta | undefined> {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(dir, `${id}.json`), 'utf8')) as Partial<OutputMeta>;
    if (typeof parsed.host !== 'string' || typeof parsed.taskId !== 'string') return undefined;
    return {
      taskId: parsed.taskId,
      host: parsed.host,
      command: typeof parsed.command === 'string' ? parsed.command : '',
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : '',
      stdoutBytes: typeof parsed.stdoutBytes === 'number' ? parsed.stdoutBytes : 0,
      stderrBytes: typeof parsed.stderrBytes === 'number' ? parsed.stderrBytes : 0,
    };
  } catch {
    return undefined;
  }
}
