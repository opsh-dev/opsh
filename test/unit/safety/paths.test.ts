import { describe, expect, it } from 'vitest';
import {
  classifyReadPath,
  classifyWritePath,
  findSensitiveReadPath,
  isCriticalWritePath,
  isSensitiveReadPath,
  normalizeRemotePath,
} from '../../../src/safety/paths.js';

describe('remote path sensitivity', () => {
  it('recognizes secrets and account databases as sensitive reads', () => {
    expect(isSensitiveReadPath('/etc/shadow')).toBe(true);
    expect(isSensitiveReadPath('/etc/sudoers')).toBe(true);
    expect(isSensitiveReadPath('/root/.ssh/id_ed25519')).toBe(true);
    expect(isSensitiveReadPath('/home/deploy/app/.env')).toBe(true);
    expect(isSensitiveReadPath('/proc/1234/environ')).toBe(true);
    expect(isSensitiveReadPath('/srv/keys/server.pem')).toBe(true);
    expect(isSensitiveReadPath('../etc/shadow')).toBe(true);
  });

  it('does not flag ordinary configuration and logs as sensitive', () => {
    expect(isSensitiveReadPath('/etc/nginx/nginx.conf')).toBe(false);
    expect(isSensitiveReadPath('/var/log/app.log')).toBe(false);
    expect(isSensitiveReadPath('/home/deploy/app/config.yaml')).toBe(false);
  });

  it('treats system, boot, account, and executable paths as critical writes', () => {
    expect(isCriticalWritePath('/etc/systemd/system/app.service')).toBe(true);
    expect(isCriticalWritePath('/boot/grub/grub.cfg')).toBe(true);
    expect(isCriticalWritePath('/root/.ssh/authorized_keys')).toBe(true);
    expect(isCriticalWritePath('/usr/local/bin/deploy')).toBe(true);
    expect(isCriticalWritePath('/dev/sda')).toBe(true);
    expect(isCriticalWritePath('../etc/ssh/sshd_config')).toBe(true);
    expect(isCriticalWritePath('/tmp/app.conf')).toBe(false);
  });

  it('normalizes quotes, URLs, trailing punctuation, and dot segments', () => {
    expect(normalizeRemotePath("'/etc/../etc/shadow'")).toBe('/etc/shadow');
    expect(normalizeRemotePath('file:///root/.ssh/id_rsa')).toBe('/root/.ssh/id_rsa');
    expect(normalizeRemotePath('/etc/shadow,')).toBe('/etc/shadow');
  });

  it('finds a sensitive path mentioned anywhere in a command line', () => {
    expect(findSensitiveReadPath('cat /etc/shadow')).toBe('/etc/shadow');
    expect(findSensitiveReadPath('grep x /root/.ssh/id_ed25519')).toBe('/root/.ssh/id_ed25519');
    expect(findSensitiveReadPath(`mysql -e "select '/etc/shadow'"`)).toBe('/etc/shadow');
    expect(findSensitiveReadPath('grep password /var/log/auth.log')).toBeUndefined();
  });

  it('classifies read and write paths independently', () => {
    expect(classifyReadPath('/etc/nginx/nginx.conf')).toBe('normal');
    expect(classifyReadPath('/etc/shadow')).toBe('sensitive');
    expect(classifyWritePath('/etc/nginx/nginx.conf')).toBe('critical');
    expect(classifyWritePath('/tmp/out')).toBe('normal');
  });
});
