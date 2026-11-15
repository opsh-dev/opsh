import { describe, expect, it } from 'vitest';
import {
  opshTerminalTitle,
  sanitizeTerminalTitle,
  targetTitle,
  terminalTitleSequence,
} from '../../src/ui/terminalTitle.js';

describe('terminal title sequences', () => {
  it('sets and clears the title with OSC 0', () => {
    expect(terminalTitleSequence('opsh')).toBe('\x1b]0;opsh\x07');
    expect(terminalTitleSequence('')).toBe('\x1b]0;\x07');
  });

  it('trims and replaces control characters', () => {
    expect(sanitizeTerminalTitle('  opsh\n')).toBe('opsh');
    expect(terminalTitleSequence('a\x1b]0;evil\x07b')).toBe('\x1b]0;a ]0;evil b\x07');
  });

  it('describes all, manual, and expression targets', () => {
    expect(targetTitle('all', ['web-01', 'web-02'])).toBe('all hosts (2)');
    expect(targetTitle('manual', [])).toBe('no hosts');
    expect(targetTitle('manual', ['web-01'])).toBe('web-01');
    expect(targetTitle('manual', ['web-01', 'web-02', 'db-01'])).toBe('web-01,web-02,db-01');
    expect(targetTitle('manual', ['a', 'b', 'c', 'd'])).toBe('4 hosts');
    expect(targetTitle('tag:web AND NOT tag:staging', ['web-01'])).toBe('tag:web AND NOT tag:staging');
  });

  it('builds and truncates the opsh tab title', () => {
    expect(opshTerminalTitle('all', ['web-01', 'web-02'])).toBe('opsh · all hosts (2)');
    expect(opshTerminalTitle('manual', ['web-01', 'web-02'])).toBe('opsh · web-01,web-02');
    expect(opshTerminalTitle('tag:web', ['web-01'])).toBe('opsh · tag:web');

    const long = opshTerminalTitle('x'.repeat(100), []);
    expect(Array.from(long)).toHaveLength(64);
    expect(long.endsWith('…')).toBe(true);
  });
});
