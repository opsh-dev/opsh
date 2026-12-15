import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import {
  assetName,
  checkForUpdate,
  compareVersions,
  detectTarget,
  isManagedInstall,
  isStandaloneInstall,
  latestAssetUrl,
  latestTagFromLocation,
  normalizeVersion,
  parseChecksums,
  releaseAssetUrl,
  upgrade,
  type UpgradeOptions,
  type UpgradeProgress,
} from '../../../src/update/upgrade.js';

const created: string[] = [];

async function tempDir(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-upgrade-test-'));
  created.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(created.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe('upgrade target selection', () => {
  it('maps node platform names to release asset names', () => {
    expect(detectTarget('linux', 'x64', 'glibc')).toEqual({ os: 'linux', arch: 'x64' });
    expect(detectTarget('darwin', 'arm64', 'glibc')).toEqual({ os: 'darwin', arch: 'arm64' });
    expect(detectTarget('win32', 'x64', 'glibc')).toEqual({ os: 'windows', arch: 'x64' });
    expect(assetName({ os: 'windows', arch: 'x64' })).toBe('opsh-windows-x64.gz');
  });

  it('selects the musl asset on musl Linux', () => {
    const target = detectTarget('linux', 'arm64', 'musl');
    expect(target).toEqual({ os: 'linux', arch: 'arm64', libc: 'musl' });
    expect(assetName(target)).toBe('opsh-linux-arm64-musl.gz');
    expect(assetName({ os: 'linux', arch: 'x64', libc: 'glibc' })).toBe('opsh-linux-x64.gz');
    // libc only applies to Linux.
    expect(assetName({ os: 'darwin', arch: 'x64', libc: 'musl' })).toBe('opsh-darwin-x64.gz');
  });

  it('rejects platforms without prebuilt binaries', () => {
    expect(() => detectTarget('freebsd', 'x64')).toThrow(/prebuilt binaries/);
    expect(() => detectTarget('linux', 'ia32')).toThrow(/ia32/);
  });

  it('builds release download urls', () => {
    expect(latestAssetUrl('opsh-linux-x64.gz')).toBe(
      'https://github.com/opsh-dev/opsh/releases/latest/download/opsh-linux-x64.gz',
    );
    expect(releaseAssetUrl('v0.2.0', 'SHA256SUMS')).toBe(
      'https://github.com/opsh-dev/opsh/releases/download/v0.2.0/SHA256SUMS',
    );
  });
});

describe('upgrade version handling', () => {
  it('strips a leading v', () => {
    expect(normalizeVersion('v0.2.0')).toBe('0.2.0');
  });

  it('compares releases and prereleases', () => {
    expect(compareVersions('0.2.0', '0.1.0')).toBe(1);
    expect(compareVersions('0.1.0', '0.1.0')).toBe(0);
    expect(compareVersions('0.1.1', '0.2.0')).toBe(-1);
    expect(compareVersions('0.2.0', '0.2.0-beta.1')).toBe(1);
    expect(compareVersions('0.2.0-beta.1', '0.2.0')).toBe(-1);
  });

  it('reads the tag from a redirect location', () => {
    expect(latestTagFromLocation('https://github.com/opsh-dev/opsh/releases/tag/v0.2.0')).toBe('v0.2.0');
    expect(latestTagFromLocation('https://github.com/opsh-dev/opsh/releases/tag/v0.2.0?x=1')).toBe('v0.2.0');
    expect(latestTagFromLocation('https://github.com/opsh-dev/opsh/releases/latest')).toBeUndefined();
  });

  it('parses SHA256SUMS entries with and without a binary marker', () => {
    const hash = 'a'.repeat(64);
    const checksums = parseChecksums(`${hash}  opsh-linux-x64.gz\n${'b'.repeat(64)} *opsh-darwin-arm64.gz\n`);
    expect(checksums.get('opsh-linux-x64.gz')).toBe(hash);
    expect(checksums.get('opsh-darwin-arm64.gz')).toBe('b'.repeat(64));
  });

  it('detects standalone and package-manager installs', () => {
    expect(isStandaloneInstall('/home/user/.local/bin/opsh')).toBe(true);
    expect(isStandaloneInstall('C:\\Users\\me\\.local\\bin\\opsh.exe')).toBe(true);
    expect(isStandaloneInstall('/usr/bin/node')).toBe(false);
    expect(isManagedInstall('/opt/homebrew/Cellar/opsh/0.1.0/bin/opsh')).toBe(true);
    expect(isManagedInstall('C:\\Users\\me\\scoop\\apps\\opsh\\opsh.exe')).toBe(true);
    expect(isManagedInstall('/home/user/.local/bin/opsh')).toBe(false);
  });

  it('checks the latest release without touching the binary', async () => {
    const fetchImpl = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://github.com/opsh-dev/opsh/releases/tag/v0.2.0' },
      })) as unknown as typeof fetch;

    await expect(checkForUpdate('0.1.9', { fetchImpl })).resolves.toEqual({
      current: '0.1.9',
      latest: '0.2.0',
      outdated: true,
      tag: 'v0.2.0',
    });
    await expect(checkForUpdate('0.2.0', { fetchImpl })).resolves.toMatchObject({
      outdated: false,
      latest: '0.2.0',
    });
  });
});

describe('upgrade install', () => {
  const tag = 'v0.2.0';
  const asset = 'opsh-linux-x64.gz';

  function binaryScript(version: string): string {
    return `#!/bin/sh\nif [ "$1" = "--version" ]; then printf 'opsh ${version}\\n'; fi\nexit 0\n`;
  }

  function fakeFetch(files: Record<string, Response | (() => Response)>): typeof fetch {
    return (async (input: string | URL | Request) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const entry = files[url];
      if (!entry) throw new Error(`unexpected request: ${url}`);
      return typeof entry === 'function' ? entry() : entry;
    }) as unknown as typeof fetch;
  }

  function redirect(): Response {
    return new Response(null, {
      status: 302,
      headers: { location: `https://github.com/opsh-dev/opsh/releases/tag/${tag}` },
    });
  }

  function downloadUrl(file: string): string {
    return releaseAssetUrl(tag, file);
  }

  async function setup(binary: string): Promise<string> {
    const directory = await tempDir();
    const execPath = path.join(directory, 'opsh');
    await fs.writeFile(execPath, binary, { mode: 0o755 });
    return execPath;
  }

  function baseOptions(execPath: string, fetchImpl: typeof fetch): UpgradeOptions {
    return {
      currentVersion: '0.1.0',
      execPath,
      platform: 'linux',
      arch: 'x64',
      libc: 'glibc',
      fetchImpl,
      log: () => {},
    };
  }

  it('replaces the binary after verifying the checksum', async () => {
    const execPath = await setup(binaryScript('0.1.0'));
    const compressed = gzipSync(binaryScript('0.2.0'));
    const hash = createHash('sha256').update(compressed).digest('hex');

    const fetchImpl = fakeFetch({
      'https://github.com/opsh-dev/opsh/releases/latest': redirect,
      [downloadUrl(asset)]: () => new Response(new Uint8Array(compressed)),
      [downloadUrl('SHA256SUMS')]: () => new Response(`${hash}  ${asset}\n`),
    });

    const result = await upgrade(baseOptions(execPath, fetchImpl));
    expect(result).toMatchObject({ current: '0.1.0', latest: '0.2.0', outdated: true, updated: true });
    expect(await fs.readFile(execPath, 'utf8')).toContain('opsh 0.2.0');
    const leftovers = (await fs.readdir(path.dirname(execPath))).filter((name) => name.startsWith('.opsh-'));
    expect(leftovers).toEqual([]);
  });

  it('downloads the musl asset on musl Linux', async () => {
    const execPath = await setup(binaryScript('0.1.0'));
    const compressed = gzipSync(binaryScript('0.2.0'));
    const hash = createHash('sha256').update(compressed).digest('hex');
    const muslAsset = 'opsh-linux-x64-musl.gz';
    const fetchImpl = fakeFetch({
      'https://github.com/opsh-dev/opsh/releases/latest': redirect,
      [downloadUrl(muslAsset)]: () => new Response(new Uint8Array(compressed)),
      [downloadUrl('SHA256SUMS')]: () => new Response(`${hash}  ${muslAsset}\n`),
    });

    const result = await upgrade({ ...baseOptions(execPath, fetchImpl), libc: 'musl' });
    expect(result).toMatchObject({ outdated: true, updated: true });
    expect(await fs.readFile(execPath, 'utf8')).toContain('opsh 0.2.0');
  });

  it('restores the old binary when the new one fails its smoke test', async () => {
    const execPath = await setup(binaryScript('0.1.0'));
    const compressed = gzipSync(binaryScript('9.9.9'));
    const hash = createHash('sha256').update(compressed).digest('hex');
    const fetchImpl = fakeFetch({
      'https://github.com/opsh-dev/opsh/releases/latest': redirect,
      [downloadUrl(asset)]: () => new Response(new Uint8Array(compressed)),
      [downloadUrl('SHA256SUMS')]: () => new Response(`${hash}  ${asset}\n`),
    });

    await expect(upgrade(baseOptions(execPath, fetchImpl))).rejects.toThrow(/failed to start/);
    expect(await fs.readFile(execPath, 'utf8')).toContain('opsh 0.1.0');
  });

  it('leaves the binary untouched when the checksum does not match', async () => {
    const execPath = await setup(binaryScript('0.1.0'));
    const compressed = gzipSync(binaryScript('0.2.0'));
    const fetchImpl = fakeFetch({
      'https://github.com/opsh-dev/opsh/releases/latest': redirect,
      [downloadUrl(asset)]: () => new Response(new Uint8Array(compressed)),
      [downloadUrl('SHA256SUMS')]: () => new Response(`${'0'.repeat(64)}  ${asset}\n`),
    });

    await expect(upgrade(baseOptions(execPath, fetchImpl))).rejects.toThrow(/checksum mismatch/);
    expect(await fs.readFile(execPath, 'utf8')).toContain('opsh 0.1.0');
    const leftovers = (await fs.readdir(path.dirname(execPath))).filter((name) => name.startsWith('.opsh-'));
    expect(leftovers).toEqual([]);
  });

  it('reports install stages and downloaded bytes', async () => {
    const execPath = await setup(binaryScript('0.1.0'));
    const compressed = gzipSync(binaryScript('0.2.0'));
    const hash = createHash('sha256').update(compressed).digest('hex');
    const fetchImpl = fakeFetch({
      'https://github.com/opsh-dev/opsh/releases/latest': redirect,
      [downloadUrl(asset)]: () =>
        new Response(new Uint8Array(compressed), {
          headers: { 'content-length': String(compressed.length) },
        }),
      [downloadUrl('SHA256SUMS')]: () => new Response(`${hash}  ${asset}\n`),
    });

    const events: UpgradeProgress[] = [];
    await upgrade({
      ...baseOptions(execPath, fetchImpl),
      onProgress: (event) => events.push(event),
    });

    const stages = events.map((event) => event.stage);
    expect(stages[0]).toBe('check');
    expect(stages).toContain('download');
    expect(stages).toContain('verify');
    expect(stages).toContain('unpack');
    expect(stages).toContain('replace');
    expect(stages).toContain('validate');
    const downloads = events.filter((event) => event.stage === 'download');
    expect(downloads.at(-1)).toMatchObject({
      received: compressed.length,
      total: compressed.length,
    });
    expect(
      downloads
        .filter((event) => event.received !== undefined)
        .every((event) => event.total === compressed.length),
    ).toBe(true);
  });

  it('reports an available update without downloading in check mode', async () => {
    const execPath = await setup(binaryScript('0.1.0'));
    const fetchImpl = fakeFetch({
      'https://github.com/opsh-dev/opsh/releases/latest': redirect,
    });

    const result = await upgrade({ ...baseOptions(execPath, fetchImpl), check: true });
    expect(result).toMatchObject({ outdated: true, updated: false });
    expect(await fs.readFile(execPath, 'utf8')).toContain('opsh 0.1.0');
  });
});

describe('version constant', () => {
  it('matches package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    const defaults = readFileSync(new URL('../../../src/config/defaults.ts', import.meta.url), 'utf8');
    expect(defaults).toContain(`export const OPSH_VERSION = '${pkg.version}';`);
  });
});
