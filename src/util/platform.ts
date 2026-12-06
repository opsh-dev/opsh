import fs from 'node:fs';
import process from 'node:process';

export type Libc = 'glibc' | 'musl';

/** musl installs its dynamic loader here; glibc systems use ld-linux instead. */
const MUSL_LOADERS = ['/lib/ld-musl-x86_64.so.1', '/lib/ld-musl-aarch64.so.1'] as const;

/**
 * Whether the running Node or Bun runtime was linked against glibc. `undefined`
 * means the runtime does not expose a process report.
 */
function reportsGlibc(): boolean | undefined {
  try {
    const report = process.report?.getReport() as
      | { header?: { glibcVersionRuntime?: unknown } }
      | undefined;
    if (!report?.header) return undefined;
    return typeof report.header.glibcVersionRuntime === 'string';
  } catch {
    return undefined;
  }
}

/**
 * Whether this Linux system uses musl (Alpine and other musl-based
 * distributions). Non-Linux platforms always report false.
 */
export function isMusl(
  platform: string = process.platform,
  loaderExists: (file: string) => boolean = fs.existsSync,
  glibcRuntime: () => boolean | undefined = reportsGlibc,
): boolean {
  if (platform !== 'linux') return false;
  // A glibc system can also carry the musl loader (for example Debian's musl
  // package), so trust the runtime's own libc report before looking at files.
  const glibc = glibcRuntime();
  if (glibc !== undefined) return !glibc;
  return MUSL_LOADERS.some((loader) => {
    try {
      return loaderExists(loader);
    } catch {
      return false;
    }
  });
}

export function detectLibc(
  platform: string = process.platform,
  loaderExists: (file: string) => boolean = fs.existsSync,
  glibcRuntime: () => boolean | undefined = reportsGlibc,
): Libc {
  return isMusl(platform, loaderExists, glibcRuntime) ? 'musl' : 'glibc';
}
