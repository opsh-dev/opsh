import fs from 'node:fs';
import { enableCompileCache, flushCompileCache } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

export function fail(message: string): never {
  process.stderr.write(`${message.startsWith('opsh:') ? message : `opsh: ${message}`}\n`);
  process.exit(1);
}

/**
 * Reuse compiled bytecode between launches. The cache lives in a private
 * directory because Node would execute whatever bytecode it finds there.
 */
export function enableCodeCache(): void {
  // An explicit NODE_COMPILE_CACHE is already active and takes precedence.
  if (process.env.NODE_COMPILE_CACHE) return;
  try {
    const base = process.env.XDG_CACHE_HOME || path.join(process.env.HOME || os.homedir(), '.cache');
    const dir = path.join(base, 'opsh', 'code');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    enableCompileCache(dir);
  } catch {
    // The cache only affects startup time.
  }
}

/**
 * Write the cache once the UI is idle instead of only at exit, because closing
 * the terminal window ends the process without a clean shutdown.
 */
export function saveCodeCacheWhenIdle(): void {
  setTimeout(() => flushCompileCache(), 3000).unref();
}

type Ffi = typeof import('node:ffi');
type AnyFunction = (...args: unknown[]) => unknown;

/**
 * Bind native symbols on first call. Node compiles a trampoline for every
 * symbol passed to `ffi.dlopen`, and OpenTUI declares several hundred while
 * using only some of them, so binding all of them up front dominates startup.
 *
 * Symbols are still looked up immediately, so a mismatched native library fails
 * at load time as before. Returns a function that restores `ffi.dlopen`.
 */
export async function lazyNativeBindings(): Promise<() => void> {
  let ffi: Ffi;
  try {
    ffi = (await import('node:ffi')).default;
  } catch {
    // OpenTUI reports a missing FFI module with its own message.
    return () => {};
  }
  const original = ffi.dlopen;
  const lazyDlopen = (file: string | null, definitions: Record<string, object> = {}) => {
    const lib = new ffi.DynamicLibrary(file);
    const functions: Record<string, AnyFunction> = {};
    for (const [name, definition] of Object.entries(definitions)) {
      lib.getSymbol(name);
      let bound: AnyFunction | undefined;
      functions[name] = (...args) => {
        bound ??= lib.getFunction(name, definition) as AnyFunction;
        return bound(...args);
      };
    }
    return { lib, functions, [Symbol.dispose]: () => lib.close() };
  };
  ffi.dlopen = lazyDlopen as unknown as Ffi['dlopen'];
  return () => {
    ffi.dlopen = original;
  };
}
