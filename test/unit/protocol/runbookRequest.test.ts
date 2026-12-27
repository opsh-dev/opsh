import { expect, it } from 'vitest';
import { parseRunbook } from '../../../src/agent/runbooks.js';
import { runRequestSchema } from '../../../src/protocol/schema.js';

it('accepts a runbook that came from a package', () => {
  const runbook = parseRunbook(
    { version: 2, steps: [{ name: 'a', command: 'id' }] },
    { id: 'deploy', path: '/tmp/deploy.yaml', source: 'user', packageName: 'ops-pack' },
  );
  const parsed = runRequestSchema.safeParse({
    kind: 'runbook',
    cwd: '/tmp',
    targetExpression: 'a',
    targetHosts: ['a'],
    mode: 'build',
    approvals: { kind: 'interactive' },
    variables: {},
    runbook,
  });
  expect(parsed.success).toBe(true);
});
