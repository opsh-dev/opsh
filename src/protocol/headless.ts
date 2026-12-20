import type { AgentEvent } from '../agent/types.js';
import type { TaskRecord } from '../core/types.js';
import type { Redactor } from '../safety/redaction.js';
import type { EventEnvelope, RunInfo } from './types.js';

/** Version of the stdout JSON Lines contract used by headless CLI commands. */
export const HEADLESS_SCHEMA_VERSION = 1 as const;

export type HeadlessExitReason = 'completed' | 'failed' | 'cancelled';

export interface HeadlessResultData {
  status: RunInfo['status'];
  exitCode: number;
  exitReason: HeadlessExitReason;
  taskId?: string;
  summary: string;
  usage?: TaskRecord['usage'];
  error?: string;
}

interface HeadlessRecordBase {
  schemaVersion: typeof HEADLESS_SCHEMA_VERSION;
  runId: string;
  sessionId: string | null;
  seq: number;
}

export type HeadlessRecord =
  | (HeadlessRecordBase & { type: 'started'; data: { run: RunInfo } })
  | (HeadlessRecordBase & { type: 'event'; data: AgentEvent })
  | (HeadlessRecordBase & { type: 'result'; data: HeadlessResultData });

function base(run: RunInfo, seq: number): HeadlessRecordBase {
  return {
    schemaVersion: HEADLESS_SCHEMA_VERSION,
    runId: run.id,
    sessionId: run.sessionId ?? null,
    seq,
  };
}

/** First record of a run stream, with sequence number 0. */
export function headlessStartedRecord(run: RunInfo): HeadlessRecord {
  return { ...base(run, 0), type: 'started', data: { run } };
}

/** One daemon event, preserving the daemon run's monotonic sequence number. */
export function headlessEventRecord(run: RunInfo, envelope: EventEnvelope): HeadlessRecord {
  return { ...base(run, envelope.seq), type: 'event', data: envelope.event };
}

function exitReason(status: RunInfo['status']): HeadlessExitReason {
  if (status === 'completed') return 'completed';
  if (status === 'cancelled') return 'cancelled';
  return 'failed';
}

/** Final record, with the next sequence number after the last emitted event. */
export function headlessResultRecord(input: {
  run: RunInfo;
  task?: TaskRecord;
  seq: number;
  exitCode: number;
}): HeadlessRecord {
  const { run, task, seq, exitCode } = input;
  const status = task?.status ?? run.status;
  const data: HeadlessResultData = {
    status,
    exitCode,
    exitReason: exitReason(status),
    ...(task?.id ?? run.taskId ? { taskId: task?.id ?? run.taskId } : {}),
    summary: task?.summary ?? '',
    ...(task?.usage ? { usage: task.usage } : {}),
    ...(run.error ? { error: run.error } : {}),
  };
  return { ...base(run, seq), type: 'result', data };
}

/** Serialize one record as a single JSON line, optionally applying the config redactor. */
export function serializeHeadlessRecord(record: HeadlessRecord, redactor?: Redactor): string {
  const safe = redactor ? redactor.redactObject(record) : record;
  return `${JSON.stringify(safe)}\n`;
}
