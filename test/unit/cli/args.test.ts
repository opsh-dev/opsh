import { describe, expect, it } from 'vitest';
import { parseArgs } from '../../../src/cli/args.js';

describe('CLI args parsing', () => {
  it('parses flags, values, positional arguments, and --flag=value', () => {
    const parsed = parseArgs([
      '--target',
      'web',
      '--json',
      '--mode=plan',
      'first',
      'second',
    ]);
    expect(parsed.flags.get('target')).toBe('web');
    expect(parsed.flags.get('json')).toBe(true);
    expect(parsed.flags.get('mode')).toBe('plan');
    expect(parsed.positional).toEqual(['first', 'second']);
    expect(parsed.repeatable.size).toBe(0);
  });

  it('collects repeatable values in order', () => {
    const parsed = parseArgs(
      ['--target', 'web', '--set', 'a=1', '--set=b=2', '--set', 'c=three words'],
      { repeatable: ['set'] },
    );
    expect(parsed.flags.get('target')).toBe('web');
    expect(parsed.repeatable.get('set')).toEqual(['a=1', 'b=2', 'c=three words']);
    expect(parsed.positional).toEqual([]);
  });

  it('stops flag parsing after --', () => {
    const parsed = parseArgs(['--json', '--', '--not-a-flag', 'tail']);
    expect(parsed.flags.get('json')).toBe(true);
    expect(parsed.positional).toEqual(['--not-a-flag', 'tail']);
  });

  it('rejects a repeatable option without a value', () => {
    expect(() => parseArgs(['--set'], { repeatable: ['set'] })).toThrow(
      /--set requires a value/,
    );
    expect(() => parseArgs(['--set', '--json'], { repeatable: ['set'] })).toThrow(
      /--set requires a value/,
    );
  });
});
