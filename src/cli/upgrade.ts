import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { detectLibc, type Libc } from '../util/platform.js';

const REPO = 'opsh-dev/opsh';
const PACKAGE = '@opsh-dev/opsh';
const RELEASES_URL = `https://github.com/${REPO}/releases`;
const LATEST_RELEASE_URL = `${RELEASES_URL}/latest`;
const CHECKSUMS_FILE = 'SHA256SUMS';
const REQUEST_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const VERIFY_TIMEOUT_MS = 15_000;

export type TargetOs = 'linux' | 'darwin' | 'windows';
export type TargetArch = 'x64' | 'arm64';
export type TargetLibc = Libc;

export interface Target {
  os: TargetOs;
  arch: TargetArch;
  /** Linux only; the prebuilt glibc binary is used when absent. */
  libc?: TargetLibc;
}

export interface UpgradeOptions {
  currentVersion: string;
  check?: boolean;
  force?: boolean;
  execPath?: string;
  platform?: string;
  arch?: string;
  libc?: TargetLibc;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
}

export interface UpgradeResult {
  current: string;
  latest: string;
  outdated: boolean;
  updated: boolean;
}

export function normalizeVersion(version: string): string {
  return version.trim().replace(/^v/i, '');
}

export function detectTarget(
  platform: string = process.platform,
  arch: string = process.arch,
  libc?: TargetLibc,
): Target {
  const os = platform === 'win32' ? 'windows' : platform;
  if (os !== 'linux' && os !== 'darwin' && os !== 'windows') {
    throw new Error(`opsh does not ship prebuilt binaries for ${platform}`);
  }
  if (arch !== 'x64' && arch !== 'arm64') {
    throw new Error(`opsh does not ship prebuilt binaries for the ${arch} architecture`);
  }
  const target: Target = { os, arch };
  if (os === 'linux' && (libc ?? detectLibc(platform)) === 'musl') target.libc = 'musl';
  return target;
}

export function assetName(target: Target): string {
  const musl = target.os === 'linux' && target.libc === 'musl' ? '-musl' : '';
  return `opsh-${target.os}-${target.arch}${musl}.gz`;
}

export function releaseAssetUrl(tag: string, file: string): string {
  return `${RELEASES_URL}/download/${tag}/${file}`;
}

export function latestAssetUrl(file: string): string {
  return `${RELEASES_URL}/latest/download/${file}`;
}

export function latestTagFromLocation(location: string): string | undefined {
  const match = /\/(?:releases\/)?tag\/([^/?#]+)/.exec(location);
  return match?.[1];
}

export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (let index = 0; index < 3; index++) {
    const difference = a.parts[index]! - b.parts[index]!;
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
  if (a.prerelease === b.prerelease) return 0;
  if (!a.prerelease) return 1;
  if (!b.prerelease) return -1;
  return a.prerelease < b.prerelease ? -1 : 1;
}

export function parseChecksums(text: string): Map<string, string> {
  const checksums = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(trimmed);
    if (match) checksums.set(path.basename(match[2]!), match[1]!.toLowerCase());
  }
  return checksums;
}

export function isStandaloneInstall(execPath: string): boolean {
  const name = execPath.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  return name === 'opsh' || name === 'opsh.exe';
}

export function isManagedInstall(execPath: string): boolean {
  const normalized = execPath.replace(/\\/g, '/').toLowerCase();
  return (
    normalized.includes('/cellar/') ||
    normalized.includes('/opt/homebrew/') ||
    normalized.includes('/usr/local/cellar/') ||
    normalized.includes('/scoop/') ||
    normalized.includes('/chocolatey/')
  );
}

export async function upgrade(options: UpgradeOptions): Promise<UpgradeResult> {
  const log = options.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  const fetchImpl = options.fetchImpl ?? fetch;
  const execPath = options.execPath ?? process.execPath;
  const current = normalizeVersion(options.currentVersion);
  const userAgent = `opsh/${current}`;
  const tag = await fetchLatestTag(fetchImpl, userAgent);
  const latest = normalizeVersion(tag);
  const outdated = compareVersions(latest, current) > 0;

  if (options.check) {
    log(
      outdated
        ? `opsh ${latest} is available (current ${current}). Run "opsh upgrade".`
        : `opsh ${current} is up to date.`,
    );
    return { current, latest, outdated, updated: false };
  }

  const managed = await managedInstallPath(execPath);
  if (managed) {
    throw new Error(
      `opsh is managed by a system package manager (${managed}). Upgrade it with that package manager instead.`,
    );
  }

  if (!outdated && !options.force) {
    log(`opsh ${current} is up to date.`);
    return { current, latest, outdated: false, updated: false };
  }

  if (!isStandaloneInstall(execPath)) {
    log(`Upgrading opsh ${current} to ${latest} with npm...`);
    await runNpmInstall();
    log(`opsh ${latest} installed.`);
    return { current, latest, outdated, updated: true };
  }

  const target = detectTarget(options.platform, options.arch, options.libc);
  log(`Upgrading opsh ${current} to ${latest}...`);
  await installStandaloneBinary({ fetchImpl, userAgent, tag, target, execPath });
  log(`opsh ${latest} installed at ${execPath}.`);
  return { current, latest, outdated, updated: true };
}

export function cleanupStaleUpgradeFiles(directory: string): void {
  let entries: string[];
  try {
    entries = fs.readdirSync(directory);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (/^\.opsh-(?:old|new|download)-/.test(entry)) {
      try {
        fs.unlinkSync(path.join(directory, entry));
      } catch {
        // A previous Windows process may still hold the file; try again next time.
      }
    }
  }
}

function parseVersion(version: string): { parts: number[]; prerelease: string } {
  const [core = '0.0.0', prerelease = ''] = normalizeVersion(version).split('-', 2);
  const parts = [0, 0, 0];
  core.split('.').forEach((part, index) => {
    if (index < 3) parts[index] = Number.parseInt(part, 10) || 0;
  });
  return { parts, prerelease };
}

async function managedInstallPath(execPath: string): Promise<string | undefined> {
  if (isManagedInstall(execPath)) return execPath;
  try {
    const real = await fsp.realpath(execPath);
    if (real !== execPath && isManagedInstall(real)) return real;
  } catch {
    // A missing binary is reported by the install step; nothing to resolve here.
  }
  return undefined;
}

async function fetchLatestTag(fetchImpl: typeof fetch, userAgent: string): Promise<string> {
  const response = await fetchImpl(LATEST_RELEASE_URL, {
    redirect: 'manual',
    headers: { 'user-agent': userAgent },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const tag = latestTagFromLocation(response.headers.get('location') ?? '');
  if (tag) return tag;

  const api = await fetchImpl(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': userAgent },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!api.ok) throw new Error(`could not determine the latest opsh release (HTTP ${api.status})`);
  const body = (await api.json()) as { tag_name?: unknown };
  if (typeof body.tag_name !== 'string' || !body.tag_name) {
    throw new Error('could not determine the latest opsh release');
  }
  return body.tag_name;
}

async function fetchText(fetchImpl: typeof fetch, url: string, userAgent: string): Promise<string> {
  const response = await fetchImpl(url, {
    headers: { 'user-agent': userAgent },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`download failed with HTTP ${response.status}: ${url}`);
  return response.text();
}

async function downloadToFile(
  fetchImpl: typeof fetch,
  url: string,
  destination: string,
  userAgent: string,
): Promise<void> {
  const response = await fetchImpl(url, {
    headers: { 'user-agent': userAgent },
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`download failed with HTTP ${response.status}: ${url}`);
  if (!response.body) throw new Error(`download returned an empty body: ${url}`);

  const handle = await fsp.open(destination, 'w', 0o600);
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      await handle.write(chunk);
    }
  } finally {
    await handle.close();
  }
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

interface InstallArgs {
  fetchImpl: typeof fetch;
  userAgent: string;
  tag: string;
  target: Target;
  execPath: string;
}

async function installStandaloneBinary(args: InstallArgs): Promise<void> {
  const { fetchImpl, userAgent, tag, target, execPath } = args;
  const directory = path.dirname(execPath);
  cleanupStaleUpgradeFiles(directory);

  const suffix = `${process.pid}-${Date.now()}`;
  const extension = target.os === 'windows' ? '.exe' : '';
  const archive = path.join(directory, `.opsh-download-${suffix}.gz`);
  const staged = path.join(directory, `.opsh-new-${suffix}${extension}`);
  const backup = path.join(directory, `.opsh-old-${suffix}${extension}`);
  const asset = assetName(target);

  try {
    await downloadToFile(fetchImpl, releaseAssetUrl(tag, asset), archive, userAgent);
    const checksums = parseChecksums(await fetchText(fetchImpl, releaseAssetUrl(tag, CHECKSUMS_FILE), userAgent));
    const expected = checksums.get(asset);
    if (!expected) throw new Error(`release ${tag} does not publish a checksum for ${asset}`);
    const actual = await sha256File(archive);
    if (actual !== expected) {
      throw new Error(`checksum mismatch for ${asset}; the download was discarded`);
    }

    await pipeline(fs.createReadStream(archive), createGunzip(), fs.createWriteStream(staged, { mode: 0o700 }));
    await fsp.chmod(staged, 0o755).catch(() => {});

    try {
      await fsp.rename(execPath, backup);
    } catch {
      throw new Error(`cannot replace ${execPath}; check that its directory is writable`);
    }
    try {
      await fsp.rename(staged, execPath);
    } catch (error) {
      await fsp.rename(backup, execPath).catch(() => {});
      throw error;
    }

    try {
      await verifyBinaryVersion(execPath, normalizeVersion(tag));
    } catch (error) {
      await fsp.rename(execPath, staged).catch(async () => {
        await fsp.unlink(execPath).catch(() => {});
      });
      try {
        await fsp.rename(backup, execPath);
      } catch {
        throw new Error(
          `the new binary failed to start (${(error as Error).message}) and the previous version could not be restored; it is at ${backup}`,
        );
      }
      await fsp.unlink(staged).catch(() => {});
      throw new Error(`the new binary failed to start (${(error as Error).message}); restored the previous version`);
    }

    await fsp.unlink(backup).catch(() => {});
  } finally {
    await fsp.unlink(archive).catch(() => {});
    await fsp.unlink(staged).catch(() => {});
  }
}

function verifyBinaryVersion(execPath: string, expected: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(execPath, ['--version'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('timed out'));
    }, VERIFY_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`exit code ${code}`));
        return;
      }
      if (!output.includes(expected)) {
        reject(new Error(`reported "${output.trim()}"`));
        return;
      }
      resolve();
    });
  });
}

function runNpmInstall(): Promise<void> {
  const command = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  return new Promise((resolve, reject) => {
    const child = spawn(command, ['install', '--global', `${PACKAGE}@latest`], {
      stdio: 'inherit',
      windowsHide: true,
    });
    child.once('error', (error) => {
      reject(new Error(`could not run npm: ${error.message}`));
    });
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(signal ? `npm was terminated by ${signal}` : `npm exited with code ${code}`));
    });
  });
}
