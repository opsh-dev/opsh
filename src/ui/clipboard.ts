import {
  createClipboard,
  createHostClipboard,
  createRendererClipboardAdapter,
  type CliRenderer,
  type ClipboardService,
  type ClipboardWriteResult,
} from '@opentui/core';

export interface OpshClipboard {
  writeText(text: string): Promise<void>;
  dispose(): Promise<void>;
}

function wroteClipboard(result: ClipboardWriteResult): boolean {
  return result.host.status === 'written' || result.terminal.status === 'attempted';
}

/**
 * OpenTUI owns both clipboard paths: the native host clipboard when it is
 * available and OSC 52 through the renderer when opsh runs over SSH.
 */
export function createOpshClipboard(renderer: CliRenderer): OpshClipboard {
  const terminal = createRendererClipboardAdapter(renderer);
  let clipboard: ClipboardService | undefined;
  try {
    clipboard = createClipboard({ host: createHostClipboard(), terminal });
  } catch {
    // The terminal-only path still works when the host service is unavailable.
  }

  return {
    async writeText(text: string): Promise<void> {
      if (clipboard) {
        const result = await clipboard.writeText(text, { destination: 'best-available' });
        if (wroteClipboard(result)) return;
      } else {
        const result = terminal.writeText(text, 'clipboard');
        if (result.status === 'attempted') return;
      }
      throw new Error('no clipboard method is available');
    },
    async dispose(): Promise<void> {
      await clipboard?.dispose();
    },
  };
}
