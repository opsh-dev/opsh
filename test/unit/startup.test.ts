import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.doUnmock('node:ffi');
  vi.resetModules();
});

function fakeFfi() {
  const bound: string[] = [];
  class DynamicLibrary {
    getSymbol(name: string): bigint {
      if (name === 'missing') throw new Error('symbol not found: missing');
      return 1n;
    }
    getFunction(name: string) {
      bound.push(name);
      return (...args: unknown[]) => [name, ...args];
    }
    close(): void {}
  }
  const dlopen = vi.fn();
  return { bound, dlopen, ffi: { DynamicLibrary, dlopen } as Record<string, unknown> };
}

async function load(ffi: Record<string, unknown>) {
  vi.doMock('node:ffi', () => ({ default: ffi }));
  return (await import('../../src/startup.js')).lazyNativeBindings();
}

describe('lazy native bindings', () => {
  it('binds each symbol once, on first call', async () => {
    const { ffi, bound } = fakeFfi();
    await load(ffi);
    const { functions } = (ffi.dlopen as any)('lib', { add: {}, unused: {} });
    expect(bound).toEqual([]);
    expect(functions.add(1, 2)).toEqual(['add', 1, 2]);
    expect(functions.add(3)).toEqual(['add', 3]);
    expect(bound).toEqual(['add']);
  });

  it('still rejects a library with missing symbols at load time', async () => {
    const { ffi } = fakeFfi();
    await load(ffi);
    expect(() => (ffi.dlopen as any)('lib', { missing: {} })).toThrow('symbol not found');
  });

  it('restores the original dlopen', async () => {
    const { ffi, dlopen } = fakeFfi();
    const restore = await load(ffi);
    expect(ffi.dlopen).not.toBe(dlopen);
    restore();
    expect(ffi.dlopen).toBe(dlopen);
  });
});
