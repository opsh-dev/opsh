import type { ErrorCode } from '../protocol/types.js';

/** A request the daemon refuses, with a stable wire code. */
export class RequestError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RequestError';
  }
}
