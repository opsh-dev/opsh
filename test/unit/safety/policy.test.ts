import { describe, expect, it } from 'vitest';
import { commandCapabilities, readCapabilities, writeCapabilities } from '../../../src/safety/capabilities.js';
import { PolicyEngine } from '../../../src/safety/policy.js';

const policy = new PolicyEngine();

describe('capability policy', () => {
  it('allows proven read-only remote commands in both modes', () => {
    for (const mode of ['plan', 'build'] as const) {
      expect(
        policy.evaluate({
          mode,
          scope: 'remote',
          risk: 'read-only',
          tool: 'run_command',
          capabilities: commandCapabilities(),
        }),
      ).toMatchObject({ outcome: 'allow', rule: 'exec.readonly.allow' });
    }
  });

  it('asks before modifying and destructive remote commands in build mode', () => {
    expect(
      policy.evaluate({
        mode: 'build',
        scope: 'remote',
        risk: 'modifying',
        tool: 'run_command',
        capabilities: commandCapabilities(),
      }),
    ).toMatchObject({ outcome: 'ask', rule: 'exec.mutate.ask' });
    expect(
      policy.evaluate({
        mode: 'build',
        scope: 'remote',
        risk: 'destructive',
        tool: 'run_command',
        capabilities: commandCapabilities(),
      }),
    ).toMatchObject({ outcome: 'ask', rule: 'exec.destroy.ask', obligations: ['audit'] });
  });

  it('denies remote mutations in plan mode but still allows read-only commands', () => {
    for (const risk of ['modifying', 'destructive'] as const) {
      expect(
        policy.evaluate({
          mode: 'plan',
          scope: 'remote',
          risk,
          tool: 'run_command',
          capabilities: commandCapabilities(),
        }),
      ).toMatchObject({ outcome: 'deny', rule: 'plan.mutation' });
    }
  });

  it('allows a local command only when it is a contained read in build mode', () => {
    const evaluate = (mode: 'plan' | 'build', risk: 'read-only' | 'modifying') =>
      policy.evaluate({ mode, scope: 'local', risk, contained: true, tool: 'run_command', capabilities: ['exec'] });
    expect(evaluate('build', 'read-only')).toMatchObject({ outcome: 'allow', rule: 'local.exec.readonly.allow' });
    expect(evaluate('build', 'modifying')).toMatchObject({ outcome: 'ask', rule: 'local.exec.ask' });
    expect(evaluate('plan', 'read-only')).toMatchObject({ outcome: 'deny', rule: 'plan.local.exec' });
  });

  it('treats sudo like the command it runs, and still asks for a sensitive path', () => {
    const evaluate = (risk: 'read-only' | 'modifying', sensitiveRead = false, mode: 'plan' | 'build' = 'build') =>
      policy.evaluate({
        mode,
        scope: 'remote',
        risk,
        tool: 'run_command',
        capabilities: commandCapabilities({ sudo: true, sensitiveRead }),
      }).outcome;
    expect(evaluate('read-only')).toBe('allow');
    expect(evaluate('read-only', false, 'plan')).toBe('allow');
    expect(evaluate('read-only', true)).toBe('ask');
    expect(evaluate('modifying')).toBe('ask');
    expect(evaluate('modifying', false, 'plan')).toBe('deny');
  });

  it('asks before other local commands in build mode and denies them in plan mode', () => {
    expect(
      policy.evaluate({
        mode: 'build',
        scope: 'local',
        risk: 'read-only',
        tool: 'run_command',
        capabilities: ['exec'],
      }),
    ).toMatchObject({ outcome: 'ask', rule: 'local.exec.ask', obligations: ['audit'] });
    expect(
      policy.evaluate({
        mode: 'plan',
        scope: 'local',
        risk: 'read-only',
        tool: 'run_command',
        capabilities: ['exec'],
      }),
    ).toMatchObject({ outcome: 'deny', rule: 'plan.local.exec' });
  });

  it('asks before any write and marks critical paths with their specific rule', () => {
    expect(
      policy.evaluate({
        mode: 'build',
        scope: 'remote',
        tool: 'write_file',
        capabilities: writeCapabilities('normal'),
      }),
    ).toMatchObject({ outcome: 'ask', rule: 'write.ask', obligations: ['diff', 'snapshot'] });
    expect(
      policy.evaluate({
        mode: 'build',
        scope: 'remote',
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
          scope: 'remote',
          tool: 'read_file',
          capabilities: readCapabilities('sensitive'),
        }),
      ).toMatchObject({ outcome: 'ask', rule: 'read.sensitive', obligations: ['audit'] });
    }
  });

  it('composes capabilities and keeps the strictest outcome', () => {
    const capabilities = commandCapabilities({
      sudo: true,
      egress: true,
      sensitiveRead: true,
    });
    expect(capabilities).toEqual([
      'exec',
      'priv.escalate',
      'net.egress',
      'fs.read.sensitive',
    ]);
    expect(
      policy.evaluate({
        mode: 'build',
        scope: 'remote',
        risk: 'read-only',
        tool: 'run_command',
        capabilities,
      }),
    ).toMatchObject({ outcome: 'ask' });
  });

  it('uses the same read, write, and delete capabilities in both scopes', () => {
    for (const scope of ['local', 'remote'] as const) {
      expect(
        policy.evaluate({ mode: 'build', scope, tool: 'read_file', capabilities: ['read'] }),
      ).toMatchObject({ outcome: 'allow', rule: 'read.allow' });
      expect(
        policy.evaluate({ mode: 'build', scope, tool: 'write_file', capabilities: ['write'] }),
      ).toMatchObject({ outcome: 'ask', rule: 'write.ask' });
      expect(
        policy.evaluate({ mode: 'build', scope, tool: 'delete_file', capabilities: ['delete'] }),
      ).toMatchObject({ outcome: 'ask', rule: 'delete.ask' });
    }
    expect(
      policy.evaluate({
        mode: 'plan',
        scope: 'local',
        tool: 'write_file',
        capabilities: ['write'],
      }),
    ).toMatchObject({ outcome: 'deny', rule: 'plan.write' });
    expect(
      policy.evaluate({
        mode: 'plan',
        scope: 'local',
        tool: 'delete_file',
        capabilities: ['delete'],
      }),
    ).toMatchObject({ outcome: 'deny', rule: 'plan.delete' });
  });

  it('asks for transfers and denies them in plan mode', () => {
    expect(
      policy.evaluate({
        mode: 'build',
        scope: 'transfer',
        tool: 'upload_file',
        capabilities: ['local.transfer.up'],
      }),
    ).toMatchObject({ outcome: 'ask', rule: 'local.transfer.up' });
    expect(
      policy.evaluate({
        mode: 'plan',
        scope: 'transfer',
        tool: 'download_file',
        capabilities: ['local.transfer.down'],
      }),
    ).toMatchObject({ outcome: 'deny', rule: 'plan.local.transfer' });
  });

  it('fails closed when no capability is recognized', () => {
    expect(
      policy.evaluate({ mode: 'build', scope: 'remote', tool: 'unknown', capabilities: [] }),
    ).toMatchObject({ outcome: 'ask', rule: 'policy.empty' });
  });
});
