import { describe, expect, it } from 'vitest';
import { buildSystemPrompt } from '../../../src/agent/systemPrompt.js';
import { host } from '../../support/fixtures.js';
import { targetRuntime } from '../../support/targets.js';

describe('system prompt', () => {
  it.each([true, false])('asks for simple, separate commands (readOnly: %s)', (readOnly) => {
    const prompt = buildSystemPrompt({
      targetExpression: 'web1',
      targetHosts: ['web1'],
      targets: targetRuntime([]),
      planFirst: !readOnly,
      readOnly,
    });
    const workflow = prompt.slice(prompt.indexOf('WORKFLOW:'));
    expect(workflow).toContain('fewest, simplest commands');
    expect(workflow).toContain('Put one command in each run_command call.');
  });

  it('adds local-only guidance when no host is selected', () => {
    const prompt = buildSystemPrompt({
      targetExpression: 'manual',
      targetHosts: [],
      targets: targetRuntime([]),
      planFirst: true,
      readOnly: false,
      workspaceRoot: '/work/project',
    });
    expect(prompt).toContain('LOCAL-ONLY TASK');
    expect(prompt).toContain('/work/project');
    expect(prompt).toContain('write_file');
    expect(prompt).toContain('scope "local"');
    expect(prompt).toContain('/target');
    expect(prompt).not.toContain('Put one command in each run_command call.');
  });

  it('names each host platform and warns about mixed families', () => {
    const hosts = [host('win-01', { platform: 'windows' }), host('web-01')];
    const prompt = buildSystemPrompt({
      targetExpression: 'all',
      targetHosts: ['win-01', 'web-01'],
      targets: targetRuntime(hosts),
      planFirst: true,
      readOnly: false,
    });
    expect(prompt).toContain('platform=windows shell=powershell');
    expect(prompt).toContain('platform=linux shell=sh');
    expect(prompt).toContain('mixes platform families');
  });

  it('uses PowerShell guidance for a Windows-only target', () => {
    const hosts = [host('win-01', { platform: 'windows' })];
    const prompt = buildSystemPrompt({
      targetExpression: 'win-01',
      targetHosts: ['win-01'],
      targets: targetRuntime(hosts),
      planFirst: true,
      readOnly: false,
    });
    expect(prompt).toContain('PowerShell cmdlets');
    expect(prompt).toContain('The selected targets share the windows family.');
    expect(prompt).toContain('Windows has no sudo');
  });

  it('uses vendor guidance for an IOS target', () => {
    const hosts = [host('edge', { platform: 'ios' })];
    const prompt = buildSystemPrompt({
      targetExpression: 'edge',
      targetHosts: ['edge'],
      targets: targetRuntime(hosts),
      planFirst: true,
      readOnly: false,
    });
    expect(prompt).toContain('vendor CLI commands');
    expect(prompt).toContain('Do not attempt configuration mode');
  });

  it('marks an undetected auto host without assuming Linux', () => {
    const hosts = [host('auto-01', { platform: 'auto' })];
    const prompt = buildSystemPrompt({
      targetExpression: 'auto-01',
      targetHosts: ['auto-01'],
      targets: targetRuntime(hosts),
      planFirst: true,
      readOnly: false,
    });
    expect(prompt).toContain('platform=auto shell=auto');
    expect(prompt).toContain('has not been platform-detected');
    expect(prompt).not.toContain('share the linux family');
  });
});
