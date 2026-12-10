import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Workspace } from '../../../../src/core/workspace.js';
import {
  activeMention,
  insertMention,
  mentionDeletion,
  mentionRanges,
  mentionSuggestions,
  mentionTokensInText,
} from '../../../../src/ui/input/mentions.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function fixture(): Promise<Workspace> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'opsh-mentions-'));
  dirs.push(root);
  await fs.mkdir(path.join(root, 'src'));
  await fs.mkdir(path.join(root, 'src', 'lib'));
  await fs.writeFile(path.join(root, 'src', 'main.ts'), '');
  await fs.writeFile(path.join(root, 'README.md'), '');
  await fs.writeFile(path.join(root, '.env'), 'SECRET=1');
  await fs.mkdir(path.join(root, '.git'));
  await fs.mkdir(path.join(root, 'src', '.hidden'));
  await fs.writeFile(path.join(root, 'src', '.hidden', 'secret.ts'), '');
  return new Workspace(root);
}

describe('activeMention', () => {
  it('finds the token under the cursor', () => {
    expect(activeMention('@', 1)).toEqual({ start: 0, end: 1, query: '' });
    expect(activeMention('hello @src/ma', 13)).toEqual({
      start: 6,
      end: 13,
      query: 'src/ma',
    });
    // Deleting the trailing space leaves the cursor at the token end.
    expect(activeMention('@src/', 5)).toEqual({ start: 0, end: 5, query: 'src/' });
    expect(activeMention('@src/', 3)).toEqual({ start: 0, end: 5, query: 'sr' });
  });

  it('does not activate after whitespace, inside an email, or before the @', () => {
    expect(activeMention('@src ', 5)).toBeUndefined();
    expect(activeMention('mail@host', 9)).toBeUndefined();
    expect(activeMention('hello @src', 5)).toBeUndefined();
  });
});

describe('mentionSuggestions', () => {
  it('lists files and folders recursively with relative insertions', async () => {
    const workspace = await fixture();
    const root = mentionSuggestions(workspace, '');
    const labels = root.map((suggestion) => suggestion.label);
    expect(labels).toEqual(
      expect.arrayContaining(['src/', 'README.md', 'src/lib/', 'src/main.ts']),
    );
    expect(labels.some((label) => label.startsWith('.'))).toBe(false);
    expect(labels.some((label) => label.includes('.hidden'))).toBe(false);
    expect(labels).not.toContain('.env');
    expect(root.find((suggestion) => suggestion.label === 'src/')?.insert).toBe('@src/');
    expect(root.find((suggestion) => suggestion.label === 'README.md')?.insert).toBe(
      '@README.md',
    );
    expect(root.find((suggestion) => suggestion.label === 'src/main.ts')?.insert).toBe(
      '@src/main.ts',
    );
    expect(root.find((suggestion) => suggestion.label === 'src/lib/')?.insert).toBe('@src/lib/');
  });

  it('finds nested files and folders from a partial path', async () => {
    const workspace = await fixture();
    expect(mentionSuggestions(workspace, 'sr').map((suggestion) => suggestion.label)).toEqual(
      expect.arrayContaining(['src/', 'src/lib/', 'src/main.ts']),
    );
    expect(mentionSuggestions(workspace, 'main').map((suggestion) => suggestion.label)).toEqual([
      'src/main.ts',
    ]);
    expect(mentionSuggestions(workspace, 'lib').map((suggestion) => suggestion.label)).toEqual([
      'src/lib/',
    ]);
    expect(mentionSuggestions(workspace, 'src/ma').map((suggestion) => suggestion.label)).toEqual([
      'src/main.ts',
    ]);
    // Characters can span folder boundaries.
    expect(mentionSuggestions(workspace, 'smt').map((suggestion) => suggestion.label)).toEqual([
      'src/main.ts',
    ]);
  });

  it('returns nothing outside the workspace', async () => {
    const workspace = await fixture();
    expect(mentionSuggestions(workspace, '../')).toEqual([]);
  });
});

describe('mentionRanges', () => {
  it('finds only tracked tokens at whitespace boundaries', () => {
    const input = 'hello @src/ and @README.md';
    expect(mentionRanges(input, ['@src/', '@README.md'])).toEqual([
      { start: 6, end: 11, token: '@src/' },
      { start: 16, end: 26, token: '@README.md' },
    ]);
    expect(mentionRanges('hello @src/other', ['@src/'])).toEqual([]);
  });
});

describe('insertMention', () => {
  it('replaces the active token and leaves one space after it', () => {
    const active = activeMention('hello @sr', 9);
    expect(active).toBeDefined();
    expect(insertMention('hello @sr', active!, '@src/')).toEqual({
      input: 'hello @src/ ',
      cursor: 12,
    });
  });

  it('does not add a second space before existing text', () => {
    const active = activeMention('hello @sr world', 9);
    expect(insertMention('hello @sr world', active!, '@src/')).toEqual({
      input: 'hello @src/ world',
      cursor: 12,
    });
  });
});

describe('mention token recovery', () => {
  it('finds mentions in recalled prompt text', () => {
    expect(mentionTokensInText('What is this @README.md and @src/ ?')).toEqual([
      '@README.md',
      '@src/',
    ]);
    expect(mentionTokensInText('email a@b.com')).toEqual([]);
  });
});

describe('mentionDeletion', () => {  it('removes the whole tracked token and one adjacent space', () => {
    expect(mentionDeletion('hello @src/ ', 11, 'backward', ['@src/'])).toMatchObject({
      token: '@src/',
      removeStart: 6,
      removeEnd: 12,
    });
    expect(mentionDeletion('hello @src/', 11, 'backward', ['@src/'])).toMatchObject({
      token: '@src/',
      removeStart: 5,
      removeEnd: 11,
    });
    expect(mentionDeletion('hello @src/ world', 11, 'backward', ['@src/'])).toMatchObject({
      token: '@src/',
      removeStart: 6,
      removeEnd: 12,
    });
    expect(mentionDeletion('@src/', 5, 'backward', ['@src/'])).toMatchObject({
      token: '@src/',
      removeStart: 0,
      removeEnd: 5,
    });
  });

  it('leaves the trailing space to native deletion', () => {
    expect(mentionDeletion('hello @src/ ', 12, 'backward', ['@src/'])).toBeUndefined();
  });

  it('does not remove tokens that were typed rather than selected', () => {
    expect(mentionDeletion('hello @src/', 11, 'backward', [])).toBeUndefined();
  });

  it('removes the token on forward delete inside it', () => {
    expect(mentionDeletion('hello @src/ ', 7, 'forward', ['@src/'])).toMatchObject({
      token: '@src/',
      removeStart: 6,
      removeEnd: 12,
    });
  });
});
