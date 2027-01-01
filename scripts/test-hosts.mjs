#!/usr/bin/env node
/**
 * Run the SSH integration tests against disposable containers with a real
 * sudo and the tools of several Linux distributions. Needs podman or docker.
 * Everything it starts is removed at the end; the built images stay as cache.
 * See docs/DEVELOPMENT.md.
 */
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const SUITES = ['hosts', 'sudo', 'transfer', 'transferTree', 'fileTools'];
const TARGETS = {
  debian: { base: 'docker.io/library/debian:13-slim' },
  alpine: { base: 'docker.io/library/alpine:3.22' },
  rocky: { base: 'quay.io/rockylinux/rockylinux:9-minimal' },
  // Debian behind a link that adds 50 ms each way. The file tools make too many round trips for it.
  slow: { base: 'docker.io/library/debian:13-slim', delayMs: 50, suites: ['hosts', 'sudo', 'transfer', 'transferTree'] },
};
const WORKERS = 3;

const names = process.argv.slice(2);
if (names.some((name) => !Object.hasOwn(TARGETS, name))) {
  console.log(`usage: npm run test:hosts [-- ${Object.keys(TARGETS).join('|')}]...\n\nWithout names, every host is tested.`);
  process.exit(names.includes('--help') ? 0 : 1);
}
const selected = names.length > 0 ? [...new Set(names)] : Object.keys(TARGETS);

const engine = ['podman', 'docker'].find((name) => spawnSync(name, ['info'], { stdio: 'ignore' }).status === 0);
if (!engine) {
  console.error('test-hosts: podman or docker is required');
  process.exit(1);
}

const repo = fileURLToPath(new URL('..', import.meta.url));
const run = promisify(execFile);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opsh-hosts-'));
const containers = [];
const children = new Set();
process.on('exit', () => {
  for (const child of children) child.kill('SIGKILL');
  // `--rm` removes them; `rm -f` would first wait for a graceful stop.
  if (containers.length > 0) spawnSync(engine, ['kill', ...containers], { stdio: 'ignore' });
  fs.rmSync(root, { recursive: true, force: true });
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));

const key = path.join(root, 'key');
execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);

/** Forward to a local port, delivering every chunk `delayMs` later in both directions. */
async function delayedPort(port, delayMs) {
  const server = net.createServer((client) => {
    const upstream = net.connect(port, '127.0.0.1');
    for (const [from, to] of [[client, upstream], [upstream, client]]) {
      from.setNoDelay(true);
      from.on('data', (chunk) => setTimeout(() => to.writable && to.write(chunk), delayMs));
      from.on('end', () => setTimeout(() => to.end(), delayMs));
      from.on('error', () => to.destroy());
      from.on('close', () => setTimeout(() => to.destroy(), delayMs));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

/** Container engines accept connections before sshd does, so wait for its greeting. */
function greets(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    const done = (ok) => (socket.destroy(), resolve(ok));
    socket.once('data', (data) => done(data.toString().startsWith('SSH-')));
    socket.once('error', () => done(false));
    socket.once('close', () => done(false));
    socket.setTimeout(1_000, () => done(false));
  });
}

async function start(name) {
  const { base, delayMs } = TARGETS[name];
  const context = path.join(repo, 'test/hosts');
  const tag = `localhost/opsh-disposable:${base.replace(/^.*\//, '').replace(':', '-')}`;
  await run(engine, ['build', '-q', '-t', tag, '--build-arg', `BASE=${base}`, '-f', path.join(context, 'Containerfile'), context]);

  const shared = path.join(root, name);
  fs.mkdirSync(shared);
  const uid = process.getuid();
  const container = `opsh-disposable-${name}-${process.pid}`;
  containers.push(container);
  await run(engine, [
    'run', '-d', '--rm', '--init', '--name', container, '-p', '127.0.0.1::2222',
    // The tests prepare and check files directly, at the same path on both sides.
    '-v', `${shared}:${shared}`, '--security-opt', 'label=disable',
    ...(engine === 'podman' && uid !== 0 ? ['--userns', 'keep-id', '--user', '0', '--passwd=false'] : []),
    '-e', `OPSH_UID=${uid || 1000}`, '-e', `OPSH_PUBKEY=${fs.readFileSync(`${key}.pub`, 'utf8').trim()}`,
    tag,
  ]);
  const direct = Number((await run(engine, ['port', container, '2222'])).stdout.trim().split('\n')[0].split(':').pop());
  const deadline = Date.now() + 30_000;
  while (!(await greets(direct))) {
    if (Date.now() > deadline) {
      const logs = spawnSync(engine, ['logs', container], { encoding: 'utf8' });
      throw new Error(`sshd did not start:\n${logs.stdout}${logs.stderr}`);
    }
    await pause(100);
  }
  const port = delayMs ? await delayedPort(direct, delayMs) : direct;
  // Read the host key from the container itself instead of trusting the network.
  const hostKey = (await run(engine, ['exec', container, 'cat', '/etc/ssh/opsh_host_key.pub'])).stdout.split(' ');
  const knownHosts = path.join(root, `${name}.known_hosts`);
  fs.writeFileSync(knownHosts, `[127.0.0.1]:${port} ${hostKey[0]} ${hostKey[1].trim()}\n`);
  return { shared, port, knownHosts };
}

async function test(name) {
  const started = Date.now();
  let output = '';
  let ok = false;
  try {
    const { shared, port, knownHosts } = await start(name);
    const tests = (TARGETS[name].suites ?? SUITES).map((suite) => `test/integration/${suite}.test.ts`);
    const child = spawn(
      process.execPath,
      [path.join(repo, 'node_modules/vitest/vitest.mjs'), 'run', `--maxWorkers=${WORKERS}`, ...tests],
      {
        cwd: repo,
        env: {
          ...process.env,
          TMPDIR: shared,
          OPSH_TEST_HOST_PORT: String(port),
          OPSH_TEST_KEY: key,
          OPSH_TEST_KNOWN_HOSTS: knownHosts,
        },
      },
    );
    children.add(child);
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (output += chunk));
    ok = (await new Promise((resolve) => child.once('close', resolve))) === 0;
    children.delete(child);
  } catch (error) {
    output += `${error.stderr || ''}${error.message}\n`;
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  console.log(`== ${name}: ${ok ? 'passed' : 'FAILED'} in ${seconds}s\n${output.trim()}\n`);
  return ok;
}

// Small machines test one host at a time.
const queue = [...selected];
const results = [];
const lanes = Math.max(1, Math.floor(os.availableParallelism() / (WORKERS + 1)));
await Promise.all(
  Array.from({ length: Math.min(lanes, queue.length) }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) results.push([name, await test(name)]);
  }),
);
console.log(`test-hosts (${engine}): ${results.map(([name, ok]) => `${name} ${ok ? 'passed' : 'FAILED'}`).join(', ')}`);
process.exit(results.every(([, ok]) => ok) ? 0 : 1);
