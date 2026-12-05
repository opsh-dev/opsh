import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hasInstallerBlock, removeInstallerBlock, uninstall } from '../../../src/cli/uninstall.js';

const created: string[] = [];

async function tempDir(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-uninstall-test-'));
  created.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(created.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe('installer block removal', () => {
  const block = [
    '# >>> opsh installer >>>',
    'case ":$PATH:" in',
    '  *) export PATH="/home/me/.local/bin:$PATH" ;;',
    'esac',
    '# <<< opsh installer <<<',
  ].join('\n');

  it('removes the block and keeps surrounding content', () => {
    const content = `before\n\n${block}\n\nafter\n`;
    expect(removeInstallerBlock(content)).toBe('before\n\nafter\n');
  });

  it('removes CRLF blocks and multiple blocks', () => {
    const crlf = block.replace(/\n/g, '\r\n');
    const content = `a\r\n\r\n${crlf}\r\nb\r\n\r\n${crlf}\r\n`;
    expect(removeInstallerBlock(content)).toBe('a\r\nb\r\n');
  });

  it('leaves files without the block untouched', () => {
    const content = 'export PATH="/usr/bin:$PATH"\n';
    expect(removeInstallerBlock(content)).toBe(content);
    expect(hasInstallerBlock(content)).toBe(false);
    expect(hasInstallerBlock(block)).toBe(true);
  });
});

interface Fixture {
  home: string;
  config: string;
  data: string;
  cache: string;
  bin: string;
  bashrc: string;
}

async function fixture(): Promise<Fixture> {
  const root = await tempDir();
  const home = path.join(root, 'home');
  const config = path.join(root, 'config', 'opsh');
  const data = path.join(root, 'data', 'opsh');
  const cache = path.join(root, 'cache', 'opsh');
  const bin = path.join(root, 'bin', 'opsh');
  const bashrc = path.join(home, '.bashrc');

  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(config, { recursive: true });
  await fs.mkdir(data, { recursive: true });
  await fs.mkdir(cache, { recursive: true });
  await fs.mkdir(path.dirname(bin), { recursive: true });
  await fs.writeFile(path.join(config, 'config.yaml'), 'llm: {}\n');
  await fs.writeFile(path.join(data, 'audit.jsonl'), '{}\n');
  await fs.writeFile(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await fs.writeFile(
    bashrc,
    [
      '# existing',
      '',
      '# >>> opsh installer >>>',
      'case ":$PATH:" in',
      '  *) export PATH="/home/me/.local/bin:$PATH" ;;',
      'esac',
      '# <<< opsh installer <<<',
      '',
      'after',
      '',
    ].join('\n'),
  );

  return { home, config, data, cache, bin, bashrc };
}

function options(target: Fixture) {
  return {
    execPath: target.bin,
    platform: 'linux',
    homeDir: target.home,
    configDir: target.config,
    dataDir: target.data,
    cacheDir: target.cache,
    profiles: [target.bashrc],
    log: () => {},
  };
}

describe('opsh uninstall', () => {
  it('removes the binary and PATH block but keeps user data by default', async () => {
    const target = await fixture();
    const result = await uninstall({ ...options(target), yes: true });

    expect(result.removed).toBe(true);
    expect(existsSync(target.bin)).toBe(false);
    expect(await fs.readFile(target.bashrc, 'utf8')).not.toContain('>>> opsh installer >>>');
    expect(await fs.readFile(target.bashrc, 'utf8')).toContain('# existing');
    expect(existsSync(target.config)).toBe(true);
    expect(existsSync(target.data)).toBe(true);
    expect(existsSync(target.cache)).toBe(true);
  });

  it('--purge removes configuration, data, and cache', async () => {
    const target = await fixture();
    await uninstall({ ...options(target), purge: true, yes: true });

    expect(existsSync(target.bin)).toBe(false);
    expect(existsSync(target.config)).toBe(false);
    expect(existsSync(target.data)).toBe(false);
    expect(existsSync(target.cache)).toBe(false);
  });

  it('--dry-run changes nothing', async () => {
    const target = await fixture();
    const before = await fs.readFile(target.bashrc, 'utf8');
    const result = await uninstall({ ...options(target), purge: true, dryRun: true });

    expect(result.removed).toBe(false);
    expect(existsSync(target.bin)).toBe(true);
    expect(await fs.readFile(target.bashrc, 'utf8')).toBe(before);
    expect(existsSync(target.config)).toBe(true);
  });

  it('requires --yes for --purge without a terminal', async () => {
    const target = await fixture();
    const original = process.stdin.isTTY;
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
    try {
      await expect(uninstall({ ...options(target), purge: true })).rejects.toThrow(/--yes/);
      expect(existsSync(target.bin)).toBe(true);
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: original, configurable: true });
    }
  });

  it('uses npm for a non-standalone install', async () => {
    const target = await fixture();
    let npmCalled = false;
    const result = await uninstall({
      execPath: '/usr/bin/node',
      platform: 'linux',
      homeDir: target.home,
      configDir: target.config,
      dataDir: target.data,
      cacheDir: target.cache,
      profiles: [],
      log: () => {},
      runNpm: async () => {
        npmCalled = true;
      },
    });

    expect(npmCalled).toBe(true);
    expect(result.removed).toBe(true);
    expect(existsSync(target.bin)).toBe(true);
  });

  it('refuses to modify package-manager installs', async () => {
    const target = await fixture();
    await expect(
      uninstall({
        ...options(target),
        execPath: '/opt/homebrew/Cellar/opsh/0.1.0/bin/opsh',
        log: () => {},
      }),
    ).rejects.toThrow(/package manager/);
  });
});
