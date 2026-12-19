import { describe, expect, it } from 'vitest';
import { Redactor } from '../../../src/safety/redaction.js';

describe('secret redaction', () => {
  const redactor = new Redactor();

  it('redacts password assignments', () => {
    expect(redactor.redact('password=hunter2 user=deploy')).not.toContain('hunter2');
    expect(redactor.redact('{"token":"abc123"}')).not.toContain('abc123');
    expect(redactor.redact('Authorization: Bearer abcdefghijklmnop')).not.toContain('abcdefghijklmnop');
  });

  it('redacts provider tokens', () => {
    expect(redactor.redact('key sk-ant-abcdefghijklmnopqrstuvwxyz')).not.toContain('sk-ant-abcdefghijklmnop');
    expect(redactor.redact('ghp_abcdefghijklmnopqrstuvwxyz')).not.toContain('ghp_abc');
    expect(redactor.redact('AKIAABCDEFGHIJKLMNOP')).not.toContain('AKIA');
  });

  it('redacts private key blocks', () => {
    const key = '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAAsecretAAAA\n-----END OPENSSH PRIVATE KEY-----';
    const result = redactor.redact(`before\n${key}\nafter`);
    expect(result).not.toContain('AAAAsecretAAAA');
    expect(result).toContain('[REDACTED]');
  });

  it('redacts nested objects without mutating input', () => {
    const input = { command: 'echo token=abc123', nested: [{ password: 'hunter2' }] };
    const output = redactor.redactObject(input);
    expect(JSON.stringify(output)).not.toContain('abc123');
    expect(JSON.stringify(output)).not.toContain('hunter2');
    expect(input.nested[0]!.password).toBe('hunter2');
  });

  it('redacts credential keys without hiding token accounting fields', () => {
    const output = redactor.redactObject({
      usage: { inputTokens: 5, outputTokens: 7, cacheReadTokens: 3 },
      authToken: 'secret-value',
      clientSecret: 'another-value',
    });
    expect(output.usage.inputTokens).toBe(5);
    expect(output.usage.outputTokens).toBe(7);
    expect(output.usage.cacheReadTokens).toBe(3);
    expect(output.authToken).toBe('[REDACTED]');
    expect(output.clientSecret).toBe('[REDACTED]');
  });

  it('handles extra configured patterns', () => {
    const custom = new Redactor(['CUSTOMSECRET-[0-9]+']);
    expect(custom.redact('value CUSTOMSECRET-12345')).toBe('value [REDACTED]');
  });

  it('masks exact secret values in a run-scoped redactor without changing the base', () => {
    const scoped = redactor.withSecrets(['p@ss(1)', "it's", "'it'\\''s'"]);
    expect(scoped.redact('echo p@ss(1)')).toBe('echo [REDACTED]');
    expect(scoped.redact("echo 'it'\\''s'")).toBe('echo [REDACTED]');
    expect(scoped.redactObject({ command: 'value p@ss(1)' })).toEqual({
      command: 'value [REDACTED]',
    });
    expect(redactor.redact('literal p@ss(1)')).toContain('p@ss(1)');
  });
});
