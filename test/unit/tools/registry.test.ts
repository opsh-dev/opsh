import { describe, expect, it } from 'vitest';
import {
  isParallelTool,
  toolSpec,
  toolCountKey,
  toolLabel,
  toolsForMode,
  toolStartInfo,
} from '../../../src/tools/registry.js';

describe('tool registry', () => {
  it('builds strict model schemas and requires an explicit scope', () => {
    const definition = toolSpec('read_file')!.definition;
    expect(definition.input_schema.type).toBe('object');
    expect(definition.input_schema.additionalProperties).toBe(false);
    expect(definition.input_schema.required).toEqual(expect.arrayContaining(['scope', 'path']));
    expect(definition.input_schema.properties.path).toMatchObject({ type: 'string' });
    expect(definition.input_schema.properties.max_bytes).toMatchObject({ type: 'number' });
  });

  it('accepts omitted scope at runtime for older callers', () => {
    const parsed = toolSpec('run_command')!.parse({ hosts: ['web-01'], command: 'uptime' });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.input).toMatchObject({ hosts: ['web-01'], command: 'uptime' });
  });

  it('advertises only the file modes write_file accepts', () => {
    const spec = toolSpec('write_file')!;
    const input = { scope: 'local', path: 'run.sh', content: 'x' };
    expect(spec.definition.input_schema.properties.mode).toMatchObject({ maximum: 0o777 });
    expect(spec.parse({ ...input, mode: 0o755 }).ok).toBe(true);
    expect(spec.parse({ ...input, mode: 0o4755 }).ok).toBe(false);
  });

  it('rejects invalid arguments with a repair message', () => {
    const missing = toolSpec('read_file')!.parse({ scope: 'local' });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.message).toContain('Invalid arguments for tool "read_file"');
      expect(missing.message).toContain('path');
      expect(missing.message).toContain('Update the arguments and call the tool again.');
    }

    const extra = toolSpec('run_command')!.parse({
      scope: 'remote',
      hosts: ['web-01'],
      command: 'uptime',
      unexpected: true,
    });
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.message).toContain('unexpected');
  });

  it('keeps tool metadata in the registry', () => {
    expect(isParallelTool('read_file')).toBe(true);
    expect(isParallelTool('grep')).toBe(true);
    expect(isParallelTool('run_command')).toBe(false);
  });

  it('describes a call for the transcript', () => {
    expect(toolStartInfo('read_file', { path: ' /etc/hosts ' })).toEqual({
      summary: 'read-only: read /etc/hosts',
      label: 'read /etc/hosts',
      detail: '/etc/hosts',
      risk: 'read-only',
    });
    expect(toolStartInfo('run_command', { command: 'df -h' }, 'read-only').summary).toBe(
      'read-only: df -h',
    );
    expect(toolStartInfo('move_file', { from: 'a', to: 'b' }).detail).toBe('a -> b');
    expect(toolStartInfo('unknown_tool', {})).toMatchObject({ summary: 'unknown_tool' });
    expect(toolLabel('unknown_tool')).toBe('unknown_tool');
    expect(toolCountKey('unknown_tool')).toBe('other');
  });

  it('defines every tool once with a consistent model schema', () => {
    const names = toolsForMode(false, true, true).map((tool) => tool.name);
    expect(names).toHaveLength(23);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      const spec = toolSpec(name);
      expect(spec?.definition.name).toBe(name);
      expect(spec?.definition.input_schema.type).toBe('object');
      expect(spec?.definition.input_schema.additionalProperties).toBe(false);
      const required = spec?.definition.input_schema.required ?? [];
      for (const property of required) {
        expect(spec?.definition.input_schema.properties).toHaveProperty(property);
      }
      if (spec?.definition.input_schema.properties.scope) {
        expect(required).toContain('scope');
      }
    }
  });

  it('filters tools by plan mode, workspace, and targets', () => {
    const names = (readOnly: boolean, workspace: boolean, targets: boolean): string[] =>
      toolsForMode(readOnly, workspace, targets).map((tool) => tool.name);

    expect(names(false, false, false)).toEqual([]);

    const plan = names(true, true, true);
    expect(plan).toEqual(expect.arrayContaining(['run_command', 'read_file', 'glob', 'grep', 'ask_user']));
    for (const name of ['write_file', 'edit_file', 'mkdir', 'propose_plan', 'upload_file']) {
      expect(plan).not.toContain(name);
    }

    const local = names(false, true, false);
    expect(local).toEqual(expect.arrayContaining(['write_file', 'read_file', 'run_command']));
    expect(local).not.toContain('upload_file');
    expect(local).not.toContain('download_file');

    const remote = names(false, false, true);
    expect(remote).toEqual(expect.arrayContaining(['write_file', 'run_command']));
    expect(remote).not.toContain('upload_file');
    expect(remote).not.toContain('download_file');

    expect(names(false, true, true)).not.toContain('use_skill');
    const withSkills = toolsForMode(false, true, true, true).map((tool) => tool.name);
    expect(withSkills).toContain('use_skill');
    expect(toolsForMode(true, true, true, true).map((tool) => tool.name)).toContain('use_skill');
  });
});
