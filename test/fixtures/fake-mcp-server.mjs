#!/usr/bin/env node
// Minimal MCP stdio server fixture for opsh tests.
import process from 'node:process';

let buffer = '';
const tools = [
  {
    name: 'echo',
    description: 'Echo text back',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
  },
  {
    name: 'fail',
    description: 'Return an MCP tool error',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'slow',
    description: 'Wait before replying',
    inputSchema: {
      type: 'object',
      properties: { ms: { type: 'number' } },
    },
  },
  {
    name: 'image',
    description: 'Return an image block',
    inputSchema: { type: 'object', properties: {} },
  },
];

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handle(message) {
  if (!message || typeof message !== 'object') return;
  if (message.method === 'notifications/initialized') return;
  if (message.id === undefined) return;
  const id = message.id;
  try {
    if (message.method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: message.params?.protocolVersion ?? '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: 'fake-mcp', version: '1.0.0' },
        },
      });
      return;
    }
    if (message.method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
      return;
    }
    if (message.method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools } });
      return;
    }
    if (message.method === 'tools/call') {
      const name = message.params?.name;
      const args = message.params?.arguments ?? {};
      if (name === 'echo') {
        send({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `echo:${String(args.text ?? '')}` }] },
        });
        return;
      }
      if (name === 'fail') {
        send({
          jsonrpc: '2.0',
          id,
          result: { isError: true, content: [{ type: 'text', text: 'boom token=supersecretvalue' }] },
        });
        return;
      }
      if (name === 'slow') {
        const ms = Number(args.ms ?? 1000);
        setTimeout(() => {
          send({
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: 'slow-done' }] },
          });
        }, ms);
        return;
      }
      if (name === 'image') {
        send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              { type: 'image', data: 'AAAA', mimeType: 'image/png' },
              { type: 'text', text: 'caption' },
            ],
            structuredContent: { ok: true },
          },
        });
        return;
      }
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown tool ${String(name)}` },
      });
      return;
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${String(message.method)}` } });
  } catch (error) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } });
  }
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    try {
      void handle(JSON.parse(line));
    } catch {
      // Ignore malformed input in the fixture.
    }
  }
});
process.stdin.on('end', () => process.exit(0));
process.stderr.write('fake-mcp ready\n');
