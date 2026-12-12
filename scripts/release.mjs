#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `Usage:
  npm run release -- <patch|minor|major|x.y.z> [options]
  npm run release -- tag [options]

Bump mode creates release/vX.Y.Z from an up-to-date main, runs the local checks,
updates the version, pushes the branch, and opens a pull request.

After that pull request is merged, CI runs on main. When it passes,
.github/workflows/auto-tag.yml creates and pushes v<package version> and starts
.github/workflows/release.yml. Tag mode remains available as a manual fallback.

Options:
  --dry-run      Print the planned steps without changing anything.
  --no-push      Create the local branch/commit/tag, then stop before pushing.
  --no-pr        Do not open the pull request with gh; print the compare URL.
  --skip-checks  Skip typecheck, strict tsc, tests, and build in bump mode.
  --yes          Do not ask for confirmation.
  -h, --help     Show this help.

Examples:
  npm run release -- minor
  npm run release -- 0.2.0-rc.0
  npm run release -- patch --dry-run
  npm run release -- tag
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

function hasCommand(command) {
  try {
    execFileSync(command, ['--version'], { cwd: root, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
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

/** Compare release versions closely enough to reject accidental downgrades. */
function compareVersions(left, right) {
  const parse = (version) => {
    const [core, pre] = version.split('-', 2);
    return { parts: core.split('.').map(Number), pre };
  };
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < 3; index += 1) {
    if (a.parts[index] !== b.parts[index]) return a.parts[index] < b.parts[index] ? -1 : 1;
  }
  if (a.pre === b.pre) return 0;
  if (a.pre === undefined) return 1;
  if (b.pre === undefined) return -1;
  return a.pre.localeCompare(b.pre, undefined, { numeric: true });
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

function preflight() {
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
  const ahead = Number(git('rev-list', '--count', 'origin/main..HEAD'));
  if (ahead > 0) {
    fail(`local main has ${ahead} unpushed commit(s); push or reset before releasing`);
  }
}

function tagExists(tag) {
  return tryGit('rev-parse', '--verify', '--quiet', `refs/tags/${tag}`) !== undefined;
}

function remoteBranchExists(branch) {
  let output;
  try {
    output = execFileSync('git', ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch (error) {
    fail(`could not inspect origin: ${error.message}`);
  }
  return output.length > 0;
}

function successfulCiFor(sha) {
  if (!hasCommand('gh')) return undefined;
  try {
    const output = execFileSync(
      'gh',
      [
        'run',
        'list',
        '--workflow',
        'ci.yml',
        '--branch',
        'main',
        '--commit',
        sha,
        '--limit',
        '20',
        '--json',
        'conclusion',
      ],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const runs = JSON.parse(output);
    return Array.isArray(runs) && runs.some((run) => run?.conclusion === 'success');
  } catch {
    return undefined;
  }
}

function pullRequestUrl(repository, branch) {
  return repository ? `${repository}/compare/main...${branch}?expand=1` : undefined;
}

function printManualPullRequest(repository, branch) {
  const url = pullRequestUrl(repository, branch);
  console.log('\nOpen the pull request:');
  if (url) console.log(`  ${url}`);
  else console.log(`  push ${branch} and open a pull request against main`);
}

function printAfterMerge() {
  console.log('\nAfter the pull request is merged:');
  console.log('  CI runs on main. If it passes, the auto-tag workflow creates the release tag');
  console.log('  and starts the release workflow. If the tag is not created automatically, use');
  console.log('  the manual fallback from an up-to-date main:');
  console.log('    git switch main');
  console.log('    git pull --ff-only');
  console.log('    npm run release -- tag');
}

function printReleaseWorkflow(repository, tag) {
  console.log(`\nPushed ${tag}. The release workflow is running:`);
  if (repository) {
    console.log(`  ${repository}/actions/workflows/release.yml`);
  }
}

function openPullRequest(repository, branch, target, noPr) {
  if (noPr) {
    printManualPullRequest(repository, branch);
    return;
  }
  if (!hasCommand('gh')) {
    printManualPullRequest(repository, branch);
    return;
  }
  const body = [
    `Automated release pull request for v${target}.`,
    '',
    'This updates `package.json`, `package-lock.json`, and `OPSH_VERSION`.',
    '',
    'After this pull request is merged, CI runs on `main`. If it passes, the',
    `auto-tag workflow creates \`v${target}\` and starts the release workflow.`,
    '',
    'If the tag is not created automatically, use the manual fallback from `main`:',
    '',
    '```bash',
    'git switch main',
    'git pull --ff-only',
    'npm run release -- tag',
    '```',
  ].join('\n');
  let url;
  try {
    url = execFileSync(
      'gh',
      [
        'pr',
        'create',
        '--base',
        'main',
        '--head',
        branch,
        '--title',
        `chore(release): v${target}`,
        '--body',
        body,
      ],
      { cwd: root, encoding: 'utf8' },
    ).trim();
  } catch {
    console.warn('\nCould not create the pull request with gh; open it manually.');
    printManualPullRequest(repository, branch);
    return;
  }
  console.log(`\nOpened pull request: ${url}`);
}

async function bumpMode(values, positionals, repository) {
  preflight();

  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const current = pkg.version;

  let bump = positionals[0];
  if (!bump) {
    bump = (await ask(
      `Current version ${current}. Bump type (patch/minor/major or explicit x.y.z) [patch]: `,
    )).trim() || 'patch';
  }
  bump = bump.replace(/^v/, '');
  if (!BUMP_TYPES.has(bump) && !EXPLICIT_VERSION.test(bump)) {
    fail(`invalid version bump "${bump}"; use patch, minor, major, x.y.z, or "tag"`);
  }

  const target = BUMP_TYPES.has(bump) ? bumpVersion(current, bump) : bump;
  if (compareVersions(target, current) <= 0) {
    fail(`target version ${target} must be greater than the current version ${current}`);
  }
  const tag = `v${target}`;
  const branch = `release/${tag}`;
  if (tagExists(tag)) fail(`tag ${tag} already exists`);
  if (tryGit('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`) !== undefined) {
    fail(`branch ${branch} already exists locally`);
  }
  if (remoteBranchExists(branch)) fail(`branch ${branch} already exists on origin`);

  const lastTag = tryGit('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*');
  if (lastTag) {
    const commits = Number(git('rev-list', '--count', `${lastTag}..HEAD`));
    if (commits === 0) {
      console.warn(`release: warning: no commits since ${lastTag}; ${tag} would point at the same tree`);
    }
  }

  console.log(`\nRelease pull request: ${current} -> ${target} on ${branch}.`);
  console.log(`Last release: ${lastTag ?? 'none'}`);
  console.log('The version tag is created only after the pull request is merged.');

  if (values['dry-run']) {
    console.log('\nDry run. Would run:');
    if (!values['skip-checks']) {
      console.log('  npm run typecheck');
      console.log('  npx tsc -p tsconfig.json --noEmit --noUnusedLocals --noUnusedParameters');
      console.log('  npm test');
      console.log('  npm run build');
    }
    console.log(`  git switch -c ${branch}`);
    console.log(`  npm version ${target} --no-git-tag-version`);
    console.log('  git add package.json package-lock.json src/config/defaults.ts');
    console.log(`  git commit -m "chore(release): ${tag}"`);
    if (!values['no-push']) {
      console.log(`  git push -u origin ${branch}`);
      console.log(
        values['no-pr'] ? '  open the compare URL for the release branch' : '  gh pr create --base main ...',
      );
    }
    return;
  }

  if (!values.yes) {
    const answer = await ask(`\nCreate the ${tag} release pull request? [y/N] `);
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
    if (git('status', '--porcelain') !== '') {
      fail('verification changed tracked files; commit or revert them before releasing');
    }
  }

  try {
    run('git', ['switch', '-c', branch]);
  } catch {
    fail(`could not create ${branch}; inspect the repository before retrying`);
  }

  try {
    run('npm', ['version', target, '--no-git-tag-version']);
  } catch {
    fail(`npm version failed; ${branch} is checked out. Inspect and clean it up before retrying`);
  }

  const updatedPkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const updatedDefaults = await readFile(path.join(root, 'src', 'config', 'defaults.ts'), 'utf8');
  if (
    updatedPkg.version !== target ||
    !updatedDefaults.includes(`export const OPSH_VERSION = '${target}';`)
  ) {
    fail(`version bump on ${branch} is incomplete; inspect and clean it up before retrying`);
  }

  try {
    run('git', ['add', 'package.json', 'package-lock.json', 'src/config/defaults.ts']);
    run('git', ['commit', '-m', `chore(release): ${tag}`]);
  } catch {
    fail(`could not commit the version bump on ${branch}`);
  }

  if (values['no-push']) {
    console.log(`\nCreated ${branch} locally. Push it when ready:`);
    console.log(`  git push -u origin ${branch}`);
    printAfterMerge();
    return;
  }

  try {
    run('git', ['push', '-u', 'origin', branch]);
  } catch {
    fail(`pushed ${branch} failed; retry "git push -u origin ${branch}"`);
  }

  openPullRequest(repository, branch, target, values['no-pr']);
  printAfterMerge();
}

async function tagMode(values, repository) {
  preflight();

  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const version = pkg.version;
  const tag = `v${version}`;
  if (!EXPLICIT_VERSION.test(version)) fail(`invalid version "${version}" in package.json`);
  if (tagExists(tag)) fail(`tag ${tag} already exists`);

  const defaults = await readFile(path.join(root, 'src', 'config', 'defaults.ts'), 'utf8');
  if (!defaults.includes(`export const OPSH_VERSION = '${version}';`)) {
    fail(`OPSH_VERSION does not match package.json (${version})`);
  }

  const subject = tryGit('log', '-1', '--format=%s') ?? '';
  if (!subject.includes(tag)) {
    console.warn(`release: warning: HEAD is not the ${tag} release commit; tagging current main anyway`);
  }

  console.log(`\nTag release ${tag} on main (manual fallback).`);
  if (values['dry-run']) {
    console.log('\nDry run. Would run:');
    console.log(`  git tag -a ${tag} -m "opsh ${tag}"`);
    if (!values['no-push']) console.log(`  git push origin ${tag}`);
    return;
  }

  const ci = successfulCiFor(git('rev-parse', 'HEAD'));
  if (ci === false) {
    fail('no successful CI run for HEAD on main; wait for CI to pass before tagging');
  }
  if (ci === undefined) {
    console.warn(
      'release: warning: could not confirm CI status; the release workflow will verify it before publishing',
    );
  }

  if (!values.yes) {
    const answer = await ask(`\nCreate and push ${tag}? [y/N] `);
    if (!/^y(es)?$/i.test(answer.trim())) {
      console.log('Release cancelled.');
      process.exit(1);
    }
  }

  try {
    run('git', ['tag', '-a', tag, '-m', `opsh ${tag}`]);
  } catch {
    fail(`could not create ${tag}`);
  }

  if (values['no-push']) {
    console.log(`\nCreated ${tag} locally. Push it when ready:`);
    console.log(`  git push origin ${tag}`);
    return;
  }

  try {
    run('git', ['push', 'origin', tag]);
  } catch {
    fail(`could not push ${tag}; retry "git push origin ${tag}"`);
  }

  printReleaseWorkflow(repository, tag);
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
        'no-pr': { type: 'boolean', default: false },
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

  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const repository = String(pkg.repository?.url ?? '')
    .replace(/^git\+/, '')
    .replace(/\.git$/, '');

  if (positionals[0] === 'tag') {
    if (positionals.length > 1) {
      fail(`tag mode takes no extra arguments. See --help.`);
    }
    await tagMode(values, repository);
    return;
  }

  if (positionals.length > 1) {
    fail(`expected one version bump, got "${positionals.join(' ')}". See --help.`);
  }
  await bumpMode(values, positionals, repository);
}

await main();
