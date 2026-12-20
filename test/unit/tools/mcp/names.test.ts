import { describe, expect, it } from 'vitest';
import {
  assignMcpToolNames,
  MCP_TOOL_NAME_MAX,
  mcpToolKey,
  mcpToolName,
} from '../../../../src/tools/mcp/names.js';

describe('MCP tool names', () => {
  it('namespaces and sanitizes server and tool names', () => {
    expect(mcpToolName('docs', 'search')).toBe('mcp__docs__search');
    expect(mcpToolName('my-server', 'get.page')).toBe('mcp__my_server__get_page');
  });

  it('caps long names with a deterministic hash suffix', () => {
    const long = mcpToolName('server', 'a'.repeat(100));
    expect(long.length).toBeLessThanOrEqual(MCP_TOOL_NAME_MAX);
    expect(long).toBe(mcpToolName('server', 'a'.repeat(100)));
    expect(long).toMatch(/_[0-9a-f]{8}$/);
  });

  it('disambiguates collisions after sanitization', () => {
    const tools = [
      { server: 'a-b', tool: 'go' },
      { server: 'a_b', tool: 'go' },
    ];
    const names = assignMcpToolNames(tools);
    const first = names.get(mcpToolKey('a-b', 'go'))!;
    const second = names.get(mcpToolKey('a_b', 'go'))!;
    expect(first).not.toBe(second);
    expect(first.length).toBeLessThanOrEqual(MCP_TOOL_NAME_MAX);
    expect(second.length).toBeLessThanOrEqual(MCP_TOOL_NAME_MAX);
  });

  it('keeps unambiguous names stable', () => {
    const names = assignMcpToolNames([
      { server: 'docs', tool: 'search' },
      { server: 'docs', tool: 'fetch' },
    ]);
    expect(names.get(mcpToolKey('docs', 'search'))).toBe('mcp__docs__search');
    expect(names.get(mcpToolKey('docs', 'fetch'))).toBe('mcp__docs__fetch');
  });
});
