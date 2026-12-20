import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { projectMcpPath, projectPackagesPath, trustedProjectsPath } from '../util/paths.js';
import { UserError } from '../util/errors.js';

/** Files whose contents are covered by a project trust entry. */
const TRUSTED_FILES: readonly string[] = ['.opsh/mcp.yaml', '.opsh/packages.yaml'];

function trustedFilePath(cwd: string, relative: string): string {
  if (relative === '.opsh/mcp.yaml') return projectMcpPath(cwd);
  if (relative === '.opsh/packages.yaml') return projectPackagesPath(cwd);
  return path.join(cwd, relative);
}

const STORE_VERSION = 1;

interface ProjectTrustEntry {
  trustedAt: string;
  /** Project-relative path to SHA-256 of the file, or `missing`. */
  files: Record<string, string>;
}

interface ProjectTrustStore {
  version: number;
  projects: Record<string, ProjectTrustEntry>;
}

export interface ProjectTrustStatus {
  state: 'trusted' | 'untrusted' | 'changed';
  project: string;
  entry?: ProjectTrustEntry;
  /** Files that differ from the trusted fingerprint. */
  changed: string[];
}

function hashDocument(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

async function readCoveredFile(file: string): Promise<string | undefined> {
  try {
    return (await fs.readFile(file)).toString('utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new UserError(`opsh: could not read ${file}: ${(error as Error).message}`);
  }
}

async function fileFingerprint(file: string): Promise<string> {
  const content = await readCoveredFile(file);
  return content === undefined ? 'missing' : hashDocument(content);
}

/** Canonical project directory, requiring the path to exist. */
export async function canonicalProjectPath(cwd = process.cwd()): Promise<string> {
  try {
    const real = await fs.realpath(cwd);
    if (!(await fs.stat(real)).isDirectory()) {
      throw new UserError(`opsh: project path is not a directory: ${cwd}`);
    }
    return real;
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError(`opsh: project path does not exist: ${cwd}`);
  }
}

/** Project configuration files covered by trust, relative to the project root. */
export function trustedProjectFiles(): readonly string[] {
  return TRUSTED_FILES;
}

/** Hash of each trusted project file for `cwd`. */
export async function projectFileFingerprints(cwd: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const relative of TRUSTED_FILES) {
    files[relative] = await fileFingerprint(trustedFilePath(cwd, relative));
  }
  return files;
}

function isEntry(value: unknown): value is ProjectTrustEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  if (typeof entry.trustedAt !== 'string' || !entry.files || typeof entry.files !== 'object' || Array.isArray(entry.files)) {
    return false;
  }
  return Object.values(entry.files as Record<string, unknown>).every((hash) => typeof hash === 'string');
}

async function readStore(): Promise<ProjectTrustStore> {
  const file = trustedProjectsPath();
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: STORE_VERSION, projects: {} };
    }
    throw new UserError(`opsh: could not read ${file}: ${(error as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new UserError(`opsh: invalid trusted projects file ${file}: ${(error as Error).message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new UserError(`opsh: invalid trusted projects file ${file}: expected an object`);
  }
  const store = parsed as Record<string, unknown>;
  if (store.version !== STORE_VERSION) {
    throw new UserError(`opsh: unsupported trusted projects file version in ${file}`);
  }
  const projects = store.projects;
  if (!projects || typeof projects !== 'object' || Array.isArray(projects)) {
    throw new UserError(`opsh: invalid trusted projects file ${file}: expected projects object`);
  }
  for (const [project, entry] of Object.entries(projects as Record<string, unknown>)) {
    if (!isEntry(entry)) {
      throw new UserError(`opsh: invalid trusted projects file ${file}: bad entry for ${project}`);
    }
  }
  return { version: STORE_VERSION, projects: projects as Record<string, ProjectTrustEntry> };
}

async function writeStore(store: ProjectTrustStore): Promise<void> {
  const file = trustedProjectsPath();
  await fs.mkdir(path.dirname(file), { recursive: true });
  const sorted: Record<string, ProjectTrustEntry> = {};
  for (const key of Object.keys(store.projects).sort()) sorted[key] = store.projects[key]!;
  const body = `${JSON.stringify({ version: STORE_VERSION, projects: sorted }, null, 2)}\n`;
  const tmp = `${file}.tmp-${process.pid}`;
  await fs.writeFile(tmp, body, { mode: 0o600 });
  await fs.rename(tmp, file);
}

/** Check whether `cwd` is trusted and its covered config files are unchanged. */
export async function checkProjectTrust(cwd = process.cwd()): Promise<ProjectTrustStatus> {
  const project = await canonicalProjectPath(cwd);
  const store = await readStore();
  const entry = store.projects[project];
  if (!entry) return { state: 'untrusted', project, changed: [] };
  const current = await projectFileFingerprints(project);
  const changed = new Set<string>();
  for (const relative of TRUSTED_FILES) {
    if (entry.files[relative] !== current[relative]) changed.add(relative);
  }
  for (const relative of Object.keys(entry.files)) {
    if (!TRUSTED_FILES.includes(relative)) changed.add(relative);
  }
  if (changed.size > 0) {
    return { state: 'changed', project, entry, changed: [...changed].sort() };
  }
  return { state: 'trusted', project, entry, changed: [] };
}

export interface ProjectTrustReviewFile {
  /** Project-relative path, as recorded in the trust entry. */
  relative: string;
  /** Absolute path that was read. */
  path: string;
  /** Exact file contents, or undefined when the file does not exist. */
  content?: string;
  /** SHA-256 of `content`, or `missing`. */
  fingerprint: string;
}

export interface ProjectTrustReview {
  project: string;
  /** Current trust state before trusting. */
  state: ProjectTrustStatus['state'];
  files: ProjectTrustReviewFile[];
}

/**
 * Read every covered project file once, for the operator to review before
 * trusting. Pass the review's fingerprints to `trustProject` so trust records
 * exactly the contents that were shown.
 */
export async function reviewProjectTrust(cwd = process.cwd()): Promise<ProjectTrustReview> {
  const project = await canonicalProjectPath(cwd);
  const { state } = await checkProjectTrust(project);
  const files: ProjectTrustReviewFile[] = [];
  for (const relative of TRUSTED_FILES) {
    const file = trustedFilePath(project, relative);
    const content = await readCoveredFile(file);
    files.push({
      relative,
      path: file,
      ...(content !== undefined ? { content } : {}),
      fingerprint: content === undefined ? 'missing' : hashDocument(content),
    });
  }
  return { project, state, files };
}

/** Fingerprints of a review, in the shape `trustProject` expects. */
export function reviewFingerprints(review: ProjectTrustReview): Record<string, string> {
  return Object.fromEntries(review.files.map((file) => [file.relative, file.fingerprint]));
}

/**
 * Trust the current contents of `cwd`'s covered project configuration files.
 * With `expected`, refuse when any file changed since those fingerprints were
 * taken, so trust never covers contents the operator did not review.
 */
export async function trustProject(
  cwd = process.cwd(),
  expected?: Readonly<Record<string, string>>,
): Promise<ProjectTrustEntry> {
  const project = await canonicalProjectPath(cwd);
  const files = await projectFileFingerprints(project);
  if (expected) {
    const changed = TRUSTED_FILES.filter((relative) => expected[relative] !== files[relative]);
    if (changed.length > 0) {
      throw new UserError(
        `opsh: ${changed.join(', ')} changed while it was being reviewed; nothing was trusted. Run "opsh trust" again.`,
      );
    }
  }
  const entry: ProjectTrustEntry = {
    trustedAt: new Date().toISOString(),
    files,
  };
  const store = await readStore();
  store.projects[project] = entry;
  await writeStore(store);
  return entry;
}

/** Remove trust for `cwd`; returns whether an entry existed. */
export async function untrustProject(cwd = process.cwd()): Promise<boolean> {
  const project = await canonicalProjectPath(cwd);
  const store = await readStore();
  if (!store.projects[project]) return false;
  delete store.projects[project];
  await writeStore(store);
  return true;
}
