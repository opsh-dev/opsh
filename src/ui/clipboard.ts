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
 * reliable path when opsh runs over SSH. tmux and screen need a passthrough
 * wrapper around the sequence.
 */
function osc52(text: string): string {
  const base64 = Buffer.from(text, 'utf8').toString('base64');
  const sequence = `\x1b]52;c;${base64}\x07`;
  return process.env['TMUX'] || process.env['STY']
    ? `\x1bPtmux;\x1b${sequence}\x1b\\`
    : sequence;
}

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
export async function copyToClipboard(text: string): Promise<void> {
  if (!text) return;
  const wroteOsc52 = Boolean(process.stdout.isTTY);
  if (wroteOsc52) process.stdout.write(osc52(text));
  for (const command of clipboardCommands()) {
    if (await writeNative(command, text)) return;
  }
  if (!wroteOsc52) {
    throw new Error('no clipboard method is available');
  }
}
