import process from 'node:process';
import type { TaskRecord } from '../core/types.js';
import type { DaemonClient } from '../client/client.js';
import { RunStream } from '../client/runStream.js';
import type { Interaction, InteractionReply, RunInfo } from '../protocol/types.js';
import type { Redactor } from '../safety/redaction.js';
import { headlessEventPrinter } from './eventPrinter.js';
import { askApprovalAtTerminal, readTerminalLine } from './terminalPrompts.js';

export interface FollowOptions {
  json: boolean;
  /** Answer approvals and secrets at this terminal. */
  interactive: boolean;
  /** Run metadata used by the JSON stream envelope. */
  run: RunInfo;
  /** Config redactor applied as a final safety net to JSON output. */
  redactor?: Redactor;
}

export interface FollowResult {
  run: RunInfo;
  task?: TaskRecord;
  /** Last delivered daemon sequence number. */
  lastSeq: number;
}

/** A follow that stopped before the run ended, with the last sequence it delivered. */
export class FollowRunError extends Error {
  constructor(
    message: string,
    readonly lastSeq: number,
  ) {
    super(message);
    this.name = 'FollowRunError';
  }
}

/**
 * Sequence number for a `result` record written after a follow failed: one
 * past the last delivered event, so the JSON Lines stream stays monotonic.
 */
export function resultSeqAfter(error: unknown): number {
  return (error instanceof FollowRunError ? error.lastSeq : 0) + 1;
}

/** Exit status for a finished run, matching `opsh exec`. */
export function exitCodeFor(status: RunInfo['status']): number {
  return status === 'completed' ? 0 : status === 'cancelled' ? 130 : 1;
}

/**
 * Stream one daemon run to the terminal until it ends. Interactive approvals
 * are asked one at a time; an approval answered by another client closes the
 * prompt here. Without `interactive`, approvals wait for another client or the
 * daemon's unattended timeout.
 */
export function followRun(client: DaemonClient, runId: string, options: FollowOptions): Promise<FollowResult> {
  const print = headlessEventPrinter({
    json: options.json,
    run: options.run,
    ...(options.redactor ? { redactor: options.redactor } : {}),
  });
  const queue: Interaction[] = [];
  let current: { id: string; controller: AbortController } | undefined;
  let task: TaskRecord | undefined;
  let lastSeq = 0;

  const pump = (stream: RunStream): void => {
    if (current || queue.length === 0) return;
    const interaction = queue.shift()!;
    const controller = new AbortController();
    current = { id: interaction.id, controller };
    void answer(interaction, controller.signal)
      .then((reply) => {
        if (!reply || controller.signal.aborted || client.closed) return;
        return client.request('interaction.reply', { interactionId: interaction.id, reply }).then(() => {});
      })
      .catch((error: unknown) => process.stderr.write(`opsh: ${(error as Error).message}\n`))
      .finally(() => {
        current = undefined;
        pump(stream);
      });
  };

  return new Promise<FollowResult>((resolve, reject) => {
    const stream = new RunStream(client, runId, {
      event: (envelope) => {
        if (envelope.seq > lastSeq) lastSeq = envelope.seq;
        if (envelope.event.type === 'task-end') task = envelope.event.task;
        print(envelope);
      },
      end: (run) => {
        stopClose();
        current?.controller.abort();
        resolve({ run, lastSeq, ...(task ? { task } : {}) });
      },
      interaction: (interaction) => {
        if (!options.interactive) {
          const what = interaction.kind === 'approval' ? interaction.request.title : interaction.title;
          process.stderr.write(`opsh: waiting for another client to answer: ${what}\n`);
          return;
        }
        queue.push(interaction);
        pump(stream);
      },
      resolved: (interactionId, by) => {
        const index = queue.findIndex((item) => item.id === interactionId);
        if (index >= 0) queue.splice(index, 1);
        if (current?.id === interactionId) {
          current.controller.abort();
          process.stderr.write(`opsh: answered by ${by ?? 'another client'}\n`);
        }
      },
    });
    const stopClose = client.onClose(() => {
      stream.dispose();
      reject(
        new FollowRunError(
          `the daemon connection closed; the run may still be going. Reattach with "opsh daemon follow ${runId}".`,
          lastSeq,
        ),
      );
    });
    stream
      .attach()
      .then((result) => {
        if (result.truncated) process.stderr.write('opsh: earlier host output was dropped from the replay buffer\n');
      })
      .catch((error: unknown) => {
        stopClose();
        reject(new FollowRunError(error instanceof Error ? error.message : String(error), lastSeq));
      });
  });
}

async function answer(interaction: Interaction, signal: AbortSignal): Promise<InteractionReply | undefined> {
  if (interaction.kind === 'approval') {
    const decision = await askApprovalAtTerminal(interaction.request, signal);
    if (signal.aborted) return undefined;
    // Ctrl+C or Ctrl+D at the prompt is an explicit denial, never silence.
    return { kind: 'approval', decision: decision ?? { approved: false } };
  }
  process.stderr.write(`\n── ${interaction.title}\n`);
  const secret = await readTerminalLine(`${interaction.label} `, signal, true);
  if (signal.aborted) return undefined;
  return secret === undefined ? { kind: 'cancel' } : { kind: 'secret', secret };
}
