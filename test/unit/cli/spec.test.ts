import { describe, expect, it } from 'vitest';
import { auditPath, configDir, sessionsDir } from '../../../src/util/paths.js';
import { COMMAND_SPECS, findCommandSpec, renderHelp } from '../../../src/cli/spec.js';

describe('CLI command specs', () => {
  it('has unique command names and dispatches every spec', () => {
    const names = COMMAND_SPECS.map((spec) => spec.name);
    expect(new Set(names).size).toBe(names.length);
    for (const spec of COMMAND_SPECS) {
      expect(findCommandSpec(spec.name)).toBe(spec);
      expect(spec.usage.length).toBeGreaterThan(0);
    }
    expect(findCommandSpec('missing')).toBeUndefined();
  });

  it('renders help from every command and option spec', () => {
    const help = renderHelp('9.9.9');
    expect(help).toContain('opsh 9.9.9 — Operator Shell');
    expect(help).toContain('opsh --help | --version');
    for (const spec of COMMAND_SPECS) {
      for (const usage of spec.usage) {
        expect(help).toContain(`opsh ${usage.command}`);
        expect(help).toContain(usage.summary);
      }
      for (const group of spec.optionGroups ?? []) {
        expect(help).toContain(`${group.title}:`);
        for (const option of group.options) expect(help).toContain(option.flags);
      }
    }
    expect(help).toContain(`Config: ${configDir()}/config.yaml, hosts.yaml, rules/`);
    expect(help).toContain(`Audit:  ${auditPath()}`);
    expect(help).toContain(`Sessions: ${sessionsDir()}`);
  });
});
