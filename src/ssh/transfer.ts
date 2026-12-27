/** Every SFTP server must accept packets that carry this much data. */
export const TRANSFER_CHUNK_BYTES = 32 * 1024;

export interface TransferLimits {
  /** Give up when nothing moved for this long; a large file may take any time in total. */
  idleTimeoutMs: number;
  signal?: AbortSignal;
}

export interface RemoteFileStat {
  size: number;
  mtimeMs: number;
}

/** What the operator approved. The target is not replaced by anything else. */
export interface ApprovedUpload {
  size: number;
  hash: string;
  /** Bytes sent since the last call. */
  onProgress?: (bytes: number) => void;
}

/** File transfers with one host, as the login user or as root. */
export interface TransferSession {
  /** Size and time of a regular file. */
  stat(path: string): Promise<RemoteFileStat>;
  /**
   * Stream a file to `path`. It is written beside the target and moved into
   * place only when complete and identical to what was approved. A replaced file
   * keeps its mode and owner, and stays available as `.opsh.bak`.
   */
  upload(
    path: string,
    source: AsyncIterable<Buffer>,
    file: ApprovedUpload,
  ): Promise<{ backupPath?: string }>;
  /**
   * Stream the approved size of a file into `write`, in order. A log can grow
   * while the operator decides, so a file that changed is still copied and
   * reported as `changed`; one that became shorter is refused.
   */
  download(
    path: string,
    approved: RemoteFileStat,
    write: (chunk: Buffer) => Promise<void>,
    onProgress?: (bytes: number) => void,
  ): Promise<{ changed: boolean }>;
  close(): void;
}

/** Turns a cancel or a stall into an error, and tells the transfer loops to stop. */
export class TransferGuard {
  private error?: Error;
  private timer?: ReturnType<typeof setTimeout>;
  private reject!: (error: Error) => void;
  private readonly failed: Promise<never>;
  private readonly onAbort = (): void => this.fail(new Error('Transfer cancelled'));

  constructor(private readonly limits: TransferLimits) {
    this.failed = new Promise((_, reject) => (this.reject = reject));
    this.failed.catch(() => {});
    if (limits.signal?.aborted) this.onAbort();
    limits.signal?.addEventListener('abort', this.onAbort, { once: true });
    this.progress();
  }

  private fail(error: Error): void {
    this.error ??= error;
    this.reject(this.error);
  }

  progress(): void {
    clearTimeout(this.timer);
    const seconds = Math.round(this.limits.idleTimeoutMs / 1000);
    this.timer = setTimeout(
      () => this.fail(new Error(`Transfer stalled: nothing moved for ${seconds}s`)),
      this.limits.idleTimeoutMs,
    );
  }

  check(): void {
    if (this.error) throw this.error;
  }

  /** From here on the target is being replaced; a cancel must not report that as undone. */
  commit(): void {
    this.check();
    this.limits.signal?.removeEventListener('abort', this.onAbort);
  }

  async run<T>(work: Promise<T>): Promise<T> {
    work.catch(() => {});
    try {
      return await Promise.race([work, this.failed]);
    } finally {
      // The loops may still be running after a stall or cancel.
      this.error ??= new Error('Transfer ended');
      clearTimeout(this.timer);
      this.limits.signal?.removeEventListener('abort', this.onAbort);
    }
  }
}
