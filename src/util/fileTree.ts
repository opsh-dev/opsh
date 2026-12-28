/** The contents of a directory. Paths are relative to it and use `/`. */
export interface FileTree<File> {
  /** Parents come before their children. */
  directories: string[];
  files: ({ path: string; /** The owner may run it. */ executable: boolean } & File)[];
  /** Links, special files, `.opsh.bak` backups, and names that not every platform can store. */
  skipped: number;
}

/**
 * Whether a name is safe to join to a path on both sides. The backups opsh keeps
 * beside replaced files are left out, because copying them would collide with the
 * new ones.
 */
export function isUsableName(name: string): boolean {
  return !name.endsWith('.opsh.bak') && name !== '' && name !== '.' && name !== '..' && !/[/\\\u0000-\u001f\u007f]/.test(name);
}

export function tooManyEntries(path: string, maxEntries: number): Error {
  return new Error(`${path} has more than ${maxEntries} entries; choose a smaller directory or transfer an archive`);
}
