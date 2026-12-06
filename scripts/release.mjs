#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `Usage: npm run release -- <patch|minor|major|x.y.z> [options]

Checks a clean main branch, runs the local verification commands, bumps the
version with "npm version" (which also updates OPSH_VERSION), and pushes main
plus the new annotated tag with "git push --follow-tags". Pushing the tag runs
.github/workflows/release.yml.

Options:
  --dry-run      Print the planned steps without changing anything.
  --no-push      Bump, commit, and tag locally, then stop before pushing.
  --skip-checks  Skip typecheck, strict tsc, tests, and build.
  --yes          Do not ask for confirmation.
  -h, --help     Show this help.

Examples:
  npm run release -- minor
  npm run release -- 0.2.0-rc.0
  npm run release -- patch --dry-run
`;

const BUMP_TYPES = new Set(['patch', 'minor', 'major']);
const EXPLICIT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function fail(message) {
  console.error(`release: ${message}`);
  process.exit(1);
}

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function tryGit(...args) {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return undefined;
  }
}

function run(command, args) {
  console.log(`\n$ ${command} ${args.join(' ')}`);
  execFileSync(command, args, { cwd: root, stdio: 'inherit' });
}

function bumpVersion(version, bump) {
  const match = version.match(/^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/);
  if (!match) fail(`invalid version "${version}" in package.json`);
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

async function ask(question) {
  if (!process.stdin.isTTY) {
    fail(`cannot prompt without a terminal. ${question}`);
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

async function main() {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: {
        'dry-run': { type: 'boolean', default: false },
        'no-push': { type: 'boolean', default: false },
        'skip-checks': { type: 'boolean', default: false },
        yes: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    }));
  } catch (error) {
    fail(error.message);
  }

  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (positionals.length > 1) {
    fail(`expected one version bump, got "${positionals.join(' ')}". See --help.`);
  }

  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const current = pkg.version;
  const repository = String(pkg.repository?.url ?? '')
    .replace(/^git\+/, '')
    .replace(/\.git$/, '');

  // Preflight: the release commit must be built from an up-to-date main.
  if (tryGit('rev-parse', '--is-inside-work-tree') !== 'true') {
    fail('not inside a git repository');
  }
  const branch = tryGit('symbolic-ref', '--short', 'HEAD');
  if (branch !== 'main') {
    fail(`releases must be cut from main (current: ${branch ?? 'detached HEAD'})`);
  }
  if (git('status', '--porcelain') !== '') {
    fail('working tree is not clean; commit or stash changes before releasing');
  }
  try {
    execFileSync('git', ['fetch', 'origin', 'main', '--tags'], {
      cwd: root,
      stdio: 'pipe',
    });
  } catch (error) {
    fail(`could not fetch origin: ${error.message}`);
  }
  const behind = Number(git('rev-list', '--count', 'HEAD..origin/main'));
  if (behind > 0) {
    fail(`local main is ${behind} commit(s) behind origin/main; run "git pull --ff-only" first`);
  }

  let bump = positionals[0];
  if (!bump) {
    bump = (await ask(
      `Current version ${current}. Bump type (patch/minor/major or explicit x.y.z) [patch]: `,
    )).trim() || 'patch';
  }
  bump = bump.replace(/^v/, '');
  if (!BUMP_TYPES.has(bump) && !EXPLICIT_VERSION.test(bump)) {
    fail(`invalid version bump "${bump}"; use patch, minor, major, or x.y.z`);
  }
  const target = BUMP_TYPES.has(bump) ? bumpVersion(current, bump) : bump;
  const tag = `v${target}`;
  if (tryGit('rev-parse', '--verify', '--quiet', `refs/tags/${tag}`) !== undefined) {
    fail(`tag ${tag} already exists`);
  }

  const lastTag = tryGit('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*');
  if (lastTag) {
    const commits = Number(git('rev-list', '--count', `${lastTag}..HEAD`));
    if (commits === 0) {
      console.warn(`release: warning: no commits since ${lastTag}; ${tag} would point at the same tree`);
    }
  }

  console.log(`\nRelease ${current} -> ${target} (tag ${tag}) on main.`);
  console.log(`Last release: ${lastTag ?? 'none'}`);
  if (!values['skip-checks']) {
    console.log('Will run: npm run typecheck, strict tsc, npm test, npm run build');
  }

  if (values['dry-run']) {
    console.log('\nDry run. Would run:');
    if (!values['skip-checks']) {
      console.log('  npm run typecheck');
      console.log('  npx tsc -p tsconfig.json --noEmit --noUnusedLocals --noUnusedParameters');
      console.log('  npm test');
      console.log('  npm run build');
    }
    console.log(`  npm version ${bump}`);
    if (!values['no-push']) {
      console.log('  git push --follow-tags origin main');
    }
    return;
  }

  if (!values.yes) {
    const answer = await ask(`\nRelease ${target}? [y/N] `);
    if (!/^y(es)?$/i.test(answer.trim())) {
      console.log('Release cancelled.');
      process.exit(1);
    }
  }

  if (!values['skip-checks']) {
    try {
      run('npm', ['run', 'typecheck']);
      run('npx', [
        'tsc',
        '-p',
        'tsconfig.json',
        '--noEmit',
        '--noUnusedLocals',
        '--noUnusedParameters',
      ]);
      run('npm', ['test']);
      run('npm', ['run', 'build']);
    } catch {
      fail('verification failed; release aborted before the version bump');
    }
  }

  try {
    run('npm', ['version', bump]);
  } catch {
    fail('npm version failed; inspect the repository before retrying');
  }

  const releasedTag = tryGit('describe', '--tags', '--exact-match', 'HEAD');
  if (!releasedTag) fail('could not determine the tag created by npm version');

  if (values['no-push']) {
    console.log(`\nCreated ${releasedTag} locally. Push it with:`);
    console.log('  git push --follow-tags origin main');
    return;
  }

  try {
    run('git', ['push', '--follow-tags', 'origin', 'main']);
  } catch {
    fail(
      `pushed commit created ${releasedTag}, but the push failed; retry "git push --follow-tags origin main"`,
    );
  }

  console.log(`\nPushed ${releasedTag}. The release workflow is running:`);
  if (repository) {
    console.log(`  ${repository}/actions/workflows/release.yml`);
  }
}

await main();
