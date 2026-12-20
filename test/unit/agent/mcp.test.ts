import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentEngine } from '../../../src/agent/engine.js';
import { DEFAULT_RISK_RULES } from '../../../src/config/defaults.js';
import type { McpServerConfig } from '../../../src/config/mcp.js';
import type { ApprovalMode } from '../../../src/config/types.js';
import { Workspace } from '../../../src/core/workspace.js';
import type { ApprovalDecision, ApprovalRequest, Approver, ConnectionStatus, ExecOptions, ExecResult } from '../../../src/core/types.js';
import { ApprovalManager } from '../../../src/safety/approval.js';
import { AuditLog } from '../../../src/safety/audit.js';
import { Redactor } from '../../../src/safety/redaction.js';
import { RiskClassifier } from '../../../src/safety/risk.js';
import { InMemorySudo } from '../../../src/safety/sudo.js';
import { ToolExecutor } from '../../../src/tools/executor.js';
import { McpManager } from '../../../src/tools/mcp/manager.js';
import { MockLLMProvider, textResponse, toolResponse } from '../../support/mockProvider.js';
import { targetRuntime } from '../../support/targets.js';

const fixture = fileURLToPath(new URL('../../fixtures/fake-mcp-server.mjs', import.meta.url));

class NoSessions {
  status(): ConnectionStatus {
    return 'disconnected';
  }
  async exec(_host: string, _command: string, _options: ExecOptions): Promise<ExecResult> {
    throw new Error('unexpected ssh exec');
  }
  async readFile(): Promise<{ content: string; truncated: boolean; size: number }> {
    return { content: '', truncated: false, size: 0 };
  }
  async writeFile(): Promise<void> {}
  async writeFileAtomic(): Promise<Record<string, never>> {
    return {};
  }
}

class RecordingApprover implements Approver {
  requests: ApprovalRequest[] = [];
  constructor(private readonly decision: ApprovalDecision = { approved: true, source: 'user' }) {}
  async requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    this.requests.push(request);
    return this.decision;
  }
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function setup(options: {
  mode?: ApprovalMode;
  readOnlyTools?: string[];
  approver?: Approver;
  responses: Array<ReturnType<typeof textResponse>>;
  mcp?: boolean;
}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-agent-mcp-'));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  const workspaceDir = path.join(dir, 'workspace');
  await fs.mkdir(workspaceDir, { recursive: true });
  const redactor = new Redactor();
  const approver = options.approver ?? new RecordingApprover();
  const approvals = new ApprovalManager({
    config: { profile: options.mode ?? 'build' },
    redactor,
    approver,
  });
  const audit = new AuditLog({ enabled: true, path: path.join(dir, 'audit.jsonl') }, redactor);
  const serverConfig: McpServerConfig = {
    name: 'fake',
    source: 'user',
    enabled: true,
    timeoutMs: 2_000,
    readOnlyTools: options.readOnlyTools ?? [],
    transport: 'stdio',
    command: process.execPath,
    args: [fixture],
    env: {},
  };
  const mcp = options.mcp === false
    ? undefined
    : new McpManager({ servers: [serverConfig], workspaceRoot: workspaceDir, redactor });
  if (mcp) cleanups.push(() => mcp.close());
  const executor = new ToolExecutor({
    sessions: new NoSessions(),
    classifier: new RiskClassifier(DEFAULT_RISK_RULES),
    approvals,
    audit,
    redactor,
    sudo: new InMemorySudo(async () => ''),
    config: { concurrency: 2, maxOutputBytes: 4096, commandTimeoutMs: 5000, failFast: false },
    targets: targetRuntime([]),
    ...(mcp ? { mcp } : {}),
  });
  const provider = new MockLLMProvider((_request, callIndex) => {
    const response = options.responses[callIndex];
    if (response) return response;
    return textResponse('done');
  });
  const engine = new AgentEngine({
    provider,
    executor,
    approvals,
    redactor,
    targets: targetRuntime([]),
    maxToolIterations: 10,
    maxTokens: 4096,
    temperature: 0,
    maxCostUsd: 10,
    inputCostPerMTok: 0,
    outputCostPerMTok: 0,
    cacheReadCostPerMTok: 0,
    cacheWriteCostPerMTok: 0,
    tasksDir: path.join(dir, 'tasks'),
    userConfigDir: path.join(dir, 'config'),
    ...(mcp ? { mcp } : {}),
  });
  const workspace = new Workspace(workspaceDir);
  return { dir, engine, provider, approver, audit, redactor, mcp, workspace };
}

describe('agent MCP tool integration', () => {
  it('executes a read-only MCP tool, redacts output, and audits the call', async () => {
    const approver = new RecordingApprover();
    const result = await setup({
      readOnlyTools: ['echo'],
      approver,
      responses: [toolResponse('mcp__fake__echo', { text: 'password=hunter2' }), textResponse('finished')],
    });
    const task = await result.engine.runTask({
      prompt: 'echo through mcp',
      targetExpression: '',
      targetHosts: [],
      workspace: result.workspace,
    });
    expect(task.status).toBe('completed');
    expect(approver.requests).toHaveLength(0);
    expect(result.provider.requests[0]?.tools.map((tool) => tool.name)).toContain('mcp__fake__echo');
    expect(result.provider.requests[0]?.system).toContain('MCP TOOLS');
    expect(result.provider.requests[0]?.system).toContain('mcp__fake__echo');
    const toolResult = JSON.stringify(result.provider.requests[1]?.messages);
    expect(toolResult).toContain('echo:[REDACTED]');
    expect(toolResult).not.toContain('hunter2');
    const entries = (await fs.readFile(path.join(result.dir, 'audit.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'mcp',
      host: 'mcp:fake',
      decision: 'allow',
      risk: 'read-only',
      approvalSource: 'auto',
      policyRule: 'read.allow',
    });
    expect(String(entries[0]?.command)).toContain('mcp fake/echo');
    expect(String(entries[0]?.command)).not.toContain('hunter2');
  });

  it('asks before a modifying MCP tool and records the approval', async () => {
    const approver = new RecordingApprover();
    const result = await setup({
      readOnlyTools: [],
      approver,
      responses: [toolResponse('mcp__fake__echo', { text: 'hello' }), textResponse('finished')],
    });
    const task = await result.engine.runTask({
      prompt: 'echo through mcp',
      targetExpression: '',
      targetHosts: [],
      workspace: result.workspace,
    });
    expect(task.status).toBe('completed');
    expect(approver.requests).toHaveLength(1);
    expect(approver.requests[0]?.kind).toBe('mcp');
    expect(approver.requests[0]?.kind === 'mcp' ? approver.requests[0]?.risk : undefined).toBe('modifying');
    const entries = (await fs.readFile(path.join(result.dir, 'audit.jsonl'), 'utf8')).trim();
    expect(entries).toContain('"approvalSource":"user"');
    expect(entries).toContain('"policyRule":"mcp.ask"');
  });

  it('blocks a denied modifying MCP call and never reaches the server', async () => {
    const approver = new RecordingApprover({ approved: false, source: 'user' });
    const result = await setup({
      readOnlyTools: [],
      approver,
      responses: [toolResponse('mcp__fake__echo', { text: 'secret' }), textResponse('finished')],
    });
    const task = await result.engine.runTask({
      prompt: 'echo through mcp',
      targetExpression: '',
      targetHosts: [],
      workspace: result.workspace,
    });
    expect(task.status).toBe('completed');
    expect(approver.requests).toHaveLength(1);
    const toolResult = JSON.stringify(result.provider.requests[1]?.messages);
    expect(toolResult).toContain('denied');
    expect(toolResult).not.toContain('echo:secret');
    const entries = (await fs.readFile(path.join(result.dir, 'audit.jsonl'), 'utf8')).trim();
    expect(entries).toContain('"decision":"deny"');
  });

  it('hides and blocks modifying MCP tools in plan mode but allows read-only ones', async () => {
    const approver = new RecordingApprover();
    const result = await setup({
      mode: 'plan',
      readOnlyTools: ['echo'],
      approver,
      responses: [
        toolResponse('mcp__fake__fail', {}),
        textResponse('finished'),
      ],
    });
    const task = await result.engine.runTask({
      prompt: 'try a modifying mcp tool in plan',
      targetExpression: '',
      targetHosts: [],
      workspace: result.workspace,
    });
    expect(task.status).toBe('completed');
    const toolNames = result.provider.requests[0]?.tools.map((tool) => tool.name) ?? [];
    expect(toolNames).toContain('mcp__fake__echo');
    expect(toolNames).not.toContain('mcp__fake__fail');
    const toolResult = JSON.stringify(result.provider.requests[1]?.messages);
    expect(toolResult).toContain('plan mode');
    expect(approver.requests).toHaveLength(0);
  });

  it('passes MCP tool failures back to the model with redaction', async () => {
    const result = await setup({
      readOnlyTools: ['fail'],
      responses: [toolResponse('mcp__fake__fail', {}), textResponse('finished')],
    });
    const task = await result.engine.runTask({
      prompt: 'call failing mcp tool',
      targetExpression: '',
      targetHosts: [],
      workspace: result.workspace,
    });
    expect(task.status).toBe('completed');
    const toolResult = JSON.stringify(result.provider.requests[1]?.messages);
    expect(toolResult).toContain('boom');
    expect(toolResult).not.toContain('supersecretvalue');
  });

  it('reports unavailable MCP servers as a task notice without failing the task', async () => {
    const result = await setup({
      mcp: true,
      responses: [textResponse('finished')],
    });
    // Replace the manager with one whose server binary cannot start.
    const broken = new McpManager({
      servers: [{
        name: 'broken',
        source: 'user',
        enabled: true,
        timeoutMs: 200,
        readOnlyTools: [],
        transport: 'stdio',
        command: '/definitely/missing/mcp-server',
        args: [],
        env: {},
      }],
    });
    cleanups.push(() => broken.close());
    const engine = new AgentEngine({ ...result.engine.options, mcp: broken });
    const events: unknown[] = [];
    const task = await engine.runTask({
      prompt: 'hello',
      targetExpression: '',
      targetHosts: [],
      workspace: result.workspace,
      onEvent: (event) => events.push(event),
    });
    expect(task.status).toBe('completed');
    expect(
      events.some(
        (event) =>
          typeof event === 'object' &&
          event !== null &&
          (event as { type?: string; message?: string }).type === 'notice' &&
          (event as { message?: string }).message?.includes('MCP server "broken" unavailable'),
      ),
    ).toBe(true);
  });
});
