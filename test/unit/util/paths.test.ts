import { describe, expect, it } from 'vitest';
import { shortenHomePath } from '../../../src/util/paths.js';

describe('shortenHomePath', () => {
  it('shortens a path under the home directory', () => {
    expect(shortenHomePath('/home/ada/projects/opsh', '/home/ada')).toBe('~/projects/opsh');
    expect(shortenHomePath('/Users/ada/projects/opsh', '/Users/ada')).toBe('~/projects/opsh');
  });

  it('renders the home directory itself as ~', () => {
    expect(shortenHomePath('/home/ada', '/home/ada')).toBe('~');
    expect(shortenHomePath('/home/ada/', '/home/ada')).toBe('~');
  });

  it('leaves paths outside home unchanged', () => {
    expect(shortenHomePath('/srv/opsh', '/home/ada')).toBe('/srv/opsh');
    expect(shortenHomePath('/home/adam/opsh', '/home/ada')).toBe('/home/adam/opsh');
  });

  it('handles Windows separators', () => {
    expect(shortenHomePath('C:\\Users\\Ada\\projects\\opsh', 'C:\\Users\\Ada')).toBe(
      '~\\projects\\opsh',
    );
    expect(shortenHomePath('C:\\Users\\Ada', 'C:\\Users\\Ada')).toBe('~');
  });

  it('does not shorten when home is a filesystem or drive root', () => {
    expect(shortenHomePath('/home/ada', '/')).toBe('/home/ada');
    expect(shortenHomePath('C:\\Users\\Ada', 'C:\\')).toBe('C:\\Users\\Ada');
  });
});
