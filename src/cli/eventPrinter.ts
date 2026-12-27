import process from 'node:process';
import type { EventEnvelope, RunInfo } from '../protocol/types.js';
import { headlessEventRecord, serializeHeadlessRecord } from '../protocol/headless.js';
import type { Redactor } from '../safety/redaction.js';
import { describeProgress, percentOf } from '../util/progress.js';

/** Text output may be a log file, so progress is printed as a line only this often. */
const PROGRESS_STEP_PERCENT = 10;

export interface HeadlessPrinterOptions {
  json: boolean;
  run?: RunInfo;
  redactor?: Redactor;
}

/** Print run events for one-shot CLI runs, as text or versioned JSON lines. */
export function headlessEventPrinter(
  options: HeadlessPrinterOptions,
): (envelope: EventEnvelope) => void {
  if (options.json) {
    return (envelope) => {
      if (!options.run) return;
      process.stdout.write(
        serializeHeadlessRecord(
          headlessEventRecord(options.run, envelope),
          options.redactor,
        ),
      );
    };
  }
  const printed = new Map<string, number>();
  return (envelope) => {
    const event = envelope.event;
    switch (event.type) {
      case 'assistant-text':
        if (event.text) process.stdout.write(event.text);
        return;
      case 'tool-event': {
        const tool = event.event;
        if (tool.type === 'tool-start') {
          process.stdout.write(`\n$ ${tool.summary}\n`);
        } else if (tool.type === 'host-data') {
          process.stdout.write(tool.chunk);
        } else if (tool.type === 'host-progress') {
          const key = JSON.stringify([tool.callId, tool.host]);
          const percent = percentOf(tool.done, tool.total);
          if (percent - (printed.get(key) ?? 0) < PROGRESS_STEP_PERCENT) return;
          printed.set(key, percent);
          process.stdout.write(`[${tool.host}] ${describeProgress(tool.done, tool.total)}\n`);
        } else if (tool.type === 'host-complete') {
          const result = tool.result;
          const status = result.skipped
            ? `skipped${result.skipReason ? `: ${result.skipReason}` : ''}`
            : result.timedOut
              ? 'timeout'
              : result.exitCode === 0
                ? 'ok'
                : `exit ${result.exitCode ?? '?'}`;
          process.stdout.write(`\n[${result.host}] ${status} (${result.durationMs}ms)\n`);
        } else if (tool.type === 'blocked') {
          process.stderr.write(`\nblocked ${tool.name}: ${tool.reason}\n`);
        }
        return;
      }
      case 'error':
        process.stderr.write(`\n${event.message}\n`);
        return;
      case 'notice':
        process.stderr.write(`${event.message}\n`);
        return;
      case 'task-end':
        if (event.task.summary) process.stdout.write(`\n${event.task.summary}\n`);
        return;
      default:
        return;
    }
  };
}
