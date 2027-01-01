#!/usr/bin/env node
/**
 * Drive the built TUI in a real terminal (tmux) against a fake local model.
 * opsh gets a temporary HOME and a minimal environment, so no real config,
 * session, host, SSH agent, or API key is used. See docs/DEVELOPMENT.md.
 */
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const USAGE = `usage: node scripts/tui-smoke.mjs [--size 80x24]... [--node <path>] [--scenario <name>] [step]...

Steps run in order, once per size (default sizes: 80x24 and 160x50):
  type:<text>   type text literally
  key:<name>    press a tmux key: Enter, Escape, Tab, C-p, M-1, PageUp, y
  wait:<text>   wait up to 15 seconds until the screen contains text
  gone:<text>   wait up to 15 seconds until the screen no longer contains text
  sleep:<ms>    pause; prefer wait: where possible
  shot:<name>   print the screen as text

Any prompt makes the fake model write out.txt (which asks for approval) and
then answer "All done.". Without steps, that scenario runs and is checked.
--scenario hidden-text runs a command with invisible characters instead, and
checks that the approval and the answer show them.`;

const SCENARIOS = {
  write: {
    call: { name: 'write_file', input: { scope: 'local', path: 'out.txt', content: 'hello\n' } },
    steps: [
      'wait:Ask anything',
      'type:write the file',
      'key:Enter',
      'wait:approve y',
      'shot:approval',
      'key:y',
      'wait:1 command',
      'wait:All done.',
      'shot:finished',
    ],
  },
  'hidden-text': {
    call: { name: 'run_command', input: { scope: 'local', command: "echo 'a\u202eb\u{e0041}c' > out.txt" } },
    answer: 'All done. Saw x\u202ey\u{e0041}z.',
    steps: [
      'wait:Ask anything',
      'type:run the command',
      'key:Enter',
      'wait:approve y',
      'wait:a\\u202eb\\u{e0041}c',
      'shot:approval',
      'key:y',
      'wait:Saw x\\u202ey\\u{e0041}z.',
      'shot:finished',
    ],
  },
};
const STEP_KINDS = new Set(['type', 'key', 'wait', 'gone', 'sleep', 'shot']);
const WAIT_MS = 15_000;
const EXIT_MS = 10_000;

function fail(message) {
  console.error(`tui-smoke: ${message}`);
  process.exit(1);
}

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      size: { type: 'string', multiple: true },
      node: { type: 'string' },
      scenario: { type: 'string', default: 'write' },
      help: { type: 'boolean', short: 'h' },
    },
  });
} catch (error) {
  fail(`${error.message}\n\n${USAGE}`);
}
if (args.values.help) {
  console.log(USAGE);
  process.exit(0);
}
const sizes = (args.values.size ?? ['80x24', '160x50']).map((value) => {
  const match = /^(\d+)x(\d+)$/.exec(value);
  if (!match) fail(`invalid size "${value}"; use <columns>x<rows>`);
  return { name: value, columns: match[1], rows: match[2] };
});
if (!Object.hasOwn(SCENARIOS, args.values.scenario)) fail(`unknown scenario "${args.values.scenario}"\n\n${USAGE}`);
const scenario = SCENARIOS[args.values.scenario];
const steps = (args.positionals.length > 0 ? args.positionals : scenario.steps).map((step) => {
  const colon = step.indexOf(':');
  const kind = step.slice(0, colon);
  const value = step.slice(colon + 1);
  if (colon < 0 || !STEP_KINDS.has(kind) || !value) fail(`invalid step "${step}"\n\n${USAGE}`);
  if (kind === 'sleep' && !/^\d+$/.test(value)) fail(`invalid step "${step}"; sleep takes milliseconds`);
  return { kind, value, step };
});

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
if (!fs.existsSync(cli)) fail('dist/cli.js is missing; run "npm run build" first');
if (spawnSync('tmux', ['-V']).status !== 0) fail('tmux is required');
const node = path.resolve(args.values.node ?? process.execPath);
if (spawnSync(node, ['--experimental-ffi', '-e', "require('node:ffi')"]).status !== 0) {
  fail(
    `${node} has no node:ffi; opsh needs Node 26.4+. Install a copy outside the repository ` +
      '(npm install --prefix <dir> node@26) and pass --node <dir>/node_modules/node/bin/node',
  );
}

/** OpenAI-compatible endpoint: the scenario's tool call, then a final answer. */
const model = http.createServer((request, response) => {
  let body = '';
  request.on('data', (chunk) => (body += chunk));
  request.on('end', () => {
    if (!request.url.endsWith('/chat/completions')) {
      response.setHeader('content-type', 'application/json');
      response.end('{"data":[]}');
      return;
    }
    const { messages, tools } = JSON.parse(body);
    const send = (choice) => response.write(`data: ${JSON.stringify({ choices: [{ index: 0, ...choice }] })}\n\n`);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    // Session-title requests carry no tools and get the plain answer.
    if (tools?.length && messages.at(-1).role !== 'tool') {
      const call = { name: scenario.call.name, arguments: JSON.stringify(scenario.call.input) };
      send({ delta: { tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: call }] } });
      send({ delta: {}, finish_reason: 'tool_calls' });
    } else {
      send({ delta: { content: scenario.answer ?? 'All done.' } });
      send({ delta: {}, finish_reason: 'stop' });
    }
    response.end('data: [DONE]\n\n');
  });
});
await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve));

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opsh-tui-smoke-'));
// A private socket: never the user's own tmux server or ~/.tmux.conf.
const tmuxArgs = ['-S', path.join(root, 'tmux.sock'), '-f', '/dev/null'];
const cleanup = () => {
  spawnSync('tmux', [...tmuxArgs, 'kill-server']);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
};
process.on('exit', cleanup);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));

const run = promisify(execFile);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const quote = (value) => `'${value.replaceAll("'", `'\\''`)}'`;

function open(size) {
  // One home per size, so parallel runs never share state.
  const home = path.join(root, size.name);
  const workspace = path.join(home, 'work');
  fs.mkdirSync(path.join(home, '.config', 'opsh'), { recursive: true });
  fs.mkdirSync(workspace);
  fs.writeFileSync(
    path.join(home, '.config', 'opsh', 'config.yaml'),
    `llm:
  active: fake
  models:
    - id: fake
      provider: openai-compatible
      model: fake
      baseURL: http://127.0.0.1:${model.address().port}/v1
      contextWindow: 100000
      inputCostPerMTok: 0
      outputCostPerMTok: 0
`,
  );
  const env = [`HOME=${home}`, `PATH=${process.env.PATH}`, 'TERM=tmux-256color', 'LANG=C.UTF-8'];
  // Keep the pane after a crash so the error stays readable.
  const command = `env -i ${env.map(quote).join(' ')} ${[node, '--experimental-ffi', cli].map(quote).join(' ')}; sleep 60`;
  execFileSync('tmux', [
    ...tmuxArgs, 'new-session', '-d', '-s', size.name, '-x', size.columns, '-y', size.rows, '-c', workspace, command,
  ]);
}

async function drive(size) {
  const output = [];
  const tmux = async (...rest) => (await run('tmux', [...tmuxArgs, ...rest])).stdout;
  const screen = () => tmux('capture-pane', '-p', '-t', size.name);
  const show = (title, text) => output.push(`== ${size.name} ${title}`, text.trimEnd());
  for (const { kind, value, step } of steps) {
    if (kind === 'type') await tmux('send-keys', '-t', size.name, '-l', '--', value);
    else if (kind === 'key') await tmux('send-keys', '-t', size.name, '--', value);
    else if (kind === 'sleep') await pause(Number(value));
    else if (kind === 'shot') show(value, await screen());
    else {
      const deadline = Date.now() + WAIT_MS;
      let text = await screen();
      while (text.includes(value) !== (kind === 'wait')) {
        if (Date.now() > deadline) {
          show(`FAILED at ${step}`, text);
          return { ok: false, output };
        }
        await pause(50);
        text = await screen();
      }
    }
    // Let the TUI handle this input before the next step.
    if (kind === 'type' || kind === 'key') await pause(150);
  }
  return { ok: await exitsWithTerminal(size, tmux, show), output };
}

/** Close the terminal and check that opsh ends with it instead of staying in the background. */
async function exitsWithTerminal(size, tmux, show) {
  const shell = (await tmux('list-panes', '-t', size.name, '-F', '#{pane_pid}')).trim();
  const children = await run('pgrep', ['-P', shell]).catch(() => ({ stdout: '' }));
  const pid = Number(children.stdout.trim().split('\n')[0]);
  if (!pid) {
    show('FAILED: opsh is not running', await tmux('capture-pane', '-p', '-t', size.name));
    return false;
  }
  await tmux('kill-session', '-t', size.name);
  const deadline = Date.now() + EXIT_MS;
  while (isAlive(pid)) {
    if (Date.now() > deadline) {
      process.kill(pid, 'SIGKILL');
      show('FAILED', `opsh was still running ${EXIT_MS / 1000}s after its terminal closed`);
      return false;
    }
    await pause(50);
  }
  return true;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

for (const size of sizes) open(size);
const results = await Promise.all(sizes.map(drive));
for (const { output } of results) console.log(output.join('\n'));
const ok = results.every((result) => result.ok);
console.log(`tui-smoke: ${ok ? 'passed' : 'FAILED'} (${sizes.map((size) => size.name).join(', ')})`);
process.exit(ok ? 0 : 1);
