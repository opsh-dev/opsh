import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configPath } from '../../../src/util/paths.js';
import { removeModelFromConfig } from '../../../src/config/modelConfig.js';

let previousConfigHome: string | undefined;
let root: string;
let cwd: string;

beforeEach(async () => {
  previousConfigHome = process.env.XDG_CONFIG_HOME;
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-model-config-'));
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-model-cwd-'));
  process.env.XDG_CONFIG_HOME = root;
});

afterEach(async () => {
  if (previousConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = previousConfigHome;
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(cwd, { recursive: true, force: true });
});

async function writeConfig(body: string): Promise<void> {
  const file = configPath();
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, body, { mode: 0o600 });
}

describe('configured model removal', () => {
  it('removes an llm.models entry and preserves the rest of the file', async () => {
    await writeConfig(`# keep this comment
llm:
  active: local
  # model list
  models:
    - id: local
      provider: openai-compatible
      model: qwen
    - id: other
      provider: anthropic
      model: claude
  maxTokens: 4096

ui:
  color: true
`);

    const result = await removeModelFromConfig('local', cwd);
    expect(result.removed).toBe(true);
    const body = await fs.readFile(configPath(), 'utf8');
    expect(body).toContain('# keep this comment');
    expect(body).toContain('# model list');
    expect(body).not.toContain('id: local');
    expect(body).toContain('id: other');
    expect(body).toContain('maxTokens: 4096');
    expect((await fs.stat(configPath())).mode & 0o777).toBe(0o600);
  });

  it('reports models defined in a project opsh.yaml without editing it', async () => {
    await writeConfig('llm:\n  models: []\n');
    await fs.writeFile(
      path.join(cwd, 'opsh.yaml'),
      'llm:\n  models:\n    - id: project-model\n      provider: anthropic\n      model: claude\n',
    );
    const result = await removeModelFromConfig('project-model', cwd);
    expect(result).toMatchObject({
      removed: false,
      reason: 'project',
      file: path.join(cwd, 'opsh.yaml'),
    });
  });

  it('reports ids that are not in llm.models', async () => {
    await writeConfig('llm:\n  models:\n    - id: other\n      provider: anthropic\n      model: claude\n');
    expect(await removeModelFromConfig('missing', cwd)).toMatchObject({
      removed: false,
      reason: 'not-found',
    });
  });
});
