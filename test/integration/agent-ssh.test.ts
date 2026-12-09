import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { LocalSshd, noPrompts, testAppConfig, testSshConfig } from './fixtures/sshd.js';
import { ConnectionManager } from '../../src/ssh/manager.js';
import { AgentEngine } from '../../src/agent/engine.js';
import { TargetRuntime } from '../../src/core/targetRuntime.js';
import { MockLLMProvider, textResponse, toolResponse } from '../support/mockProvider.js';
import { DEFAULT_RISK_RULES } from '../../src/config/defaults.js';
import { RiskClassifier } from '../../src/safety/risk.js';
import { Redactor } from '../../src/safety/redaction.js';
import { ApprovalManager, AutoApprover } from '../../src/safety/approval.js';
import { AuditLog, tailAuditFile } from '../../src/safety/audit.js';
import { InMemorySudo } from '../../src/safety/sudo.js';
import { ToolExecutor } from '../../src/tools/executor.js';

const sshdAvailable = existsSync('/usr/sbin/sshd') && existsSync('/usr/bin/ssh-keygen');

describe.skipIf(!sshdAvailable)('real SSH + agent loop', () => {
  let fixture: LocalSshd;

  beforeAll(async () => {
    fixture = await LocalSshd.create();
  });

  afterAll(async () => {
    await fixture?.stop();
  });

  it('plans, runs df on two real hosts in parallel, and audits each command', async () => {
    const hosts = [fixture.hostConfig('web-01', { tags: ['web'] }), fixture.hostConfig('web-02', { tags: ['web'] })];
    const manager = new ConnectionManager({
      hosts,
      app: testAppConfig(),
      ssh: testSshConfig(fixture.knownHostsFile),
      prompts: noPrompts,
    });
    await Promise.all(hosts.map((host) => manager.connect(host.name)));
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-agent-ssh-'));
    const redactor = new Redactor();
    const approvals = new ApprovalManager({
      config: { profile: 'build' },
      redactor,
      approver: new AutoApprover(true),
    });
    const audit = new AuditLog({ enabled: true, path: path.join(dir, 'audit.jsonl') }, redactor);
    const classifier = new RiskClassifier(DEFAULT_RISK_RULES);
    const targets = new TargetRuntime({
      hosts,
      status: (host) => manager.status(host),
      connect: (host) => manager.connect(host),
      probe: (host, timeoutMs) => manager.probePlatform(host, timeoutMs),
    });
    const executor = new ToolExecutor({
      sessions: manager,
      classifier,
      approvals,
      audit,
      redactor,
      sudo: new InMemorySudo(async () => 'unused'),
      config: { concurrency: 10, maxOutputBytes: 4096, commandTimeoutMs: 5000, failFast: false },
      targets,
    });
    const provider = new MockLLMProvider((_request, index) => {
      if (index === 0) return toolResponse('propose_plan', { plan: '1. Check disk usage on both web hosts.' });
      if (index === 1) {
        return toolResponse('run_command', {
          hosts: ['web-01', 'web-02'],
          command: 'df -P -h /',
          timeout: 5,
        });
      }
      if (index === 2) return toolResponse('summarize', { findings: 'Disk usage checked on both hosts.' });
      return textResponse('done');
    });
    const agent = new AgentEngine({
      provider,
      executor,
      approvals,
      redactor,
      targets,
      maxToolIterations: 10,
      maxTokens: 4096,
      temperature: 0,
      maxTokensPerTask: 100_000,
      maxCostUsd: 10,
      inputCostPerMTok: 0,
      outputCostPerMTok: 0,
      confirmThreshold: 1,
      confirmMultiHost: true,
      planFirst: true,
      tasksDir: path.join(dir, 'tasks'),
    });
    const task = await agent.runTask({
      prompt: 'check disk usage on the web hosts',
      targetExpression: 'tag:web',
      targetHosts: ['web-01', 'web-02'],
    });
    expect(task.status).toBe('completed');
    expect(task.plan?.status).toBe('approved');
    expect(task.commandResults).toHaveLength(2);
    expect(task.commandResults.every((result) => result.exitCode === 0 && result.stdout.includes('/'))).toBe(true);
    const auditLines: string[] = [];
    for await (const line of tailAuditFile(path.join(dir, 'audit.jsonl'), false)) auditLines.push(line);
    expect(auditLines).toHaveLength(2);
    expect(auditLines.every((line) => line.includes('"risk":"read-only"'))).toBe(true);
    await manager.shutdown();
    await fs.rm(dir, { recursive: true, force: true });
  });
});
