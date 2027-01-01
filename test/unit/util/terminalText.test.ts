import { describe, expect, it } from 'vitest';
import { terminalSafe, terminalSafeDeep, terminalVisible } from '../../../src/util/terminalText.js';

const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;

describe('terminalSafe', () => {
  it('returns plain text, tabs, and newlines unchanged', () => {
    const text = 'a\tb\nc ünïcødé ✓';
    expect(terminalSafe(text)).toBe(text);
  });

  it('drops color sequences', () => {
    expect(terminalSafe('\x1b[1;31merror\x1b[0m: \x1b[38;5;208mwarn\x1b[m')).toBe('error: warn');
  });

  it('shows every other control sequence instead of sending it', () => {
    for (const hostile of [
      '\x1b]52;c;cGF3bmVk\x07', // clipboard write
      '\x1b]0;title\x1b\\', // window title
      '\x1b]8;;https://evil.example\x1b\\link\x1b]8;;\x1b\\', // hyperlink
      '\x1b[2J\x1b[H', // clear screen, cursor home
      '\x1b[1A\x1b[2K', // cursor up, erase line
      '\x1bP+q544e\x1b\\', // DCS query
      '\x1bc', // full reset
      '\x9b2J', // 8-bit CSI
      'bell\x07 back\x08 del\x7f nul\x00',
    ]) {
      const shown = terminalSafe(`before ${hostile} after`);
      expect(shown).not.toMatch(CONTROL);
      expect(shown.startsWith('before ')).toBe(true);
      expect(shown.endsWith(' after')).toBe(true);
    }
    expect(terminalSafe('\x1b[2J')).toBe('␛[2J');
    expect(terminalSafe('\x9b2J')).toBe('\\x9b2J');
    expect(terminalSafe('\x7f')).toBe('␡');
  });

  it('turns carriage returns into line breaks', () => {
    expect(terminalSafe('a\r\nb\r\n')).toBe('a\nb\n');
    expect(terminalSafe('10%\r20%\rdone')).toBe('10%\n20%\ndone');
    // A CRLF split across two stream chunks does not add a blank line.
    expect(terminalSafe('line\r') + terminalSafe('\nnext')).toBe('line\nnext');
  });

  it('escapes invisible text-reordering characters', () => {
    const hostile = 'safe\u202espoof\u200b\ufeff';
    const shown = terminalSafe(hostile);
    expect(shown).not.toMatch(/[\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/);
    expect(shown).toBe('safe\\u202espoof\\u200b\\ufeff');
  });

  it('escapes tag characters, blank fillers, and other characters drawn as nothing', () => {
    expect(terminalSafe('ok\u{e0072}\u{e006d}')).toBe('ok\\u{e0072}\\u{e006d}');
    expect(terminalSafe('a\u00ad\u034f\u115f\u180e\u3164\uffa0\ufff9\u{e0100}b')).toBe(
      'a\\xad\\u034f\\u115f\\u180e\\u3164\\uffa0\\ufff9\\u{e0100}b',
    );
  });

  it('keeps emoji style selectors and ordinary non-Latin text', () => {
    for (const text of ['\u26a0\ufe0f disk 91%', '日本語 한국어 العربية', '🚀 café']) {
      expect(terminalSafe(text)).toBe(text);
    }
  });

  it('is idempotent', () => {
    const once = terminalSafe('\x1b[31mx\x1b]0;t\x07\r\ny\x9b');
    expect(terminalSafe(once)).toBe(once);
  });
});

describe('terminalVisible', () => {
  it('removes nothing, including colors and lone carriage returns', () => {
    expect(terminalVisible('rm -rf /tmp/x\rls')).toBe('rm -rf /tmp/x␍ls');
    expect(terminalVisible('echo \x1b[8mhidden\x1b[0m')).toBe('echo ␛[8mhidden␛[0m');
    expect(terminalVisible('a\r\nb\tc')).toBe('a\nb\tc');
  });

  it('escapes bidi and zero-width characters so text cannot be visually reordered', () => {
    expect(terminalVisible('echo \u202esafe \u200b')).toBe(
      'echo \\u202esafe \\u200b',
    );
  });

  it('shows every invisible character, including emoji style selectors', () => {
    expect(terminalVisible('rm x\ufe0f \u{e0041}\u3164')).toBe('rm x\\ufe0f \\u{e0041}\\u3164');
  });
});

describe('terminalSafeDeep', () => {
  it('maps every string, keeps listed keys raw, and shows controls under visible keys', () => {
    const input = {
      text: 'ok\x1b[31m!',
      nested: [{ chunk: 'a\x07' }, 3, null, true],
      context: { prompt: 'raw\x1b' },
      interaction: { command: 'x\x1b[31m' },
    };
    const out = terminalSafeDeep(input, {
      keep: new Set(['context']),
      visibleKeys: new Set(['interaction']),
    });
    expect(out).toEqual({
      text: 'ok!',
      nested: [{ chunk: 'a␇' }, 3, null, true],
      context: { prompt: 'raw\x1b' },
      interaction: { command: 'x␛[31m' },
    });
    expect(input.text).toBe('ok\x1b[31m!');
  });

  it('keeps a JSON __proto__ key as an own property without changing the prototype', () => {
    const input = JSON.parse('{"__proto__":{"admin":true},"text":"ok\\u001b"}') as Record<string, unknown>;
    const out = terminalSafeDeep(input);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.hasOwn(out, '__proto__')).toBe(true);
    expect((out as { admin?: boolean }).admin).toBeUndefined();
    expect((out.__proto__ as { admin?: boolean }).admin).toBe(true);
    expect(out.text).toBe('ok␛');
  });
});
