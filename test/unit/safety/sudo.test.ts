import { describe, expect, it, vi } from 'vitest';
import { InMemorySudo, isSudoPasswordError } from '../../../src/safety/sudo.js';

describe('InMemorySudo', () => {
  it('does not ask on a host with passwordless sudo, and checks it once', async () => {
    const prompt = vi.fn(async () => 'pw');
    const check = vi.fn(async () => true);
    const sudo = new InMemorySudo(prompt, check);
    expect(await sudo.access('web-01')).toEqual({});
    expect(await sudo.access('web-01')).toEqual({});
    expect(check).toHaveBeenCalledTimes(1);
    expect(prompt).not.toHaveBeenCalled();
  });

  it('asks once when the host needs a password, and again after it is cleared', async () => {
    const prompt = vi.fn(async () => 'pw');
    const sudo = new InMemorySudo(prompt, async () => false);
    expect(await sudo.access('web-01')).toEqual({ password: 'pw' });
    expect(await sudo.access('web-01')).toEqual({ password: 'pw' });
    expect(prompt).toHaveBeenCalledTimes(1);
    sudo.clear('web-01');
    await sudo.access('web-01');
    expect(prompt).toHaveBeenCalledTimes(2);
  });

  it('asks when the check fails, and does not remember the failure', async () => {
    const check = vi.fn(async () => true).mockRejectedValueOnce(new Error('connection lost'));
    const sudo = new InMemorySudo(async () => '', check);
    await expect(sudo.access('web-01')).rejects.toThrow('no sudo password supplied');
    expect(await sudo.access('web-01')).toEqual({});
  });
});

describe('isSudoPasswordError', () => {
  it('recognizes a refused password but not a failed command', () => {
    expect(isSudoPasswordError('sudo: a password is required\n')).toBe(true);
    expect(isSudoPasswordError('Sorry, try again.\nsudo: no password was provided\nsudo: a password is required')).toBe(true);
    expect(isSudoPasswordError('opsh: sudo failed on web-01: sudo: 1 incorrect password attempt')).toBe(true);
    expect(isSudoPasswordError('Failed to restart nginx.service: Unit not found.')).toBe(false);
  });
});
