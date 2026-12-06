import { describe, expect, it } from 'vitest';
import { detectLibc, isMusl } from '../../../src/util/platform.js';

const muslRuntime = () => false;
const glibcRuntime = () => true;
const unknownRuntime = () => undefined;

describe('libc detection', () => {
  it('trusts the runtime libc report', () => {
    expect(isMusl('linux', () => false, muslRuntime)).toBe(true);
    expect(isMusl('linux', () => true, glibcRuntime)).toBe(false);
    expect(detectLibc('linux', () => true, muslRuntime)).toBe('musl');
    expect(detectLibc('linux', () => true, glibcRuntime)).toBe('glibc');
  });

  it('falls back to the musl dynamic loader', () => {
    expect(isMusl('linux', (file) => file === '/lib/ld-musl-x86_64.so.1', unknownRuntime)).toBe(true);
    expect(isMusl('linux', (file) => file === '/lib/ld-musl-aarch64.so.1', unknownRuntime)).toBe(true);
    expect(isMusl('linux', () => false, unknownRuntime)).toBe(false);
  });

  it('never reports musl off Linux', () => {
    expect(isMusl('darwin', () => true, muslRuntime)).toBe(false);
    expect(isMusl('win32', () => true, muslRuntime)).toBe(false);
    expect(detectLibc('darwin', () => true, muslRuntime)).toBe('glibc');
  });

  it('treats loader lookup failures as glibc', () => {
    expect(
      isMusl(
        'linux',
        () => {
          throw new Error('permission denied');
        },
        unknownRuntime,
      ),
    ).toBe(false);
  });
});
