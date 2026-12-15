import { describe, expect, it } from 'vitest';
import { Redactor } from '../../../src/safety/redaction.js';
import {
  toolResultForModel,
  type ToolHostResult,
  type ToolResult,
} from '../../../src/tools/executor.js';

const redactor = new Redactor();

function host(overrides: Partial<ToolHostResult> = {}): ToolHostResult {
  return {
    host: 'web-01',
    status: 'ok',
    exitCode: 0,
    durationMs: 5,
    stdout: '',
    stderr: '',
    ...overrides,
  };
}

function result(results: ToolHostResult[], overrides: Partial<ToolResult> = {}): ToolResult {
  return {
    tool: 'run_command',
    ok: true,
    summary: `${results.length} host(s)`,
    results,
    ...overrides,
  };
}

describe('toolResultForModel', () => {
  it('renders a compact line-oriented result', () => {
    const text = toolResultForModel(
      result([host({ stdout: 'disk ok' })], {
        data: { risk: 'read-only', approvalSource: 'policy' },
      }),
      redactor,
    );

    expect(text).toContain('tool: run_command (ok)');
    expect(text).toContain('host: web-01 | ok | exit=0 | 5ms');
    expect(text).toContain('stdout:\ndisk ok');
    expect(text).not.toContain('"stdout"');
    expect(text).not.toContain('approvalSource');
    expect(text).not.toContain('read-only');
  });

  it('caps output across all hosts instead of per host', () => {
    const longOutput = 'log line\n'.repeat(2_500);
    const hosts = Array.from({ length: 8 }, (_, index) =>
      host({ host: `host-${index}`, stdout: longOutput }),
    );
    const text = toolResultForModel(result(hosts), redactor, 4_000);

    expect(text.length).toBeLessThanOrEqual(4_000);
    for (const item of hosts) expect(text).toContain(`host: ${item.host}`);
    expect(text).toContain('characters omitted');
  });

  it('keeps stderr and skipped reasons distinguishable', () => {
    const text = toolResultForModel(
      result(
        [
          host({ status: 'failed', exitCode: 2, stderr: 'permission denied' }),
          host({
            host: 'db-01',
            status: 'skipped',
            exitCode: null,
            skippedReason: 'Host is not connected',
          }),
        ],
        { ok: false, summary: '1 failed, 1 skipped' },
      ),
      redactor,
    );

    expect(text).toContain('exit=2');
    expect(text).toContain('stderr:\npermission denied');
    expect(text).toContain('skipped: Host is not connected');
  });

  it('redacts secrets before rendering', () => {
    const text = toolResultForModel(
      result([host({ stdout: 'password=hunter2' })]),
      redactor,
    );

    expect(text).not.toContain('hunter2');
    expect(text).toContain('[REDACTED]');
  });

  it('keeps an edited plan in the model result', () => {
    const text = toolResultForModel(
      {
        tool: 'propose_plan',
        ok: true,
        summary: 'Plan edited and approved by the user.',
        results: [],
        data: { plan: { text: '1. reload nginx', status: 'edited' } },
      },
      redactor,
    );

    expect(text).toContain('plan (edited):');
    expect(text).toContain('reload nginx');
  });

  it('points truncated output with an output id to read_output', () => {
    const longOutput = 'log line\n'.repeat(500);
    const text = toolResultForModel(
      result([host({ stdout: longOutput, outputId: 'out_test_12345678', truncated: true })]),
      redactor,
      4_000,
    );
    expect(text).toContain('use read_output with output_id=out_test_12345678');
    expect(text).not.toContain('full output is in the task history');
    expect(text.length).toBeLessThanOrEqual(4_000);
  });

  it('does not claim an unpersisted truncated output is in task history', () => {
    const longOutput = 'log line\n'.repeat(500);
    const text = toolResultForModel(
      result([host({ stdout: longOutput, truncated: true })]),
      redactor,
      4_000,
    );
    expect(text).toContain('full output was not retained');
    expect(text).not.toContain('full output is in the task history');
  });

  it('keeps the task-history note when only the rendered result is clipped', () => {
    const longOutput = 'log line\n'.repeat(500);
    const text = toolResultForModel(result([host({ stdout: longOutput })]), redactor, 4_000);
    expect(text).toContain('full output is in the task history');
  });

  it('does not add a truncation note to a small result', () => {
    const text = toolResultForModel(result([host({ stdout: 'ok' })]), redactor);
    expect(text).not.toContain('characters omitted');
  });
});
