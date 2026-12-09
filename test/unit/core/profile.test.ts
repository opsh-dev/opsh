import { describe, expect, it } from 'vitest';
import {
  defaultShellFor,
  defaultShellForHost,
  mixedFamilyError,
  profileLabel,
  resolveTargetProfile,
} from '../../../src/core/profile.js';
import { host } from '../../support/fixtures.js';

describe('target profiles', () => {
  it('defaults to Linux sh with sudo, POSIX metadata, and SFTP', () => {
    const profile = resolveTargetProfile(undefined);
    expect(profile).toMatchObject({
      platform: 'linux',
      shell: 'sh',
      family: 'posix',
      classifier: 'posix',
      supportsExec: true,
      supportsSudo: true,
      supportsPosixMetadata: true,
      supportsSftp: true,
    });
    expect(profileLabel(profile)).toBe('Linux (sh)');
  });

  it('keeps macOS and FreeBSD POSIX but without Linux-only commands', () => {
    expect(resolveTargetProfile({ platform: 'darwin' })).toMatchObject({
      family: 'posix',
      shell: 'sh',
      supportsSudo: true,
      supportsSftp: true,
    });
    expect(resolveTargetProfile({ platform: 'freebsd' })).toMatchObject({
      family: 'posix',
      shell: 'sh',
    });
  });

  it('treats ESXi as POSIX without sudo', () => {
    const profile = resolveTargetProfile({ platform: 'esxi' });
    expect(profile).toMatchObject({
      family: 'posix',
      shell: 'sh',
      supportsSudo: false,
      supportsSftp: true,
    });
  });

  it('gives Windows PowerShell and no POSIX metadata or sudo', () => {
    const profile = resolveTargetProfile({ platform: 'windows' });
    expect(profile).toMatchObject({
      family: 'windows',
      shell: 'powershell',
      classifier: 'powershell',
      supportsExec: true,
      supportsSudo: false,
      supportsPosixMetadata: false,
      supportsSftp: true,
    });
  });

  it('gives vendor platforms a vendor classifier and no SFTP', () => {
    for (const platform of ['ios', 'junos', 'generic'] as const) {
      const profile = resolveTargetProfile({ platform, commandAllowlist: ['show version'] });
      expect(profile).toMatchObject({
        family: 'vendor',
        shell: 'vendor',
        classifier: 'vendor',
        supportsExec: true,
        supportsSudo: false,
        supportsSftp: false,
        commandAllowlist: ['show version'],
      });
    }
  });

  it('follows an explicit shell instead of the platform default', () => {
    const profile = resolveTargetProfile({ platform: 'linux', shell: 'powershell' });
    expect(profile.family).toBe('windows');
    expect(profile.classifier).toBe('powershell');
    expect(profile.supportsSudo).toBe(false);
  });

  it('fails closed for a shell with no classifier', () => {
    const profile = resolveTargetProfile({ platform: 'windows', shell: 'cmd' });
    expect(profile.classifier).toBe('none');
    expect(profile.supportsExec).toBe(false);
  });

  it('refuses a target set that mixes command languages', () => {
    const linux = resolveTargetProfile({ platform: 'linux' });
    const windows = resolveTargetProfile({ platform: 'windows' });
    const darwin = resolveTargetProfile({ platform: 'darwin' });
    expect(mixedFamilyError([linux, darwin])).toBeUndefined();
    expect(mixedFamilyError([linux, windows])).toContain('mixed command languages');
    expect(mixedFamilyError([linux, windows])).toContain('Windows (powershell)');
  });

  it('resolves host profiles and provides platform default shells', () => {
    const hosts = [host('web-01', { platform: 'windows' })];
    expect(resolveTargetProfile(hosts[0]).shell).toBe('powershell');
    expect(resolveTargetProfile(undefined)).toMatchObject({ platform: 'linux', shell: 'sh' });
    expect(defaultShellFor('windows')).toBe('powershell');
    expect(defaultShellFor('ios')).toBe('vendor');
    expect(defaultShellFor('linux')).toBe('sh');
    expect(defaultShellForHost('auto')).toBeUndefined();
    expect(defaultShellForHost('darwin')).toBe('sh');
  });

  it('keeps an auto host unresolved and closed until detection succeeds', () => {
    const profile = resolveTargetProfile({ platform: 'auto' });
    expect(profile).toMatchObject({
      resolved: false,
      family: 'unknown',
      classifier: 'none',
      supportsExec: false,
      supportsSudo: false,
      supportsSftp: false,
      supportsPosixMetadata: false,
    });
    expect(profileLabel(profile)).toBe('Auto (not detected)');
  });

  it('derives file capabilities from the platform, not the shell', () => {
    expect(resolveTargetProfile({ platform: 'linux', shell: 'powershell' })).toMatchObject({
      platform: 'linux',
      shell: 'powershell',
      family: 'windows',
      supportsPosixMetadata: true,
      supportsSftp: true,
      supportsSudo: false,
    });
    expect(resolveTargetProfile({ platform: 'windows', shell: 'sh' })).toMatchObject({
      platform: 'windows',
      shell: 'sh',
      family: 'posix',
      supportsPosixMetadata: false,
      supportsSftp: true,
      supportsSudo: false,
    });
  });

  it('resolves an auto host from detection while keeping an explicit shell override', () => {
    const detected = resolveTargetProfile({ platform: 'auto' }, { platform: 'windows' });
    expect(detected).toMatchObject({
      resolved: true,
      platform: 'windows',
      shell: 'powershell',
      family: 'windows',
      classifier: 'powershell',
      supportsExec: true,
    });

    const override = resolveTargetProfile(
      { platform: 'auto', shell: 'sh' },
      { platform: 'windows' },
    );
    expect(override.shell).toBe('sh');
    expect(override.classifier).toBe('posix');
  });
});
