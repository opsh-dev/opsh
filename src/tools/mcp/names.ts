import { createHash } from 'node:crypto';

/** Maximum provider-safe model tool name length. */
export const MCP_TOOL_NAME_MAX = 64;

function hash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 8);
}

export function sanitizeMcpIdentifier(value: string): string {
  return value.replace(/[^A-Za-z0-9_]/g, '_');
}

/** Base model-facing name for one MCP tool, without collision disambiguation. */
export function mcpToolName(server: string, tool: string): string {
  const raw = `mcp__${sanitizeMcpIdentifier(server)}__${sanitizeMcpIdentifier(tool)}`;
  if (raw.length <= MCP_TOOL_NAME_MAX) return raw;
  const suffix = hash(`${server}\0${tool}`);
  return `${raw.slice(0, MCP_TOOL_NAME_MAX - suffix.length - 1)}_${suffix}`;
}

export interface McpToolReference {
  server: string;
  tool: string;
}

/**
 * Assign unique model-facing names to a set of MCP tools. Collisions after
 * sanitization or truncation get a deterministic hash suffix so two different
 * tools never share one model-facing name.
 */
export function assignMcpToolNames(tools: readonly McpToolReference[]): Map<string, string> {
  const keyOf = (entry: McpToolReference): string => `${entry.server}\0${entry.tool}`;
  const baseNames = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const entry of tools) {
    const key = keyOf(entry);
    const base = mcpToolName(entry.server, entry.tool);
    baseNames.set(key, base);
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  const assigned = new Map<string, string>();
  const used = new Set<string>();
  for (const entry of tools) {
    const key = keyOf(entry);
    const base = baseNames.get(key)!;
    let name = base;
    if ((counts.get(base) ?? 0) > 1 || used.has(name)) {
      const suffix = hash(key);
      name = `${base.slice(0, MCP_TOOL_NAME_MAX - suffix.length - 1)}_${suffix}`;
      let counter = 1;
      while (used.has(name)) {
        const tagged = `${suffix}_${counter++}`;
        name = `${base.slice(0, MCP_TOOL_NAME_MAX - tagged.length - 1)}_${tagged}`;
      }
    }
    used.add(name);
    assigned.set(key, name);
  }
  return assigned;
}

export function mcpToolKey(server: string, tool: string): string {
  return `${server}\0${tool}`;
}
