import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localReadConcern } from '../../../src/safety/localReads.js';

let base: string;
let root: string;
const check = (command: string): Promise<string | undefined> =>
  localReadConcern(command.replaceAll('ROOT', root), root, 'linux');

beforeAll(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-local-reads-'));
  root = path.join(base, 'work');
  for (const dir of ['src', 'docs', 'linked', 'private', 'names', 'conf']) await fs.mkdir(path.join(root, dir), { recursive: true });
  await fs.writeFile(path.join(base, 'outside.txt'), 'x');
  for (const file of ['README.md', 'src/a.ts', 'src/tokens.ts', 'docs/b.md', 'private/.env', 'names/a b.txt', 'src/credentials.ts', 'conf/credentials.json', '.env']) {
    await fs.writeFile(path.join(root, file), 'x');
  }
  await fs.symlink(path.join(base, 'outside.txt'), path.join(root, 'linked/out'));
  await fs.symlink(path.join(root, 'private/.env'), path.join(root, 'docs-env'));
});
afterAll(() => fs.rm(base, { recursive: true, force: true }));

describe.skipIf(process.platform === 'win32')('local read containment', () => {
  it.each([
    'cat README.md',
    'cat src/*.ts | head -20',
    'wc -l < README.md',
    'cd ROOT && ls -la src',
    'cat ROOT/README.md 2>/dev/null',
    'grep -rn "token" src/ --include=*.ts | head -60',
    'grep -rn -A 3 "README.md" docs',
    "find . -name '*.md' -not -path './node_modules/*'",
    'find src -type f | wc -l; echo "---"; find src -type f | sort | xargs wc -l | sort -rn | head',
    'find . -type f | xargs wc -l',
    'git log --oneline -5 && git status --short',
    "awk '{print $1}' README.md",
    'df -h',
  ])('runs without asking: %s', async (command) => {
    expect(await check(command)).toBeUndefined();
  });

  it.each([
    'cat /etc/passwd',
    'cat ../outside.txt',
    'cat src/../../outside.txt',
    'cat ~/.netrc',
    'cat < /etc/passwd',
    'cat linked/out',
    'cat linked/*',
    'cat .env',
    'cat docs-env',
    'grep -r x conf',
    'cat private/*',
    'grep -r x .',
    'grep -rn x',
    'grep -rn -A 3 src',
    'grep -r -e x',
    'grep -r x private',
    'grep -rf/etc/passwd x src',
    'git show HEAD:.env',
    'git diff --no-index a b',
    'git -C .. log',
    'diff private src',
    'cd src && cat a.ts',
    'cd; ls',
    'cat $FILE',
    'echo $OPENAI_API_KEY',
    'cat <<< $OPENAI_API_KEY',
    'cat {README.md,/etc/passwd}',
    'F=/etc/passwd; cat $F',
    'for f in /etc/passwd; do cat $f; done',
    'printenv',
    'env',
    'sudo cat README.md',
    'docker inspect web',
    'sort --files0-from=README.md',
    'find src -files0-from README.md',
    'find src -exec cat {} \;',
    'cat README.md | xargs cat',
    "printf '\\057etc\\057passwd' | xargs cat",
    "echo '\\057etc' | xargs cat",
    "find src -printf '\\057etc\\057passwd' | xargs cat",
    'find names | xargs cat',
    'find private -type f | xargs cat',
    'find src | xargs env',
    "awk 'BEGIN{ARGV[1]=\"x\"}{print}' README.md",
    "awk 'BEGIN{print ENVIRON[\"HOME\"]}'",
    'cat `id`',
  ])('asks: %s', async (command) => {
    expect(await check(command)).toEqual(expect.any(String));
  });

  it('never trusts the Windows command shell', async () => {
    expect(await localReadConcern('dir', root, 'windows')).toEqual(expect.any(String));
  });
});
