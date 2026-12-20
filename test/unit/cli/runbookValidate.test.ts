import { describe, expect, it } from 'vitest';
import {
  formatRunbookValidation,
  runbookValidationJson,
} from '../../../src/cli/commands/runbook.js';
import type { RunbookDocument, RunbookValidation } from '../../../src/agent/runbooks.js';

function runbook(patch: Partial<RunbookDocument> = {}): RunbookDocument {
  return {
    id: 'deploy',
    name: 'Deploy',
    variables: { service: { default: 'nginx' } },
    steps: [{ name: 'restart', command: 'systemctl restart {{service}}' }],
    path: '/tmp/deploy.yaml',
    source: 'user',
    ...patch,
  };
}

function validation(patch: Partial<RunbookValidation> = {}): RunbookValidation {
  return { ok: true, runbooks: [runbook()], issues: [], ...patch };
}

describe('runbook validation output', () => {
  it('prints valid files and a summary', () => {
    const report = formatRunbookValidation(validation());
    expect(report.stdout).toEqual([
      'valid    deploy  1 step  /tmp/deploy.yaml',
      'opsh: 1 runbook valid',
    ]);
    expect(report.stderr).toEqual([]);
  });

  it('prints invalid files on stderr and counts them in the summary', () => {
    const report = formatRunbookValidation(
      validation({
        ok: false,
        issues: [
          {
            id: 'bad',
            path: '/tmp/bad.yaml',
            message: 'invalid runbook at steps: Array must contain at least 1 element(s)',
          },
        ],
      }),
    );
    expect(report.stdout).toContain('opsh: 1 runbook valid, 1 invalid');
    expect(report.stderr).toEqual([
      'invalid  bad  /tmp/bad.yaml: invalid runbook at steps: Array must contain at least 1 element(s)',
    ]);
  });

  it('prints a scoped success and failure', () => {
    const valid = formatRunbookValidation(validation(), true);
    expect(valid).toEqual({
      stdout: ['opsh: runbook "deploy" is valid (1 step).'],
      stderr: [],
    });

    const invalid = formatRunbookValidation(
      validation({
        ok: false,
        runbooks: [],
        issues: [{ id: 'deploy', message: 'runbook "deploy" was not found' }],
      }),
      true,
    );
    expect(invalid).toEqual({
      stdout: [],
      stderr: ['opsh: runbook "deploy" could not be validated: runbook "deploy" was not found'],
    });
  });

  it('emits machine-readable JSON', () => {
    expect(runbookValidationJson(validation())).toEqual({
      schemaVersion: 1,
      type: 'runbook-validate',
      ok: true,
      runbooks: [
        {
          id: 'deploy',
          name: 'Deploy',
          path: '/tmp/deploy.yaml',
          source: 'user',
          steps: 1,
          variables: ['service'],
        },
      ],
      issues: [],
    });
  });
});
