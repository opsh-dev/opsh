import { describe, expect, it } from 'vitest';
import { commandCapabilities, readCapabilities, writeCapabilities } from '../../../src/safety/capabilities.js';
import { PolicyEngine } from '../../../src/safety/policy.js';

const policy = new PolicyEngine();

describe('capability policy', () => {
  it('allows proven read-only commands in both modes', () => {
    for (const mode of ['plan', 'build'] as const) {
      expect(
        policy.evaluate({
          mode,
          tool: 'run_command',
          capabilities: commandCapabilities('read-only'),
        }),
      ).toMatchObject({ outcome: 'allow', rule: 'readonly.allow' });
    }
  });

  it('asks before modifying and destructive commands in build mode', () => {
    expect(
      policy.evaluate({
        mode: 'build',
        tool: 'run_command',
        capabilities: commandCapabilities('modifying'),
      }),
    ).toMatchObject({ outcome: 'ask', rule: 'mutation.ask' });
    expect(
      policy.evaluate({
        mode: 'build',
        tool: 'run_command',
        capabilities: commandCapabilities('destructive'),
      }),
    ).toMatchObject({ outcome: 'ask', rule: 'mutation.destructive', obligations: [] });
  });

  it('denies mutations in plan mode', () => {
    for (const risk of ['modifying', 'destructive'] as const) {
      expect(
        policy.evaluate({
          mode: 'plan',
          tool: 'run_command',
          capabilities: commandCapabilities(risk),
        }),
      ).toMatchObject({ outcome: 'deny', rule: 'plan.mutation' });
    }
  });

  it('asks before any write and marks critical paths with their specific rule', () => {
    expect(
      policy.evaluate({
        mode: 'build',
        tool: 'write_file',
        capabilities: writeCapabilities('normal'),
      }),
    ).toMatchObject({ outcome: 'ask', rule: 'write.ask', obligations: ['diff', 'snapshot'] });
    expect(
      policy.evaluate({
        mode: 'build',
        tool: 'write_file',
        capabilities: writeCapabilities('critical'),
      }),
    ).toMatchObject({
      outcome: 'ask',
      rule: 'write.critical',
      obligations: ['diff', 'snapshot'],
    });
  });

  it('asks for sensitive reads and audits them in both modes', () => {
    for (const mode of ['plan', 'build'] as const) {
      expect(
        policy.evaluate({
          mode,
          tool: 'read_file',
          capabilities: readCapabilities('sensitive'),
        }),
      ).toMatchObject({ outcome: 'ask', rule: 'read.sensitive', obligations: ['audit'] });
    }
  });

  it('composes capabilities and keeps the strictest outcome', () => {
    const capabilities = [
      ...commandCapabilities('read-only', { sudo: true, egress: true, sensitiveRead: true }),
    ];
    expect(capabilities).toEqual([
      'exec.readonly',
      'priv.escalate',
      'net.egress',
      'fs.read.sensitive',
    ]);
    expect(
      policy.evaluate({ mode: 'build', tool: 'run_command', capabilities }),
    ).toMatchObject({ outcome: 'ask' });
  });

  it('allows local reads and asks for local writes and transfers', () => {
    expect(
      policy.evaluate({ mode: 'build', tool: 'local_read_file', capabilities: ['local.read'] }),
    ).toMatchObject({ outcome: 'allow', rule: 'local.read' });
    expect(
      policy.evaluate({ mode: 'build', tool: 'local_write_file', capabilities: ['local.write'] }),
    ).toMatchObject({ outcome: 'ask', rule: 'local.write' });
    expect(
      policy.evaluate({
        mode: 'build',
        tool: 'upload_file',
        capabilities: ['local.transfer.up'],
      }),
    ).toMatchObject({ outcome: 'ask', rule: 'local.transfer.up' });
    expect(
      policy.evaluate({
        mode: 'plan',
        tool: 'local_write_file',
        capabilities: ['local.write'],
      }),
    ).toMatchObject({ outcome: 'deny', rule: 'plan.local.write' });
  });

  it('fails closed when no capability is recognized', () => {
    expect(
      policy.evaluate({ mode: 'build', tool: 'unknown', capabilities: [] }),
    ).toMatchObject({ outcome: 'ask', rule: 'policy.empty' });
  });
});
