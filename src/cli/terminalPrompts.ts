import process from 'node:process';
import { approvalIncludesGrant } from '../core/approvals.js';
import type { ApprovalDecision, ApprovalRequest } from '../core/types.js';

/** Lines of a diff shown before the approval question. */
const MAX_DIFF_LINES = 200;

/**
 * Read one line from the terminal in raw mode. `hidden` suppresses echo for
 * passwords. Resolves `undefined` on Ctrl+C, Ctrl+D on an empty line, or when
 * `signal` aborts (another client answered first).
 */
export function readTerminalLine(prompt: string, signal: AbortSignal, hidden = false): Promise<string | undefined> {
  const stdin = process.stdin;
  return new Promise((resolve) => {
    if (signal.aborted || !stdin.isTTY) {
      resolve(undefined);
      return;
    }
    process.stderr.write(prompt);
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    let value = '';
    const finish = (result: string | undefined): void => {
      stdin.off('data', onData);
      signal.removeEventListener('abort', onAbort);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      process.stderr.write('\n');
      resolve(result);
    };
    const onAbort = (): void => finish(undefined);
    const onData = (data: Buffer): void => {
      for (const char of data.toString('utf8')) {
        if (char === '\r' || char === '\n') return finish(value);
        if (char === '\u0003') return finish(undefined);
        if (char === '\u0004' && value === '') return finish(undefined);
        if (char === '\u007f' || char === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
            if (!hidden) process.stderr.write('\b \b');
          }
          continue;
        }
        if (char < ' ') continue;
        value += char;
        if (!hidden) process.stderr.write(char);
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    stdin.on('data', onData);
  });
}

function describe(request: ApprovalRequest): string {
  const lines = [`\n── ${request.title}${request.risk ? ` [${request.risk}]` : ''}`];
  if (request.hosts.length > 0) lines.push(`hosts: ${request.hosts.join(', ')}`);
  if (request.capabilities?.length) lines.push(`capabilities: ${request.capabilities.join(', ')}`);
  if (request.detail) lines.push(request.detail);
  // The command of a plan or runbook is its text, which the detail already shows.
  if (request.command && !approvalIncludesGrant(request)) lines.push(`$ ${request.command}`);
  if (request.diff) {
    const diff = request.diff.split('\n');
    lines.push(...diff.slice(0, MAX_DIFF_LINES));
    if (diff.length > MAX_DIFF_LINES) lines.push(`… ${diff.length - MAX_DIFF_LINES} more diff line(s)`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Ask the operator at the terminal. Every safety detail the daemon sent is
 * shown; anything but an explicit yes is a denial. `undefined` means the
 * prompt was abandoned and nothing should be sent.
 */
export async function askApprovalAtTerminal(
  request: ApprovalRequest,
  signal: AbortSignal,
): Promise<Pick<ApprovalDecision, 'approved' | 'forTask' | 'answer'> | undefined> {
  process.stderr.write(describe(request));
  if (request.kind === 'question') {
    const options = request.options ?? [];
    options.forEach((option, index) => process.stderr.write(`  ${index + 1}. ${option}\n`));
    const answer = await readTerminalLine(options.length > 0 ? 'Answer (number or text): ' : 'Answer: ', signal);
    if (answer === undefined) return undefined;
    const index = Number(answer.trim());
    const chosen = Number.isInteger(index) && index >= 1 && index <= options.length ? options[index - 1]! : answer;
    return { approved: true, answer: chosen };
  }
  const grant = request.taskGrant !== undefined;
  const plan = approvalIncludesGrant(request);
  const prompt = grant && !plan ? 'Approve? [y/N, a = allow for this task] ' : 'Approve? [y/N] ';
  const answer = await readTerminalLine(prompt, signal);
  if (answer === undefined) return undefined;
  if (grant && !plan && /^(a|all)$/i.test(answer.trim())) return { approved: true, forTask: true };
  const approved = /^(y|yes)$/i.test(answer.trim());
  return { approved, ...(approved && grant && plan ? { forTask: true } : {}) };
}
