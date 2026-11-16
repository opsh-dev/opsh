import { spawn } from 'node:child_process';
import os from 'node:os';

interface ClipboardCommand {
  command: string;
  args: string[];
}

const POWERSHELL_CLIPBOARD: ClipboardCommand = {
  command: 'powershell.exe',
  args: [
    '-NonInteractive',
    '-NoProfile',
    '-Command',
    '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())',
  ],
};

function clipboardCommands(): ClipboardCommand[] {
  const platform = os.platform();
  if (platform === 'darwin') return [{ command: 'pbcopy', args: [] }];
  if (platform === 'win32') {
    return [POWERSHELL_CLIPBOARD, { command: 'clip', args: [] }];
  }
  if (os.release().toLowerCase().includes('microsoft')) {
    return [POWERSHELL_CLIPBOARD, { command: 'clip.exe', args: [] }];
  }
  const commands: ClipboardCommand[] = [];
  if (process.env['WAYLAND_DISPLAY']) commands.push({ command: 'wl-copy', args: [] });
  commands.push({ command: 'xclip', args: ['-selection', 'clipboard'] });
  commands.push({ command: 'xsel', args: ['--clipboard', '--input'] });
  if (!process.env['WAYLAND_DISPLAY']) commands.push({ command: 'wl-copy', args: [] });
  return commands;
}

/**
 * OSC 52 lets the terminal emulator own the clipboard, which is the only
 * reliable path when opsh runs over SSH. The TUI supplies the writer so the
 * sequence goes through OpenTUI instead of racing its frame output.
 */
export type OscClipboardWriter = (text: string) => boolean;

function writeNative(command: ClipboardCommand, text: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command.command, command.args, {
        stdio: ['pipe', 'ignore', 'ignore'],
      });
    } catch {
      finish(false);
      return;
    }
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
    child.stdin?.on('error', () => finish(false));
    child.stdin?.end(text);
    setTimeout(() => {
      if (settled) return;
      child.kill();
      finish(false);
    }, 1500).unref();
  });
}

/**
 * Copy text using OSC 52 and the platform clipboard helper. OSC 52 is written
 * first because it works over SSH even when no local helper is installed.
 */
export async function copyToClipboard(
  text: string,
  writeOsc52?: OscClipboardWriter,
): Promise<void> {
  if (!text) return;
  // Leave the input/selection event stack before touching the native renderer.
  await Promise.resolve();
  const wroteOsc52 = writeOsc52 ? writeOsc52(text) : false;
  for (const command of clipboardCommands()) {
    if (await writeNative(command, text)) return;
  }
  if (!wroteOsc52) {
    throw new Error('no clipboard method is available');
  }
}
