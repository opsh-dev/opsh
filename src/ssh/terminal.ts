import type { ClientChannel } from 'ssh2';

export interface TerminalOptions {
  term: string;
  cols: number;
  rows: number;
  /** When set, run this command under a PTY instead of an interactive login shell. */
  command?: string;
}

export interface TerminalHandlers {
  onData: (chunk: Buffer | string) => void;
  onClose: (code: number | null, signal?: string) => void;
  onError?: (error: Error) => void;
}

/**
 * One interactive remote terminal. It owns a single SSH channel: writes and
 * window changes go to the remote PTY, and close ends the channel.
 */
export class RemoteTerminal {
  constructor(private readonly stream: ClientChannel) {}

  write(data: string): void {
    this.stream.write(data);
  }

  resize(cols: number, rows: number): void {
    this.stream.setWindow(rows, cols, 0, 0);
  }

  close(): void {
    this.stream.close();
  }
}
