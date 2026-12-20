import { invalidArgumentsMessage, type ToolSpec } from '../registry.js';
import type { McpToolDescriptor } from './manager.js';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function inputSchema(tool: McpToolDescriptor): ToolSpec['definition']['input_schema'] {
  const raw = tool.inputSchema;
  const properties =
    raw.properties && isObject(raw.properties)
      ? (raw.properties as Record<string, unknown>)
      : {};
  const required = Array.isArray(raw.required)
    ? raw.required.filter((value): value is string => typeof value === 'string')
    : undefined;
  const additionalProperties =
    typeof raw.additionalProperties === 'boolean' ? raw.additionalProperties : undefined;
  return {
    type: 'object',
    properties,
    ...(required && required.length > 0 ? { required } : {}),
    ...(additionalProperties !== undefined ? { additionalProperties } : {}),
  };
}

/** Build dynamic model tools for connected MCP server tools. */
export function createMcpToolSpecs(tools: readonly McpToolDescriptor[]): ToolSpec[] {
  return tools.map((tool) => {
    const detail = `${tool.server}/${tool.tool}`;
    const risk = tool.readOnly ? 'read-only' : 'modifying';
    const description = [
      tool.description || `MCP tool "${tool.tool}" from server "${tool.server}".`,
      '',
      `MCP server: ${tool.server}; tool: ${tool.tool}. ${
        tool.readOnly
          ? 'The operator marked this tool read-only.'
          : 'This tool requires operator approval before each call.'
      }`,
    ].join('\n');
    return {
      name: tool.modelName,
      label: 'mcp',
      count: tool.readOnly ? 'reads' : 'other',
      start: () => ({ risk, detail, verb: 'call' }),
      description,
      definition: {
        name: tool.modelName,
        description,
        input_schema: inputSchema(tool),
      },
      availableInPlan: tool.readOnly,
      blockedInPlan: !tool.readOnly,
      parallelSafe: false,
      requires: 'any',
      parse(value) {
        if (!isObject(value)) {
          return {
            ok: false,
            message: invalidArgumentsMessage(tool.modelName, [{ path: [], message: 'must be an object' }], value),
          };
        }
        return { ok: true, input: value };
      },
      handler: (executor, input, context) => executor.mcpTool(tool, input, context),
    };
  });
}
