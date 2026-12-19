import { describe, expect, it, vi } from 'vitest';
import { resolveSecretVariables, secretRedactionValues, validateSecretVariables } from '../../../src/agent/runbookSecrets.js';
import type { RunbookDocument } from '../../../src/agent/runbooks.js';

function runbook(variables: RunbookDocument['variables']): RunbookDocument {
  return {
    id: 'deploy',
    name: 'Deploy',
    variables,
    steps: [{ name: 'run', command: 'true' }],
    path: '/tmp/deploy.yaml',
    source: 'user',
  };
}

describe('runbook secret variables', () => {
  it('reads source: env from the invoking environment', async () => {
    const doc = runbook({
      db_password: { secret: true, source: 'env', env: 'OPSH_DB_PASSWORD' },
    });
    await expect(resolveSecretVariables(doc, { env: { OPSH_DB_PASSWORD: 's3cr3t' } })).resolves.toEqual({
      db_password: 's3cr3t',
    });
    await expect(resolveSecretVariables(doc, { env: {} })).rejects.toThrow(
      /requires environment variable OPSH_DB_PASSWORD/,
    );
    await expect(
      resolveSecretVariables(doc, { env: { OPSH_DB_PASSWORD: 'line\nbreak' } }),
    ).rejects.toThrow(/newline or NUL/);
  });

  it('uses a hidden prompt and fails closed without one', async () => {
    const doc = runbook({
      api_token: { secret: true, source: 'prompt', description: 'API token' },
    });
    const prompt = vi.fn(async () => 'prompted-secret');
    await expect(resolveSecretVariables(doc, { prompt })).resolves.toEqual({
      api_token: 'prompted-secret',
    });
    expect(prompt).toHaveBeenCalledWith({
      runbook: 'deploy',
      name: 'api_token',
      description: 'API token',
    });
    await expect(resolveSecretVariables(doc)).rejects.toThrow(/needs a hidden prompt/);
    await expect(resolveSecretVariables(doc, { prompt: async () => '' })).rejects.toThrow(
      /was not provided/,
    );
  });

  it('runs source: command as argv without a shell after authorization', async () => {
    const doc = runbook({
      vault_secret: {
        secret: true,
        source: 'command',
        command: [process.execPath, '-e', "process.stdout.write('from-pm\\n')"],
      },
    });
    const authorizeCommand = vi.fn(async () => true);
    await expect(
      resolveSecretVariables(doc, { authorizeCommand }),
    ).resolves.toEqual({ vault_secret: 'from-pm' });
    expect(authorizeCommand).toHaveBeenCalledWith({
      runbook: 'deploy',
      name: 'vault_secret',
      command: doc.variables.vault_secret!.command,
    });

    await expect(resolveSecretVariables(doc)).rejects.toThrow(/--allow-secret-command/);
    const denied = vi.fn(async () => false);
    await expect(resolveSecretVariables(doc, { authorizeCommand: denied })).rejects.toThrow(
      /was not approved/,
    );
    const failed = runbook({
      broken: {
        secret: true,
        source: 'command',
        command: [process.execPath, '-e', 'process.exit(3)'],
      },
    });
    await expect(
      resolveSecretVariables(failed, { authorizeCommand: async () => true }),
    ).rejects.toThrow(/exited with code 3/);
  });

  it('validates secret values on the server and keeps only declared secrets', () => {
    const doc = runbook({
      service: { default: 'nginx' },
      db_password: { secret: true, source: 'env', env: 'OPSH_DB_PASSWORD' },
    });
    expect(validateSecretVariables(doc, { db_password: 's3cr3t' })).toEqual({
      db_password: 's3cr3t',
    });
    expect(() => validateSecretVariables(doc, { db_password: 's3cr3t', service: 'x' })).toThrow(
      /no secret variable "service"/,
    );
    expect(() => validateSecretVariables(doc, {})).toThrow(/requires secret variable "db_password"/);
    expect(() => validateSecretVariables(doc, { db_password: 'line\nbreak' })).toThrow(
      /newline or NUL/,
    );
  });

  it('builds longest-first literal redaction forms including shell quoting', () => {
    const values = secretRedactionValues({ p: "it's" });
    expect(values).toContain("it's");
    expect(values).toContain("'it'\\''s'");
    expect(values.sort((a, b) => b.length - a.length)).toEqual(values);
  });
});
